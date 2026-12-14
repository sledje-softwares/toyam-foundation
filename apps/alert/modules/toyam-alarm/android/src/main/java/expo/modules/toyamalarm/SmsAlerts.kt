// SOS SMS received by this phone (docs/26-sos.md decision 11, "Contracts for decision 11"). Works with the JS side
// dead and with no internet:
//
//   1. SmsReceiver gives every SMS whose text starts with "TOYAM SOS" (multi-part already joined) to onSms().
//   2. onSms parses it (SosSmsParser, port of the server parser), names the sender from the cached FE list
//      (sos_sms_senders(), handed over by JS with setSenders; no match or several → "Unknown sender · check before
//      acting": it still rings, better a false alarm than a missed one), keeps it in the queue below, and rings at once
//      for the ring id "sms:<short id>" (AlarmService), unless that short id is already ringing, known acknowledged, or
//      linked to a server SOS that rings / was acknowledged.
//   3. forwardPending() sends each queued SMS to alert-device action "sms" with the device credential (from the
//      receiver at once when online, from the 20 s poll, on the network callback, and from JS). The answer's sos_id
//      links the short id to the server SOS: the "sms:" ring is replaced by the server id (or stops when acknowledged).
//      applyState() does the same from the poll (sms_short_id / client_short_id), so a phone whose SMS was forwarded
//      by another phone links too.
//   4. Offline Acknowledge (JS offers it only to orchestrator / admin): stops this phone's ring and queues the
//      acknowledgement; JS sends it with the user's session when online (forward first for the sos_id, then
//      acknowledge_sos). A linked server SOS with a queued acknowledgement is not rung again on this phone.
//
// Storage: SharedPreferences "toyam_alarm_sms" (queue keyed by short id, FE list). Cleared at sign-out. Entries are
// dropped 7 days after they arrived. The SMS text and sender never go to the log.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.content.Context
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.HandlerThread
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal object SmsAlerts {
  private const val PREFS = "toyam_alarm_sms"
  private const val KEEP_MS = 7L * 24 * 60 * 60 * 1000
  /** forwarding gives up after this long (the server refuses an SMS older than 2 days as a new SOS anyway) */
  private const val FORWARD_MAX_AGE_MS = 2L * 24 * 60 * 60 * 1000

  private val thread = HandlerThread("toyam-alarm-sms").also { it.start() }
  private val worker = Handler(thread.looper)
  private val lock = Any()
  @Volatile private var netCallback: ConnectivityManager.NetworkCallback? = null

  class Entry(
    val shortId: String,
    val from: String,
    val body: String,
    /** SMS time (SmsMessage timestamp), epoch ms */
    val receivedAtMs: Long,
    /** this phone's clock when the SMS arrived */
    val arrivedMs: Long,
    val feName: String?,
    val profileId: String?,
    val unknownSender: Boolean,
    val sosId: String?,
    val forwardedMs: Long?,
    val outcome: String?,
    val acknowledged: Boolean,
    val ackQueued: Boolean,
    val ackNote: String?,
    val ackLocalMs: Long?,
    val ackSentMs: Long?,
  ) {
    val ringId: String get() = SosPayload.smsRingId(shortId)

    fun toJson(): JSONObject = JSONObject()
      .put("from", from).put("body", body).put("received_at_ms", receivedAtMs).put("arrived_ms", arrivedMs)
      .put("fe_name", feName ?: JSONObject.NULL).put("profile_id", profileId ?: JSONObject.NULL)
      .put("unknown", unknownSender).put("sos_id", sosId ?: JSONObject.NULL)
      .put("forwarded_ms", forwardedMs ?: JSONObject.NULL).put("outcome", outcome ?: JSONObject.NULL)
      .put("acknowledged", acknowledged).put("ack_queued", ackQueued).put("ack_note", ackNote ?: JSONObject.NULL)
      .put("ack_local_ms", ackLocalMs ?: JSONObject.NULL).put("ack_sent_ms", ackSentMs ?: JSONObject.NULL)

    /** The map JS reads (src/sms/alerts.ts parseSmsAlerts). Times as Double (JS numbers). */
    fun toMap(): Map<String, Any?> = mapOf(
      "ringId" to ringId, "shortId" to shortId, "from" to from, "body" to body,
      "receivedAt" to receivedAtMs.toDouble(), "arrivedAt" to arrivedMs.toDouble(),
      "feName" to feName, "profileId" to profileId, "unknownSender" to unknownSender, "sosId" to sosId,
      "forwardedAt" to forwardedMs?.toDouble(), "outcome" to outcome, "acknowledged" to acknowledged,
      "ackQueued" to ackQueued, "ackNote" to ackNote, "ackLocalAt" to ackLocalMs?.toDouble(),
      "ackSentAt" to ackSentMs?.toDouble(),
    )

    fun copy(
      sosId: String? = this.sosId, forwardedMs: Long? = this.forwardedMs, outcome: String? = this.outcome,
      acknowledged: Boolean = this.acknowledged, ackQueued: Boolean = this.ackQueued, ackNote: String? = this.ackNote,
      ackLocalMs: Long? = this.ackLocalMs, ackSentMs: Long? = this.ackSentMs,
    ) = Entry(
      shortId, from, body, receivedAtMs, arrivedMs, feName, profileId, unknownSender, sosId, forwardedMs, outcome,
      acknowledged, ackQueued, ackNote, ackLocalMs, ackSentMs,
    )

    companion object {
      fun fromJson(shortId: String, o: JSONObject): Entry {
        fun str(k: String): String? = if (o.isNull(k)) null else o.optString(k).ifEmpty { null }
        fun long(k: String): Long? = if (o.isNull(k) || !o.has(k)) null else o.optLong(k)
        return Entry(
          shortId, o.optString("from"), o.optString("body"), o.optLong("received_at_ms"), o.optLong("arrived_ms"),
          str("fe_name"), str("profile_id"), o.optBoolean("unknown"), str("sos_id"), long("forwarded_ms"),
          str("outcome"), o.optBoolean("acknowledged"), o.optBoolean("ack_queued"), str("ack_note"),
          long("ack_local_ms"), long("ack_sent_ms"),
        )
      }
    }
  }

  private fun prefs(ctx: Context): SharedPreferences = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // ------------------------------------------------------------------ queue storage

  private fun readAll(ctx: Context): MutableMap<String, Entry> = synchronized(lock) {
    val o = runCatching { JSONObject(prefs(ctx).getString("queue", "{}") ?: "{}") }.getOrDefault(JSONObject())
    val out = LinkedHashMap<String, Entry>()
    o.keys().forEach { k -> o.optJSONObject(k)?.let { runCatching { out[k] = Entry.fromJson(k, it) } } }
    out
  }

  private fun writeAll(ctx: Context, all: Map<String, Entry>) = synchronized(lock) {
    val now = System.currentTimeMillis()
    val o = JSONObject()
    all.values.filter { now - it.arrivedMs <= KEEP_MS }.forEach { o.put(it.shortId, it.toJson()) }
    prefs(ctx).edit().putString("queue", o.toString()).apply()
  }

  private fun update(ctx: Context, shortId: String, fn: (Entry) -> Entry): Entry? = synchronized(lock) {
    val all = readAll(ctx)
    val e = all[shortId] ?: return null
    val n = fn(e)
    all[shortId] = n
    writeAll(ctx, all)
    n
  }

  fun get(ctx: Context, shortId: String): Entry? = readAll(ctx)[shortId]

  /** newest first */
  fun list(ctx: Context): List<Entry> = readAll(ctx).values.sortedByDescending { it.arrivedMs }

  /** Sign-out: forget the queue and the FE list. */
  fun clear(ctx: Context) = synchronized(lock) {
    prefs(ctx).edit().clear().apply()
    unwatchNetwork(ctx)
  }

  // ------------------------------------------------------------------ FE list (sos_sms_senders)

  /** JS hands over sos_sms_senders(): [{profile_id, fe_name, e164}]. */
  fun setSenders(ctx: Context, senders: List<Map<String, Any?>>) {
    val arr = JSONArray()
    senders.forEach { m ->
      val e164 = SosSmsParser.normalisePhone(m["e164"] as? String) ?: return@forEach
      arr.put(JSONObject().put("profile_id", m["profile_id"] as? String ?: "").put("fe_name", m["fe_name"] as? String ?: "").put("e164", e164))
    }
    prefs(ctx).edit().putString("senders", arr.toString()).putLong("senders_at", System.currentTimeMillis()).apply()
  }

  fun sendersCount(ctx: Context): Int =
    runCatching { JSONArray(prefs(ctx).getString("senders", "[]") ?: "[]").length() }.getOrDefault(0)

  fun sendersAt(ctx: Context): Long? = prefs(ctx).getLong("senders_at", -1L).takeIf { it >= 0 }

  /** (profile_id, name) of the one FE with this number; null when none or several (as the server: ambiguous) */
  private fun lookup(ctx: Context, from: String): Pair<String?, String>? {
    val e164 = SosSmsParser.normalisePhone(from) ?: return null
    val arr = runCatching { JSONArray(prefs(ctx).getString("senders", "[]") ?: "[]") }.getOrDefault(JSONArray())
    val hits = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }.filter { it.optString("e164") == e164 }
    if (hits.size != 1) return null
    val h = hits[0]
    val name = h.optString("fe_name").trim()
    return (h.optString("profile_id").ifEmpty { null }) to (name.ifEmpty { "Field operator" })
  }

  // ------------------------------------------------------------------ an SMS arrived

  /**
   * Called by SmsReceiver (main thread) for an SMS starting "TOYAM SOS". Stores it and rings. Returns the short id when
   * the SMS should be forwarded (always, unless signed out).
   */
  fun onSms(ctx: Context, from: String, body: String, receivedAtMs: Long): String? {
    val store = AlarmStore.get(ctx)
    if (store.deviceId == null) return null // signed out: this phone no longer rings for SOS
    val now = System.currentTimeMillis()
    val parsed = SosSmsParser.parse(body, receivedAtMs)
    if (!parsed.isSos) return null
    val shortId = SosSmsParser.localShortId(parsed, from, body, receivedAtMs)
    val known = lookup(ctx, from)
    val existing = get(ctx, shortId)
    val entry = existing ?: Entry(
      shortId, from, body, receivedAtMs, now, known?.second, known?.first, known == null,
      null, null, null, false, false, null, null, null,
    )
    if (existing == null) {
      synchronized(lock) {
        val all = readAll(ctx)
        all[shortId] = entry
        writeAll(ctx, all)
      }
    }
    // a later SMS of the same SOS (another round): ring again only if nothing has answered it yet
    val ringId = entry.ringId
    val linked = entry.sosId
    val stopped = entry.acknowledged || entry.ackQueued || store.isAcknowledged(ringId) ||
      (linked != null && store.isAcknowledged(linked))
    if (!stopped) {
      if (linked != null) {
        // already linked: ring the server SOS (no-op when it rings)
        val p = payload(entry, parsed).copy(sosId = linked, unknownSender = false)
        startRing(ctx, p)
      } else {
        startRing(ctx, payload(entry, parsed))
      }
    }
    ToyamAlarmModule.instance?.emitSms()
    return shortId
  }

  /** ISO 8601 UTC ("2026-12-14T04:41:05.120Z"); no java.time (minSdk below 26) */
  private fun iso(ms: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    .apply { timeZone = TimeZone.getTimeZone("UTC") }
    .format(Date(ms))

  private fun payload(e: Entry, p: SosSmsParser.Parsed): SosPayload = SosPayload(
    sosId = e.ringId,
    feName = if (e.unknownSender) null else e.feName,
    raisedAt = iso(e.receivedAtMs),
    lat = p.lat,
    lon = p.lon,
    accuracyM = p.accuracyM,
    smsReceivedAt = iso(e.receivedAtMs),
    unknownSender = e.unknownSender,
    smsFrom = e.from.take(64),
  )

  /** The ring payload of a stored entry (the alarm service needs it after a restart). */
  fun payloadOf(e: Entry): SosPayload = payload(e, SosSmsParser.parse(e.body, e.receivedAtMs))

  private fun startRing(ctx: Context, p: SosPayload) {
    try {
      // allowed from an SMS_RECEIVED broadcast: the system puts the receiving app on a short foreground-service
      // allowlist (check on Android 12+ phones, README "Needs a real phone")
      AlarmService.start(ctx, AlarmService.ringIntent(ctx, p, confirmed = true))
    } catch (e: Exception) {
      val store = AlarmStore.get(ctx)
      store.savePayload(p)
      store.confirmOpen(p.sosId)
      AlarmNotifications.postWithoutService(ctx, listOf(store.payload(p.sosId) ?: p))
    }
  }

  // ------------------------------------------------------------------ forward to the server

  private fun needsForward(e: Entry, now: Long): Boolean =
    e.forwardedMs == null && now - e.arrivedMs <= FORWARD_MAX_AGE_MS

  private fun pendingWork(ctx: Context): Boolean {
    val now = System.currentTimeMillis()
    return list(ctx).any { needsForward(it, now) || (it.ackQueued && it.ackSentMs == null) }
  }

  /**
   * Blocking (worker threads only): forward every SMS not forwarded yet. Returns true when nothing is left to forward.
   * `only` = forward just that short id (JS before an acknowledgement).
   */
  fun forwardPending(ctx: Context, timeoutMs: Int = 15_000, only: String? = null): Boolean {
    val cred = AlarmStore.get(ctx).credential() ?: return false
    val now = System.currentTimeMillis()
    var allDone = true
    var tried = false
    for (e in list(ctx)) {
      if (only != null && e.shortId != only) continue
      if (!needsForward(e, now)) continue
      tried = true
      when (val r = AlarmClient.sms(cred, e.from, e.body, e.receivedAtMs, timeoutMs)) {
        is AlarmClient.Result.Ok -> {
          val a = r.value
          update(ctx, e.shortId) { it.copy(forwardedMs = System.currentTimeMillis(), outcome = a.outcome) }
          if (a.sosId != null) link(ctx, e.shortId, a.sosId, a.acknowledged)
        }
        AlarmClient.Result.Refused -> {
          AlarmStore.get(ctx).refused = true
          allDone = false
        }
        AlarmClient.Result.Failed -> allDone = false
      }
    }
    if (tried) ToyamAlarmModule.instance?.emitSms()
    if (pendingWork(ctx)) watchNetwork(ctx) else unwatchNetwork(ctx)
    return allDone
  }

  /** Forward on a worker thread (receiver, network callback). `done` runs on that thread. */
  fun forwardAsync(ctx: Context, timeoutMs: Int = 15_000, done: (() -> Unit)? = null) {
    val app = ctx.applicationContext
    worker.post {
      runCatching { forwardPending(app, timeoutMs) }
      done?.invoke()
    }
  }

  /** The poll's short ids: link every SMS that is not linked yet. Any thread. */
  fun applyState(ctx: Context, links: List<AlarmClient.ShortLink>) {
    if (links.isEmpty()) return
    val byShort = links.groupBy { it.shortId }
    list(ctx).forEach { e ->
      val hit = byShort[e.shortId]?.firstOrNull() ?: return@forEach
      if (e.sosId == null || hit.acknowledged != e.acknowledged) link(ctx, e.shortId, hit.sosId, hit.acknowledged)
    }
  }

  /** The SMS is the server SOS `sosId`: swap the ring (or stop it when acknowledged). Any thread. */
  fun link(ctx: Context, shortId: String, sosId: String, acknowledged: Boolean) {
    val sid = sosId.lowercase()
    val e = update(ctx, shortId) { it.copy(sosId = sid, acknowledged = it.acknowledged || acknowledged) } ?: return
    val store = AlarmStore.get(ctx)
    when {
      acknowledged -> AlarmService.stopIds(ctx, listOf(e.ringId, sid))
      // acknowledged on this phone while offline, acknowledgement still queued: do not ring the server SOS here again
      e.ackQueued -> {
        store.markAcknowledged(listOf(e.ringId, sid))
        AlarmService.stopIds(ctx, listOf(e.ringId, sid))
      }
      // stopped here before (acknowledged locally and sent): nothing to swap
      store.isAcknowledged(e.ringId) && !AlarmService.openIds().contains(e.ringId) -> Unit
      else -> AlarmService.linkSms(ctx, e.ringId, payloadOf(e).copy(sosId = sid, unknownSender = false))
    }
    ToyamAlarmModule.instance?.emitSms()
  }

  // ------------------------------------------------------------------ offline acknowledgement

  /** Orchestrator / admin on this phone (JS checks the role): stop this ring, queue the acknowledgement. */
  fun acknowledgeOffline(ctx: Context, shortId: String, note: String?): Entry? {
    val e = update(ctx, shortId) {
      it.copy(ackQueued = true, ackNote = note?.trim()?.take(500)?.ifEmpty { null }, ackLocalMs = System.currentTimeMillis())
    } ?: return null
    val ids = listOfNotNull(e.ringId, e.sosId)
    AlarmStore.get(ctx).markAcknowledged(ids)
    AlarmService.stopIds(ctx, ids)
    watchNetwork(ctx)
    ToyamAlarmModule.instance?.emitSms()
    return e
  }

  /** JS sent the queued acknowledgement (or there was nothing to send it to). */
  fun ackSent(ctx: Context, shortId: String, acknowledged: Boolean) {
    update(ctx, shortId) { it.copy(ackSentMs = System.currentTimeMillis(), acknowledged = it.acknowledged || acknowledged) }
    if (!pendingWork(ctx)) unwatchNetwork(ctx)
    ToyamAlarmModule.instance?.emitSms()
  }

  // ------------------------------------------------------------------ network back → forward, tell JS

  private fun watchNetwork(ctx: Context) {
    if (netCallback != null) return
    val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val app = ctx.applicationContext
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
          // JS (when alive) sends queued acknowledgements on this event
          forwardAsync(app, 15_000) { ToyamAlarmModule.instance?.emitSms() }
        }
      }
    }
    runCatching {
      cm.registerDefaultNetworkCallback(cb)
      netCallback = cb
    }
  }

  private fun unwatchNetwork(ctx: Context) {
    val cb = netCallback ?: return
    netCallback = null
    val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    runCatching { cm.unregisterNetworkCallback(cb) }
  }
}
