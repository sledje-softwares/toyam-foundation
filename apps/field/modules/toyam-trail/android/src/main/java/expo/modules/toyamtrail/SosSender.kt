// D90 SOS sender (docs/26-sos.md "Notification bar (on duty, Kotlin)", decisions 1, 6, 8, 9). Runs on its own
// "toyam-sos" thread, so it works with the JS side dead (notification bar, lock screen) and keeps going while the
// duty service runs. The rules are the same as the JS off-duty path (src/sos/job.ts, tested there):
//
//   Send SOS   1. write the SOS to SosStore (client_sos_id uuid v4, raised_at with offset, battery, state queued) —
//                 never lost;
//              2. attach the latest trail fixes (≤ 5, ≤ 2 h old, newest first, already sent or not; source "trail");
//              3. POST sos {action: raise} at once with the D89 device credential; ask for a current fix (high
//                 accuracy, 20 s) and send it as {action: update} (source "sos_fix");
//              4. the duty tick goes to every minute while the SOS is open (TrailService.onSosChanged); each trail fix
//                 is added as an update (onDutyFix); back to 10 minutes when an answer says acknowledged;
//              5. "SOS" status notification (SosNotifications) per phase.
//   internet   until the server confirms: retry every 15 s and at once on the network callback; then new fixes at
//              once and a status poll (update, no locations) every 60 s until acknowledged.
//   SMS        while not confirmed: no network at all, or 20 s after the raise, or the credential refused → one SMS
//              round (SosSms): one SMS to each SOS number (≤ 2, decision 11); the round counts as sent when at least
//              one number's SMS was taken by the network; again every 60 s until a round is sent, at most 3 rounds per
//              SOS. No phone calls.
//   second     a second Send SOS while one is open adds a fresh fix to the open one (decision 8: no new SOS, no cancel).
//
// Requests: POST {url}/functions/v1/sos, headers content-type + apikey (anon key), body
//   raise  {action:"raise", device_id, secret, client_sos_id, raised_at, battery_pct?, source:"notification"|"app",
//           locations:[≤ 20, newest first]}
//   update {action:"update", device_id, secret, sos_id, locations:[≤ 20]}
// Answer 200 {ok, sos_id, acknowledged, acknowledged_at, acknowledged_by_name, ack_note, stored, rejected, …};
// 401 / 403 → internet path blocked (SMS still allowed); 404 → raise again (same client_sos_id, idempotent); 400 / 413
// → drop those locations; anything else → retry in 15 s (429: Retry-After, ≤ 60 s). The secret is never logged.
//
// Wake: for the first 30 minutes of an open SOS a partial wake lock (renewed every 5 s step) keeps the retries, the SMS
// switch and the 1-minute duty ticks on time with the screen off; after that the duty alarm and the network callback
// drive it. An SOS the phone never heard acknowledged stops being "open" on the phone after 24 h (SosStore.open).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README "SOS (D90)".
package expo.modules.toyamtrail

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executor
import java.util.concurrent.Executors

internal object SosSender {
  const val CONFIRM_WAIT_MS = 20_000L
  private const val RETRY_MS = 15_000L
  private const val POLL_MS = 60_000L
  private const val SMS_RETRY_MS = 60_000L
  private const val MAX_SMS = 3
  private const val FIX_TIMEOUT_MS = 20_000L
  private const val FIX_EVERY_MS = 60_000L
  private const val ARM_MS = 10_000L
  private const val STEP_MS = 5_000L
  private const val WAKE_WINDOW_MS = 30L * 60 * 1000
  private const val MAX_PER_REQUEST = 20
  private const val TRAIL_ATTACH = 5
  private const val TRAIL_MAX_AGE_MS = 2L * 60 * 60 * 1000
  const val KEEP_ACK_MS = 12L * 60 * 60 * 1000

  private val thread = HandlerThread("toyam-sos").also { it.start() }
  private val h = Handler(thread.looper)
  private val http = Executors.newSingleThreadExecutor()

  // state below is touched on the "toyam-sos" thread only
  @Volatile private var app: Context? = null
  private var sendInFlight = false
  private var nextSendAt = 0L
  @Volatile private var smsInFlight = false
  private var fixInFlight = false
  private var lastOwnFixTry = 0L
  private var looping = false
  @Volatile
  var armed = false
    private set
  private var lastNotifiedKey: String? = null
  private var netCallback: ConnectivityManager.NetworkCallback? = null
  private var wakeLock: PowerManager.WakeLock? = null

  private val stepRunnable = Runnable { step() }
  private val disarmRunnable = Runnable { disarmNow() }

  private fun ctx(c: Context): Context = c.applicationContext.also { app = it }

  // ------------------------------------------------------------------ notification bar: click 1, cancel

  /** Click 1 (SOS on "On duty"): the same notification asks "Send SOS to the office?"; back by itself after 10 s. */
  fun arm(c: Context) {
    val ctx = ctx(c)
    h.post {
      armed = true
      SosNotifications.postArmed(ctx)
      h.removeCallbacks(disarmRunnable)
      h.postDelayed(disarmRunnable, ARM_MS)
    }
  }

  fun cancelArm(c: Context) {
    ctx(c)
    h.post { disarmNow() }
  }

  private fun disarmNow() {
    h.removeCallbacks(disarmRunnable)
    if (!armed) return
    armed = false
    app?.let { SosNotifications.disarm(it) }
  }

  // ------------------------------------------------------------------ raise

  /**
   * Send SOS (notification click 2, or the in-app button on duty). A second press while one is open adds a fresh fix
   * to the open one. `done` gets the status map (on the sos thread).
   */
  fun raise(c: Context, source: String, done: ((Map<String, Any?>) -> Unit)?) {
    val ctx = ctx(c)
    h.post {
      disarmNow()
      val store = SosStore.get(ctx)
      val now = System.currentTimeMillis()
      val open = store.open()
      if (open != null) {
        requestFix(ctx, open.clientSosId, "update")
        nextSendAt = 0L
        startLoop(ctx)
        step()
      } else {
        val id = UUID.randomUUID().toString()
        val trail = TrailStore.get(ctx)
        store.insert(id, trail.deviceId, if (source == "notification") "notification" else "app", now, TrailPoints.iso(now), TrailPoints.battery(ctx))
        runCatching { attachTrailFixes(ctx, id, now) }
        nextSendAt = 0L
        lastNotifiedKey = null
        startLoop(ctx)
        requestFix(ctx, id, "sos_fix") // asked first: the step's own 1-minute fix must not take its place
        step() // sends the raise at once (the fix follows as an update)
        TrailService.instance?.onSosChanged()
      }
      done?.invoke(status(ctx))
    }
  }

  /** The latest trail fixes (≤ 5, ≤ 2 h old, newest first): from the copies TrailService gave us and the trail queue. */
  private fun attachTrailFixes(ctx: Context, clientSosId: String, now: Long) {
    val since = now - TRAIL_MAX_AGE_MS
    val found = LinkedHashMap<String, Pair<Long, String>>()
    SosStore.get(ctx).recentFixes(since, TRAIL_ATTACH).forEach { (pid, ms, json) -> found[pid] = ms to json }
    runCatching {
      // fixes still waiting in the trail queue (TrailStore deletes them once sent; those are in recent_fixes)
      TrailStore.get(ctx).readableDatabase.rawQuery(
        "select id, recorded_ms, json from points where recorded_ms >= ? and json like '%\"kind\":\"fix\"%' " +
          "order by recorded_ms desc limit $TRAIL_ATTACH",
        arrayOf(since.toString()),
      ).use { cur ->
        while (cur.moveToNext()) {
          val pid = cur.getString(0)
          if (!found.containsKey(pid)) found[pid] = cur.getLong(1) to cur.getString(2)
        }
      }
    }
    val store = SosStore.get(ctx)
    found.entries.sortedByDescending { it.value.first }.take(TRAIL_ATTACH).forEach { (pid, v) ->
      toSosLocation(v.second, "trail", derivedId(clientSosId, pid))?.let { store.addPoint(clientSosId, it.getString("client_point_id"), v.first, it.toString()) }
    }
  }

  /** A trail point id becomes a fresh, stable id per SOS (the same fix may belong to two SOS on the server). */
  private fun derivedId(clientSosId: String, pointId: String): String =
    UUID.nameUUIDFromBytes("$clientSosId|$pointId".toByteArray(Charsets.UTF_8)).toString()

  /** Trail `fix` point json → SOS location json (server format), or null without coordinates. */
  private fun toSosLocation(trailJson: String, source: String, newId: String): JSONObject? = runCatching {
    val p = JSONObject(trailJson)
    if (!p.has("lat") || !p.has("lon")) return@runCatching null
    JSONObject().apply {
      put("client_point_id", newId)
      put("source", source)
      put("recorded_at", p.getString("recorded_at"))
      put("lat", p.getDouble("lat"))
      put("lon", p.getDouble("lon"))
      if (p.has("accuracy_m")) put("accuracy_m", p.getDouble("accuracy_m"))
      if (p.has("mocked")) put("mocked", p.getBoolean("mocked"))
      if (p.has("battery_pct")) put("battery_pct", p.getInt("battery_pct"))
    }
  }.getOrNull()

  // ------------------------------------------------------------------ hooks from TrailService / the module

  /** TrailService recorded a `fix` (any tick): remembered for a later SOS; added as an update to an open SOS. */
  fun onDutyFix(c: Context, point: JSONObject) {
    val ctx = ctx(c)
    val json = point.toString()
    h.post {
      val store = SosStore.get(ctx)
      val now = System.currentTimeMillis()
      val pid = point.optString("client_point_id", "")
      if (pid.isEmpty()) return@post
      val ms = runCatching { parseIsoMs(point.getString("recorded_at")) }.getOrNull() ?: now
      store.rememberFix(pid, ms, json, now)
      val open = store.open() ?: return@post
      toSosLocation(json, "update", derivedId(open.clientSosId, pid))?.let {
        store.addPoint(open.clientSosId, it.getString("client_point_id"), ms, it.toString())
        if (open.sosId != null && !sendInFlight) nextSendAt = 0L
        startLoop(ctx)
        step()
      }
    }
  }

  /** App open / duty resumed: carry on with an SOS that was open when the process died. */
  fun resume(c: Context) {
    val ctx = ctx(c)
    h.post {
      val store = SosStore.get(ctx)
      store.purge(System.currentTimeMillis())
      if (store.open() != null && !looping) {
        nextSendAt = 0L
        startLoop(ctx)
        step()
        TrailService.instance?.onSosChanged()
      }
    }
  }

  /** An SOS is open on this phone (TrailService asks at every tick). */
  fun isOpen(c: Context): Boolean = runCatching { SosStore.get(c).open() != null }.getOrDefault(false)

  /** JS numbers (≤ 2 from the server; `smsNumber` = build-time fallback) + deep link (configureSos). */
  fun configure(c: Context, smsNumbers: List<String>?, smsNumber: String?, openUrl: String?) {
    SosStore.get(ctx(c)).setConfig(smsNumbers, smsNumber, openUrl)
  }

  // ------------------------------------------------------------------ the loop

  private fun startLoop(ctx: Context) {
    if (looping) return
    looping = true
    registerNetwork(ctx)
  }

  private fun stopLoop() {
    looping = false
    h.removeCallbacks(stepRunnable)
    unregisterNetwork()
    releaseWake()
  }

  /** One pass: internet, SMS, own fix, notification, wake lock; again in 5 s while the SOS is open. */
  private fun step() {
    val ctx = app ?: return
    h.removeCallbacks(stepRunnable)
    val store = SosStore.get(ctx)
    val row = store.open()
    if (row == null) {
      stopLoop()
      return
    }
    val now = System.currentTimeMillis()
    val online = isOnline(ctx)
    if (!sendInFlight && row.blocked == null && online && now >= nextSendAt) send(ctx, row)
    val numbers = store.smsNumbers
    val noInternet = !online || row.blocked != null
    if (row.confirmedMs == null && !smsInFlight && row.smsSentMs == null && row.smsCount < MAX_SMS &&
      SosSms.backup(ctx, numbers) == "on" && (noInternet || now - row.raisedMs >= CONFIRM_WAIT_MS) &&
      (row.smsTryMs == null || now - row.smsTryMs >= SMS_RETRY_MS)
    ) {
      sendSms(ctx, row, numbers)
    }
    // the duty service's 1-minute tick brings fixes; without it (duty ended, process restarted) take them here
    if (!TrailService.running && !fixInFlight && now - lastOwnFixTry >= FIX_EVERY_MS) requestFix(ctx, row.clientSosId, "update")
    notifyStatus(ctx, store.get(row.clientSosId) ?: row, now, online)
    keepAwake(ctx, row, now)
    if (looping) h.postDelayed(stepRunnable, STEP_MS)
  }

  // ------------------------------------------------------------------ internet

  private fun send(ctx: Context, row: SosStore.Row) {
    val store = SosStore.get(ctx)
    val trail = TrailStore.get(ctx)
    val url = trail.url
    val anonKey = trail.anonKey
    val device = row.deviceId
    val secret = device?.let { trail.secret(it) }
    if (url.isNullOrEmpty() || anonKey.isNullOrEmpty() || device == null || secret == null) {
      // no usable credential: only the SMS path is left
      store.update(row.clientSosId, ContentValues().apply { put("blocked", "unauthorized") })
      return
    }
    val points = store.unsent(row.clientSosId, MAX_PER_REQUEST)
    val locations = JSONArray().apply { points.forEach { (_, json) -> runCatching { put(JSONObject(json)) } } }
    val body = JSONObject().apply {
      put("device_id", device)
      put("secret", secret)
      if (row.sosId == null) {
        put("action", "raise")
        put("client_sos_id", row.clientSosId)
        put("raised_at", row.raisedAt)
        row.battery?.let { put("battery_pct", it) }
        put("source", if (row.source == "notification") "notification" else "app")
      } else {
        put("action", "update")
        put("sos_id", row.sosId)
      }
      put("locations", locations)
    }.toString()
    val ids = points.map { it.first }
    sendInFlight = true
    http.execute {
      val answer = post("$url/functions/v1/sos", anonKey, body)
      h.post {
        sendInFlight = false
        onAnswer(ctx, row.clientSosId, ids, answer)
        step()
      }
    }
  }

  private data class Answer(val code: Int?, val text: String?, val retryAfterSec: Int?)

  private fun onAnswer(ctx: Context, clientSosId: String, ids: List<String>, a: Answer) {
    val store = SosStore.get(ctx)
    val now = System.currentTimeMillis()
    val code = a.code
    when {
      code != null && code in 200..299 -> {
        val j = runCatching { JSONObject(a.text ?: "") }.getOrNull()
        val sosId = j?.optString("sos_id", "")?.takeIf { it.isNotEmpty() }
        if (j == null || sosId == null) {
          nextSendAt = now + RETRY_MS
          return
        }
        val wasAck = store.get(clientSosId)?.acknowledged == true
        val ack = j.optBoolean("acknowledged", false)
        store.applyServer(
          clientSosId, sosId, now, ack, j.optStringOrNull("acknowledged_at"), j.optStringOrNull("acknowledged_by_name"),
          j.optStringOrNull("ack_note"),
        )
        store.markSent(ids)
        nextSendAt = if (store.unsentCount(clientSosId) > 0) now else now + POLL_MS
        if (ack && !wasAck) onAcknowledged(ctx, clientSosId)
      }
      code == 401 || code == 403 -> {
        store.update(clientSosId, ContentValues().apply { put("blocked", if (code == 401) "unauthorized" else "forbidden") })
      }
      code == 404 -> {
        store.update(clientSosId, ContentValues().apply { putNull("sos_id") })
        nextSendAt = now
      }
      code == 400 || code == 413 -> {
        // a bad point must never block the SOS: those locations are dropped
        store.markSent(ids)
        nextSendAt = now + RETRY_MS
      }
      code == 429 && a.retryAfterSec != null && a.retryAfterSec > 0 ->
        nextSendAt = now + (a.retryAfterSec * 1000L).coerceIn(RETRY_MS, 60_000L)
      else -> nextSendAt = now + RETRY_MS
    }
    ToyamTrailModule.instance?.emitSos()
  }

  private fun JSONObject.optStringOrNull(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key, "").takeIf { it.isNotEmpty() }

  private fun onAcknowledged(ctx: Context, clientSosId: String) {
    SosStore.get(ctx).get(clientSosId)?.let { notifyStatus(ctx, it, System.currentTimeMillis(), true) }
    releaseWake()
    TrailService.instance?.onSosChanged() // back to the 10-minute tick
  }

  /** (HTTP status or null on a network error / timeout, body, Retry-After seconds) */
  private fun post(endpoint: String, anonKey: String, body: String): Answer {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 10_000
        readTimeout = 15_000
        doOutput = true
        useCaches = false
        setRequestProperty("content-type", "application/json")
        setRequestProperty("apikey", anonKey)
      }
      val bytes = body.toByteArray(Charsets.UTF_8)
      conn.setFixedLengthStreamingMode(bytes.size)
      conn.outputStream.use { it.write(bytes) }
      val code = conn.responseCode
      val stream = if (code >= 400) conn.errorStream else conn.inputStream
      val text = stream?.use { s ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
          val n = s.read(buf)
          if (n < 0) break
          total += n
          if (total > 64_000) break // the answer is one small status object
          out.write(buf, 0, n)
        }
        out.toString("UTF-8")
      }
      Answer(code, text, conn.getHeaderField("Retry-After")?.trim()?.toIntOrNull())
    } catch (e: Throwable) {
      Answer(null, null, null)
    } finally {
      conn?.disconnect()
    }
  }

  // ------------------------------------------------------------------ SMS

  /** One round: one SMS to each number; done when every number answered; sent when at least one was taken. */
  private fun sendSms(ctx: Context, row: SosStore.Row, numbers: List<String>) {
    val store = SosStore.get(ctx)
    val now = System.currentTimeMillis()
    smsInFlight = true
    store.update(row.clientSosId, ContentValues().apply { put("sms_count", row.smsCount + 1); put("sms_try_ms", now) })
    var lat: Double? = null
    var lon: Double? = null
    var acc: Double? = null
    var fixMs: Long? = null
    store.newestPoint(row.clientSosId)?.let { (ms, json) ->
      runCatching {
        val p = JSONObject(json)
        lat = p.getDouble("lat"); lon = p.getDouble("lon"); fixMs = ms
        if (p.has("accuracy_m")) acc = p.getDouble("accuracy_m")
      }
    }
    val text = SosSms.body(row.clientSosId, lat, lon, acc, TrailPoints.battery(ctx), fixMs)
    // SosSms.send calls back on `h` (this thread), so the counters need no lock
    var waiting = numbers.size
    var anySent = false
    numbers.forEach { number ->
      SosSms.send(ctx, number, text, h, done = { result ->
        if (result == "sent") anySent = true
        waiting -= 1
        if (waiting == 0) {
          smsInFlight = false
          if (anySent && store.get(row.clientSosId)?.smsSentMs == null) {
            store.update(row.clientSosId, ContentValues().apply { put("sms_sent_ms", System.currentTimeMillis()) })
          }
          ToyamTrailModule.instance?.emitSos()
          step()
        }
      })
    }
    notifyStatus(ctx, store.get(row.clientSosId) ?: row, now, isOnline(ctx))
  }

  /** One SMS from JS (off-duty path; no SOS row here). `done` gets "sent" | "failed" | "no_permission" | "unavailable". */
  fun sendSmsFromJs(c: Context, number: String?, text: String, done: (String) -> Unit) {
    val ctx = ctx(c)
    SosSms.send(ctx, number, text, h, done = done)
  }

  // ------------------------------------------------------------------ fixes

  /** A current fix (high accuracy, 20 s) added to the SOS as `source`. */
  @SuppressLint("MissingPermission")
  private fun requestFix(ctx: Context, clientSosId: String, source: String) {
    if (fixInFlight) return // the one in flight serves this request too
    if (!TrailPoints.hasPermission(ctx) || !TrailPoints.locationEnabled(ctx)) {
      lastOwnFixTry = System.currentTimeMillis()
      return
    }
    fixInFlight = true
    lastOwnFixTry = System.currentTimeMillis()
    val cts = CancellationTokenSource()
    var finished = false
    lateinit var timeout: Runnable
    val finish: (Location?) -> Unit = { loc ->
      if (!finished) {
        finished = true
        h.removeCallbacks(timeout)
        fixInFlight = false
        val point = loc?.let { TrailPoints.fix(ctx, it) }
        if (point != null && loc != null) {
          val store = SosStore.get(ctx)
          // the SOS may have been acknowledged meanwhile: the fix still goes to it (the server keeps it)
          val id = UUID.randomUUID().toString()
          toSosLocation(point.toString(), source, id)?.let {
            store.addPoint(clientSosId, id, TrailPoints.fixTime(loc), it.toString())
            if (store.get(clientSosId)?.sosId != null && !sendInFlight) nextSendAt = 0L
          }
          ToyamTrailModule.instance?.emitSos()
          step()
        }
      }
    }
    timeout = Runnable { cts.cancel(); finish(null) }
    h.postDelayed(timeout, FIX_TIMEOUT_MS + 3_000)
    try {
      val request = CurrentLocationRequest.Builder()
        .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
        .setDurationMillis(FIX_TIMEOUT_MS)
        .setMaxUpdateAgeMillis(10_000)
        .build()
      val onSos = Executor { r -> h.post(r) }
      LocationServices.getFusedLocationProviderClient(ctx)
        .getCurrentLocation(request, cts.token)
        .addOnCompleteListener(onSos) { t -> finish(if (t.isSuccessful) t.result else null) }
    } catch (e: Throwable) {
      finish(null)
    }
  }

  // ------------------------------------------------------------------ notification + JS status

  private fun phase(row: SosStore.Row, now: Long, online: Boolean): String = when {
    row.ackMs != null -> "acknowledged"
    row.confirmedMs != null -> "sent"
    row.smsSentMs != null -> "sms_sent"
    smsInFlight -> "sending"
    online && now - row.raisedMs < CONFIRM_WAIT_MS -> "sending"
    else -> "not_sent"
  }

  /** Same words as src/sos/status.ts sosTexts. */
  private fun texts(phase: String, row: SosStore.Row, backup: String): Pair<String, String> = when (phase) {
    "acknowledged" -> {
      val name = row.ackBy?.trim().orEmpty()
      val note = row.ackNote?.trim().orEmpty()
      (if (name.isNotEmpty()) "SOS acknowledged by $name" else "SOS acknowledged") to (note.ifEmpty { "The office has your SOS." })
    }
    "sent" -> "SOS sent · office phones are ringing" to "Waiting for an orchestrator"
    "sms_sent" -> "SOS sent by SMS" to "Trying the internet too"
    "sending" -> "Sending SOS…" to "Trying to reach the office"
    else -> "SOS not sent yet · no signal" to (if (backup == "on") "Trying again" else "Trying again · SMS backup off")
  }

  private fun notifyStatus(ctx: Context, row: SosStore.Row, now: Long, online: Boolean) {
    val store = SosStore.get(ctx)
    val ph = phase(row, now, online)
    val (title, text) = texts(ph, row, SosSms.backup(ctx, store.smsNumbers))
    val key = "${row.clientSosId}|$ph|$title|$text"
    if (key == lastNotifiedKey) return
    lastNotifiedKey = key
    val phaseKey = "${row.clientSosId}|$ph"
    // ring / pop up once per new phase ("sending" stays quiet: "sent" follows within seconds)
    val alert = ph != "sending" && store.notified != phaseKey
    if (alert) store.notified = phaseKey
    SosNotifications.status(ctx, title, text, open = ph != "acknowledged", alert = alert)
    ToyamTrailModule.instance?.emitSos()
  }

  /** The map JS reads (src/sos/status.ts parseNativeSos). Times as Double (JS numbers); acknowledgedAt as the server's text. */
  fun status(c: Context): Map<String, Any?> {
    val ctx = c.applicationContext
    val store = SosStore.get(ctx)
    val now = System.currentTimeMillis()
    val backup = SosSms.backup(ctx, store.smsNumbers)
    val count = store.smsNumbers.size
    val row = store.latest(now, KEEP_ACK_MS)
      ?: return mapOf("exists" to false, "smsBackup" to backup, "smsNumberCount" to count)
    return mapOf(
      "exists" to true,
      "clientSosId" to row.clientSosId,
      "sosId" to row.sosId,
      "source" to row.source,
      "raisedAt" to row.raisedMs.toDouble(),
      "confirmedAt" to row.confirmedMs?.toDouble(),
      "acknowledgedAt" to (row.ackAtIso ?: row.ackMs?.toDouble()),
      "acknowledgedByName" to row.ackBy,
      "ackNote" to row.ackNote,
      "smsCount" to row.smsCount,
      "smsSentAt" to row.smsSentMs?.toDouble(),
      "smsInFlight" to smsInFlight,
      "smsBackup" to backup,
      "smsNumberCount" to count,
      "lastFixAt" to store.newestPointMs(row.clientSosId)?.toDouble(),
      "pending" to store.unsentCount(row.clientSosId),
      "blocked" to row.blocked,
    )
  }

  // ------------------------------------------------------------------ network, wake lock

  private fun isOnline(ctx: Context): Boolean = runCatching {
    val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return@runCatching true
    val n = cm.activeNetwork ?: return@runCatching false
    cm.getNetworkCapabilities(n)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
  }.getOrDefault(true)

  private fun registerNetwork(ctx: Context) {
    if (netCallback != null) return
    val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        h.post {
          val row = app?.let { SosStore.get(it).open() } ?: return@post
          if (row.confirmedMs == null || (app?.let { SosStore.get(it).unsentCount(row.clientSosId) } ?: 0) > 0) nextSendAt = 0L
          step()
        }
      }
    }
    runCatching { cm.registerDefaultNetworkCallback(cb); netCallback = cb }
  }

  private fun unregisterNetwork() {
    val cb = netCallback ?: return
    netCallback = null
    runCatching { app?.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) }
  }

  private fun keepAwake(ctx: Context, row: SosStore.Row, now: Long) {
    val needed = row.ackMs == null && now - row.raisedMs < WAKE_WINDOW_MS
    if (!needed) {
      releaseWake()
      return
    }
    runCatching {
      val wl = wakeLock ?: (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toyam:sos").apply { setReferenceCounted(false) }
      wakeLock = wl
      wl.acquire(STEP_MS * 4) // renewed every step; lapses by itself if the loop stops
    }
  }

  private fun releaseWake() {
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
  }

  // ------------------------------------------------------------------ util

  /** "2026-12-13T10:41:02.120+05:30" → epoch ms (TrailPoints.iso format; also without millis). */
  private fun parseIsoMs(s: String): Long? {
    for (pattern in arrayOf("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX")) {
      val ms = runCatching { java.text.SimpleDateFormat(pattern, java.util.Locale.US).parse(s)?.time }.getOrNull()
      if (ms != null) return ms
    }
    return null
  }
}
