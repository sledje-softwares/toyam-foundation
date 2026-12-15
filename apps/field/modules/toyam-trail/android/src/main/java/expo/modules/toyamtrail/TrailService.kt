// D89 foreground service of type "location": while the FE is on duty it records one point every 10 minutes, also with
// the screen off and in Doze, queues every point in TrailStore (SQLite) and sends the queue to location-trail
// (TrailSender). Spec: docs/25-fe-location-trail.md "While on duty (native foreground service)".
//
// Why a foreground service started from the app: Android lets a location-type foreground service use the ordinary
// "while using the app" permission when it is started while the app is visible (the FE taps Start duty).
// ACCESS_BACKGROUND_LOCATION stays blocked (app.json). The ongoing notification is shown the whole time; tracking is
// never hidden.
//
// The 10-minute tick: AlarmManager.setAndAllowWhileIdle(ELAPSED_REALTIME_WAKEUP) → TrailAlarmReceiver → onAlarm().
//   - Handler.postDelayed / a coroutine delay do not run while the CPU sleeps (screen off), and holding a wake lock for
//     the whole duty would drain the battery.
//   - setExactAndAllowWhileIdle needs SCHEDULE_EXACT_ALARM (denied by default on Android 14+): not worth a settings trip.
//   - setAndAllowWhileIdle fires in Doze too (inexact; in deep Doze the system allows one such alarm per app about every
//     9 minutes, so a 10-minute period fits); the spec accepts a drift of a few minutes.
//   - WorkManager's minimum period is 15 minutes and it is deferred in Doze: too coarse.
//   The receiver holds a partial wake lock (≤ 90 s) for the fix and the send. The next alarm is set at the start of
//   every tick, so one failed tick does not end the chain. The receiver only talks to the running service in this
//   process (no service start from the background: Android 12+ refuses that for a location service).
//
// Each tick records exactly one point: permission missing → permission_off; location services off → location_off;
// otherwise a fused current fix (high accuracy, give up after 60 s) → fix (lat, lon, accuracy, mocked, fix time) or
// no_fix. Location on / off changes are recorded at once (runtime PROVIDERS_CHANGED receiver); on location_on a fix is
// taken at once and "Location is on again" is posted. location_off / permission_off / two no_fix in a row post the
// "Location problems" notification.
//
// Sending: after every new point and when the network comes back (default NetworkCallback). 401 / 403 → duty stops
// (nothing dropped), the JS card shows off duty.
//
// Restart: START_STICKY. A sticky restart records duty_resumed and continues — when Android allows a location service
// to start then; when it refuses (Android 14+ without background permission, or the permission was revoked, which also
// kills the process), the service stops without a notification and the app restarts it at the next open (JS
// src/ui/DutyProvider.tsx, which also records duty_resumed). No boot receiver (spec).
//
// End duty: duty_end is recorded, the tick and receivers stop, the notification changes to "Duty ended · Sending your
// last locations", and the service stays until the queue is sent or 10 minutes pass; what is left is sent at the next
// app open (module flush) or the next duty.
//
// Threads: "toyam-trail" HandlerThread for state, fixes and callbacks; one single-thread executor for HTTP.
//
// NOT COMPILED OR RUN HERE (no Android build in this session), like modules/toyam-recorder. See README "Needs a phone".
package expo.modules.toyamtrail

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import expo.modules.toyamrecorder.RecorderShortcut
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class TrailService : Service() {
  private lateinit var thread: HandlerThread
  private lateinit var bg: Handler
  private lateinit var sendExec: ExecutorService
  private lateinit var store: TrailStore

  private var started = false
  private var ending = false
  private var endDeadline = 0L
  private var fixInFlight = false
  private val fixWaiters = mutableListOf<(String) -> Unit>()
  private var providersReceiver: BroadcastReceiver? = null
  private var netCallback: ConnectivityManager.NetworkCallback? = null
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    thread = HandlerThread("toyam-trail").also { it.start() }
    bg = Handler(thread.looper)
    sendExec = Executors.newSingleThreadExecutor()
    store = TrailStore.get(this)
    instance = this
    // D91: the Video / Audio buttons follow the recorder; an open "Send SOS?" question is never replaced
    RecorderShortcut.onChanged = {
      bg.post { if (running && !ending && !SosSender.armed) TrailNotifications.updateOngoing(this, ending = false) }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    // D90 SOS actions of the "On duty" notification (SosNotifications): handled by SosSender on its own thread
    if (action == ACTION_SOS_ARM || action == ACTION_SOS_SEND || action == ACTION_SOS_CANCEL) {
      when (action) {
        ACTION_SOS_ARM -> SosSender.arm(this)
        ACTION_SOS_SEND -> SosSender.raise(this, "notification", null)
        else -> SosSender.cancelArm(this)
      }
      if (!running) stopSelf(startId)
      return if (store.onDuty) START_STICKY else START_NOT_STICKY
    }
    if (action == ACTION_START || action == ACTION_RESUME) {
      // started with startForegroundService(): startForeground must come at once, whatever happens next
      val resumed = action == ACTION_RESUME
      if (!goForeground(ending = false)) {
        bg.post { failStart(resumed) }
        return START_NOT_STICKY
      }
      bg.post { begin(resumed) }
      return START_STICKY
    }
    if (action == null) {
      // sticky restart by Android after it killed the process: no JS, maybe no while-in-use access
      if (!store.onDuty) {
        stopSelf()
        return START_NOT_STICKY
      }
      if (!TrailPoints.hasPermission(this) || !goForeground(ending = false)) {
        bg.post { cannotResume() }
        return START_NOT_STICKY
      }
      bg.post { begin(resumed = true) }
      return START_STICKY
    }
    return if (store.onDuty) START_STICKY else START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    if (instance === this) {
      instance = null
      RecorderShortcut.onChanged = null
    }
    unregisterAll()
    cancelAlarm()
    releaseWake()
    runCatching { sendExec.shutdown() }
    thread.quitSafely()
    ToyamTrailModule.instance?.emitStatus()
    super.onDestroy()
  }

  // ------------------------------------------------------------------ start / resume / end

  private fun goForeground(ending: Boolean): Boolean = try {
    val notif = TrailNotifications.ongoing(this, ending)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(TrailNotifications.ONGOING_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
    } else {
      startForeground(TrailNotifications.ONGOING_ID, notif)
    }
    true
  } catch (e: Throwable) {
    // SecurityException (no permission / not eligible), ForegroundServiceStartNotAllowedException (background start)
    false
  }

  private fun begin(resumed: Boolean) {
    if (started && !ending && store.onDuty) {
      // Start duty again while running (credential refreshed by the module): nothing new to record
      emit()
      return
    }
    val now = System.currentTimeMillis()
    ending = false
    started = true
    running = true
    store.stoppedReason = null
    if (resumed && store.onDuty) {
      if (store.since == null) store.since = now
      store.record("duty_resumed", now, TrailPoints.event(this, "duty_resumed", now))
    } else {
      store.onDuty = true
      store.since = now
      store.record("duty_start", now, TrailPoints.event(this, "duty_start", now))
    }
    store.locationWasEnabled = TrailPoints.locationEnabled(this)
    registerProviders()
    registerNetwork()
    TrailNotifications.cancelAll(this)
    emit()
    tick() // fix at once, and the first alarm
    SosSender.resume(this) // D90: an SOS left open when the process died carries on
  }

  /**
   * Start refused by Android (should not happen: the module checks the permission and JS is in the foreground). A new
   * duty is turned off ("start_failed"); a resume keeps the duty on so the next app open tries again.
   */
  private fun failStart(resumed: Boolean) {
    if (started) return // already running a duty: keep it
    if (!resumed) {
      store.onDuty = false
      store.stoppedReason = "start_failed"
    }
    stopEverything()
  }

  /** Sticky restart Android did not let us run: say why if we can, keep the duty on for the next app open. */
  private fun cannotResume() {
    val now = System.currentTimeMillis()
    if (!TrailPoints.hasPermission(this) && store.lastKind != "permission_off") {
      store.record("permission_off", now, TrailPoints.event(this, "permission_off", now))
      TrailNotifications.problem(this, "permission_off")
    }
    // a short send attempt; Android may refuse network to a background process, the queue keeps the point
    sendExec.execute {
      TrailSender.sendAll(this)
      bg.post { stopEverything() }
    }
  }

  /** End duty (module call or ACTION_END). */
  fun requestEnd(reason: String? = null, note: String? = null) {
    bg.post {
      if (ending) return@post
      val now = System.currentTimeMillis()
      if (store.onDuty) store.record("duty_end", now, TrailPoints.dutyEnd(this, now, reason, note))
      store.onDuty = false
      ending = true
      endDeadline = SystemClock.elapsedRealtime() + END_DRAIN_MS
      cancelAlarm()
      unregisterProviders()
      TrailNotifications.cancelAll(this)
      TrailNotifications.updateOngoing(this, ending = true)
      emit()
      drainThenStop()
    }
  }

  private fun drainThenStop() {
    send { result ->
      if (!ending) return@send // a new duty started meanwhile
      if (result == TrailSender.Result.EMPTY || result == TrailSender.Result.BLOCKED_FORBIDDEN ||
        result == TrailSender.Result.BLOCKED_UNAUTHORIZED || SystemClock.elapsedRealtime() >= endDeadline
      ) {
        stopEverything()
      } else {
        bg.postDelayed({ if (ending) drainThenStop() }, 60_000)
      }
    }
  }

  /** The server refused the current credential: stop, drop nothing, JS shows off duty. */
  private fun blocked(reason: String) {
    store.onDuty = false
    store.stoppedReason = reason
    TrailNotifications.cancelAll(this)
    stopEverything()
  }

  private fun stopEverything() {
    running = false
    started = false
    ending = false
    unregisterAll()
    cancelAlarm()
    releaseWake()
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
      else @Suppress("DEPRECATION") stopForeground(true)
    }
    emit()
    stopSelf()
  }

  // ------------------------------------------------------------------ tick

  /** From TrailAlarmReceiver, on the main thread while the alarm's wake lock is held. */
  fun onAlarm() {
    acquireWake()
    bg.post { tick() }
  }

  private fun tick() {
    if (ending || !store.onDuty) return
    scheduleAlarm() // first, so a failed tick does not end the chain
    scheduleSosTick()
    RecorderShortcut.uploadIfWaiting(this) // D91: another try every 10 minutes for parts not sent yet
    acquireWake()
    val now = System.currentTimeMillis()
    when {
      !TrailPoints.hasPermission(this) -> {
        store.record("permission_off", now, TrailPoints.event(this, "permission_off", now))
        TrailNotifications.problem(this, "permission_off")
        afterPoint()
      }
      !TrailPoints.locationEnabled(this) -> {
        store.record("location_off", now, TrailPoints.event(this, "location_off", now))
        TrailNotifications.problem(this, "location_off")
        afterPoint()
      }
      else -> takeFix { afterPoint() }
    }
  }

  /** Fix now (JS "Try again"); resolves with the kind recorded. Does not move the 10-minute schedule. */
  fun fixNow(cb: (String) -> Unit) {
    bg.post {
      if (ending || !store.onDuty) { cb("off_duty"); return@post }
      when {
        !TrailPoints.hasPermission(this) -> cb("permission_off")
        !TrailPoints.locationEnabled(this) -> cb("location_off")
        else -> {
          acquireWake()
          takeFix { kind -> afterPoint(); cb(kind) }
        }
      }
    }
  }

  /**
   * Ask the fused provider for one current fix (high accuracy, up to 60 s) and record fix / no_fix. Concurrent callers
   * share the request in flight. `done` gets "fix" or "no_fix" (or "permission_off" when the provider refused).
   */
  @SuppressLint("MissingPermission")
  private fun takeFix(done: (String) -> Unit) {
    fixWaiters.add(done)
    if (fixInFlight) return
    fixInFlight = true
    val cts = CancellationTokenSource()
    var finished = false
    lateinit var timeout: Runnable
    val finish: (Location?, Boolean) -> Unit = { loc, denied ->
      if (!finished) {
        finished = true
        bg.removeCallbacks(timeout)
        fixInFlight = false
        val now = System.currentTimeMillis()
        val point = if (loc != null) TrailPoints.fix(this, loc) else null
        val kind = when {
          denied -> {
            store.record("permission_off", now, TrailPoints.event(this, "permission_off", now))
            TrailNotifications.problem(this, "permission_off")
            "permission_off"
          }
          point != null && loc != null -> {
            store.record("fix", TrailPoints.fixTime(loc), point)
            SosSender.onDutyFix(this, point) // D90
            TrailNotifications.cancelProblem(this)
            "fix"
          }
          else -> {
            store.record("no_fix", now, TrailPoints.event(this, "no_fix", now))
            if (store.noFixStreak >= NO_FIX_PROBLEM_STREAK) TrailNotifications.problem(this, "no_fix")
            "no_fix"
          }
        }
        val waiters = fixWaiters.toList()
        fixWaiters.clear()
        waiters.forEach { runCatching { it(kind) } }
      }
    }
    timeout = Runnable { cts.cancel(); finish(null, false) }
    bg.postDelayed(timeout, FIX_TIMEOUT_MS + 5_000)
    try {
      val request = CurrentLocationRequest.Builder()
        .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
        .setDurationMillis(FIX_TIMEOUT_MS)
        .setMaxUpdateAgeMillis(30_000) // a fix from the last 30 s is as good as a new one
        .build()
      val onBg = Executor { r -> bg.post(r) }
      LocationServices.getFusedLocationProviderClient(this)
        .getCurrentLocation(request, cts.token)
        .addOnCompleteListener(onBg) { t -> finish(if (t.isSuccessful) t.result else null, false) }
    } catch (e: SecurityException) {
      finish(null, true)
    } catch (e: Throwable) {
      finish(null, false)
    }
  }

  private fun afterPoint() {
    emit()
    send { releaseWake() }
  }

  // ------------------------------------------------------------------ send

  private fun send(then: (TrailSender.Result) -> Unit) {
    if (sendExec.isShutdown) return
    sendExec.execute {
      val result = TrailSender.sendAll(this)
      bg.post {
        when (result) {
          TrailSender.Result.BLOCKED_UNAUTHORIZED -> blocked("unauthorized")
          TrailSender.Result.BLOCKED_FORBIDDEN -> blocked("forbidden")
          else -> emit()
        }
        then(result)
      }
    }
  }

  // ------------------------------------------------------------------ location on / off, network back

  private fun registerProviders() {
    if (providersReceiver != null) return
    val r = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        bg.post { onProvidersChanged() }
      }
    }
    val filter = IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION)
    // a system broadcast; EXPORTED so it is delivered on every Android version. A fake broadcast from another app only
    // makes us re-read the real state below.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) registerReceiver(r, filter, Context.RECEIVER_EXPORTED)
    else registerReceiver(r, filter)
    providersReceiver = r
  }

  private fun onProvidersChanged() {
    val enabled = TrailPoints.locationEnabled(this)
    if (enabled == store.locationWasEnabled) return // PROVIDERS_CHANGED fires once per provider
    store.locationWasEnabled = enabled
    if (ending || !store.onDuty) return
    val now = System.currentTimeMillis()
    acquireWake()
    if (!enabled) {
      store.record("location_off", now, TrailPoints.event(this, "location_off", now))
      TrailNotifications.problem(this, "location_off")
      afterPoint()
    } else {
      store.record("location_on", now, TrailPoints.event(this, "location_on", now))
      TrailNotifications.backOn(this)
      emit()
      if (TrailPoints.hasPermission(this)) takeFix { afterPoint() } else afterPoint()
    }
  }

  private fun registerNetwork() {
    if (netCallback != null) return
    val cm = getSystemService(ConnectivityManager::class.java) ?: return
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        bg.post {
          if (store.queued() > 0) send { }
          RecorderShortcut.uploadIfWaiting(this@TrailService) // D91: recorded parts waited for the network
        }
      }
    }
    runCatching { cm.registerDefaultNetworkCallback(cb); netCallback = cb }
  }

  private fun unregisterProviders() {
    providersReceiver?.let { runCatching { unregisterReceiver(it) } }
    providersReceiver = null
  }

  private fun unregisterAll() {
    unregisterProviders()
    netCallback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
    netCallback = null
  }

  // ------------------------------------------------------------------ alarm, wake lock

  private fun alarmIntent(): PendingIntent = PendingIntent.getBroadcast(
    this, 0, Intent(this, TrailAlarmReceiver::class.java).setAction(TrailAlarmReceiver.ACTION_TICK),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private fun scheduleAlarm() {
    runCatching {
      val am = getSystemService(AlarmManager::class.java) ?: return@runCatching
      am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + tickMs(), alarmIntent())
    }
  }

  // ------------------------------------------------------------------ D90 SOS: tick every minute while one is open

  /** 10 minutes; 1 minute while an SOS is open (docs/26 "Notification bar" step 4). */
  private fun tickMs(): Long = if (SosSender.isOpen(this)) SOS_TICK_MS else TICK_MS

  /** Backup for the 1-minute alarm (Doze may delay setAndAllowWhileIdle; SosSender holds a wake lock meanwhile). */
  private val sosTick = Runnable { if (!ending && store.onDuty && SosSender.isOpen(this)) { acquireWake(); tick() } }

  private fun scheduleSosTick() {
    bg.removeCallbacks(sosTick)
    if (SosSender.isOpen(this)) bg.postDelayed(sosTick, SOS_TICK_MS + 5_000)
  }

  /** SosSender: an SOS was raised (tick → 1 minute) or acknowledged (back to 10 minutes). */
  fun onSosChanged() {
    bg.post {
      if (ending || !store.onDuty) return@post
      scheduleAlarm()
      scheduleSosTick()
    }
  }

  private fun cancelAlarm() {
    runCatching { getSystemService(AlarmManager::class.java)?.cancel(alarmIntent()) }
  }

  private fun acquireWake() {
    runCatching {
      val wl = wakeLock ?: (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toyam:trail").apply { setReferenceCounted(false) }
      wakeLock = wl
      wl.acquire(WAKE_MS) // timeout: never held longer than one fix + one send
    }
  }

  private fun releaseWake() {
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
  }

  private fun emit() {
    ToyamTrailModule.instance?.emitStatus()
  }

  companion object {
    const val ACTION_START = "expo.modules.toyamtrail.START"
    const val ACTION_RESUME = "expo.modules.toyamtrail.RESUME"
    /** D90 notification actions: SOS (click 1), Send SOS (click 2), Cancel */
    const val ACTION_SOS_ARM = "expo.modules.toyamtrail.SOS_ARM"
    const val ACTION_SOS_SEND = "expo.modules.toyamtrail.SOS_SEND"
    const val ACTION_SOS_CANCEL = "expo.modules.toyamtrail.SOS_CANCEL"

    private const val TICK_MS = 10L * 60 * 1000
    private const val SOS_TICK_MS = 60L * 1000
    private const val FIX_TIMEOUT_MS = 60_000L
    private const val WAKE_MS = 90_000L
    private const val END_DRAIN_MS = 10L * 60 * 1000
    private const val NO_FIX_PROBLEM_STREAK = 2

    /** The running service in this process (null when stopped or the process was restarted). */
    @Volatile
    var instance: TrailService? = null

    /** The foreground service is running in this process right now. */
    @Volatile
    var running: Boolean = false
  }
}
