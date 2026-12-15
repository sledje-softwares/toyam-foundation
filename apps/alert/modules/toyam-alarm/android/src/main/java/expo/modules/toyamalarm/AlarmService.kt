// The ring (docs/26 "Native"): a foreground service of type mediaPlayback, started by AlarmMessagingService on a
// high-priority FCM data message (Android allows that start from the background), by JS (ring while the app is open
// and realtime saw an SOS) or by the Test ring.
//
// While at least one SOS is open on this phone:
//   - MediaPlayer loops res/raw/sos_alarm with AudioAttributes.USAGE_ALARM (rings in silent / vibrate mode); the alarm
//     stream volume is saved, raised to max (re-raised every 5 s, so the volume keys cannot silence it) and restored
//     when the ring stops;
//   - Vibrator waveform on repeat; partial wake lock;
//   - one ongoing notification (AlarmNotifications) with a full-screen intent to toyamalert://sos/<id>, posted anew
//     (next id) for each new SOS so that every one opens full screen / pops up, also while another one rings;
//   - every 20 s a poll of alert-device "state" with the stored device credential (no JS needed): an SOS the server
//     reports acknowledged, or no longer lists as open, stops; open SOS the phone did not know start ringing.
//
// Rules:
//   - an id already ringing (or quiet after the cap) is not started again: a repeated sos_ring only refreshes the
//     payload and counts as a server confirmation;
//   - an id known to be acknowledged never rings again;
//   - 30-minute cap per SOS: when the server has not confirmed an SOS open for 30 minutes (no push, every poll failed),
//     its sound stops and the notification stays ("No answer from the server"); the next push or successful poll that
//     still lists it open starts the sound again. With the server reachable an SOS rings until it is acknowledged.
//   - Test ring: 5 s, ignored while a real SOS rings; a real SOS during a Test ring replaces it.
//   - SOS SMS (decision 11, SmsAlerts.kt): rings under the id "sms:<short id>" until the server links it to its SOS
//     (forward answer or the poll's sms_short_id / client_short_id): then linkSms swaps it for the server id. The poll
//     never stops an "sms:" id for not being listed (the server does not know it by that name); before each poll
//     the queued SMS are forwarded. After a sticky restart unlinked SMS rings come back from the queue.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

class AlarmService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private lateinit var worker: Handler
  private var workerThread: HandlerThread? = null

  /** SOS ids open on this phone, newest first; value = payload for the notification */
  private val open = LinkedHashMap<String, SosPayload>()
  /** ids whose sound is off (30-minute cap); still open, still in the notification */
  private val quiet = HashSet<String>()
  private var testUntil = 0L

  private var player: MediaPlayer? = null
  private var savedAlarmVolume: Int? = null
  private var focusRequest: AudioFocusRequest? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var vibrating = false
  private var foreground = false
  /** AlarmNotifications.popId counter: +1 for each new SOS while a notification is already showing */
  private var pop = 0
  @Volatile
  private var polling = false
  /** sticky restart: wait for the first poll before deciding the service is idle */
  private var restoring = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    workerThread = HandlerThread("toyam-alarm-poll").also { it.start() }
    worker = Handler(workerThread!!.looper)
  }

  override fun onDestroy() {
    stopSound()
    main.removeCallbacksAndMessages(null)
    worker.removeCallbacksAndMessages(null)
    workerThread?.quitSafely()
    if (instance === this) instance = null
    publish()
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // startForegroundService() demands startForeground() within seconds, whatever the action turns out to be. For a ring
    // the FIRST notification must already carry the SOS: Android opens the full-screen intent of a new notification only,
    // an update comes too late (an empty one first opened Home instead of the alert screen).
    val payload = if (intent?.action == ACTION_RING) intent.extras?.let { b ->
      SosPayload.fromMap(KEYS.associateWith { k -> b.getString(k) }, allowSms = true)
    } else null
    if (payload != null && !AlarmStore.get(this).isAcknowledged(payload.sosId)) {
      ring(payload, confirmed = intent?.getBooleanExtra(EXTRA_CONFIRMED, true) ?: true)
      finishIfIdle()
      return START_STICKY
    }
    goForeground()
    when (intent?.action) {
      ACTION_TEST -> test(intent.getLongExtra(EXTRA_SECONDS, 5L).coerceIn(1L, 15L))
      ACTION_STOP -> stop(intent.getStringArrayExtra(EXTRA_IDS)?.toList() ?: emptyList())
      ACTION_STOP_ALL -> stopAll()
      null -> {
        // sticky restart after the process was killed: Android re-creates the service without the intent. The open
        // SOS are not in memory any more; one poll now (or the next push) brings them back.
        restoring = true
        restoreSmsRings()
        poll()
      }
    }
    finishIfIdle()
    return START_STICKY
  }

  // ------------------------------------------------------------------ actions

  /** `popUp` = false: the same SOS under another id (swapSms), it already popped up */
  private fun ring(p: SosPayload, confirmed: Boolean, popUp: Boolean = true) {
    val store = AlarmStore.get(this)
    if (store.isAcknowledged(p.sosId)) return
    store.savePayload(p)
    if (confirmed) store.confirmOpen(p.sosId)
    val merged = store.payload(p.sosId) ?: p
    val known = open.containsKey(p.sosId)
    // newest first: a new SOS goes to the front, a known one keeps its place
    if (known) open[p.sosId] = merged
    else {
      val rest = LinkedHashMap(open)
      open.clear()
      open[p.sosId] = merged
      open.putAll(rest)
    }
    if (confirmed) quiet.remove(p.sosId)
    testUntil = 0L
    if (!known && popUp && foreground) pop += 1
    updateNotification()
    startSoundIfNeeded()
    startPolling()
    publish()
  }

  private fun test(seconds: Long) {
    if (open.isNotEmpty()) return // a real SOS is ringing
    testUntil = System.currentTimeMillis() + seconds * 1000
    startSoundIfNeeded()
    updateNotification()
    publish()
    main.postDelayed({
      if (open.isEmpty() && System.currentTimeMillis() >= testUntil) {
        testUntil = 0L
        stopSound()
        publish()
        finishIfIdle()
      }
    }, seconds * 1000 + 50)
  }

  /** sticky restart: SMS rings that no server answer has replaced yet (SmsAlerts queue) */
  private fun restoreSmsRings() {
    val store = AlarmStore.get(this)
    val now = System.currentTimeMillis()
    SmsAlerts.list(this).forEach { e ->
      if (e.sosId == null && !e.acknowledged && !e.ackQueued && !store.isAcknowledged(e.ringId) &&
        now - e.arrivedMs < SMS_RESTORE_MS
      ) ring(SmsAlerts.payloadOf(e), confirmed = true)
    }
  }

  /** main thread: the SMS ring `ringId` is the server SOS `p.sosId` (ring that first, then stop the SMS id) */
  internal fun swapSms(ringId: String, p: SosPayload) {
    val old = open[ringId] ?: AlarmStore.get(this).payload(ringId)
    ring(if (old != null) p.mergedOver(old.copy(sosId = p.sosId)) else p, confirmed = true, popUp = !open.containsKey(ringId))
    stop(listOf(ringId))
  }

  /** acknowledged: never ring these again on this phone */
  fun stop(ids: Collection<String>) {
    val norm = ids.map { it.lowercase() }
    AlarmStore.get(this).markAcknowledged(norm)
    var changed = false
    norm.forEach { if (open.remove(it) != null) changed = true; quiet.remove(it) }
    if (changed) {
      if (open.keys.all { it in quiet }) stopSound()
      updateNotification()
      publish()
    }
    finishIfIdle()
  }

  /** sign-out: everything off (the device is unregistered, no more pushes) */
  private fun stopAll() {
    open.clear()
    quiet.clear()
    testUntil = 0L
    stopSound()
    publish()
  }

  private fun finishIfIdle() {
    if (open.isEmpty() && testUntil == 0L && !restoring) {
      polling = false
      stopSound()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
      else @Suppress("DEPRECATION") stopForeground(true)
      foreground = false
      AlarmNotifications.cancel(this)
      stopSelf()
    }
  }

  // ------------------------------------------------------------------ notification

  private fun currentNotification() =
    if (open.isEmpty() && testUntil > 0L) AlarmNotifications.test(this)
    else AlarmNotifications.alarm(this, open.values.toList(), sounding = open.isEmpty() || open.keys.any { it !in quiet })

  private fun goForeground() {
    val n = currentNotification()
    val id = AlarmNotifications.popId(pop) // a changed id: Android removes the previous notification of this service
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(id, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(id, n)
    }
    if (!foreground) AlarmNotifications.cancelFallback(this)
    foreground = true
  }

  private fun updateNotification() {
    if (open.isEmpty() && testUntil == 0L) return
    goForeground()
  }

  // ------------------------------------------------------------------ sound, vibration, wake lock

  private val alarmAttrs: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_ALARM)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
    .build()

  private fun startSoundIfNeeded() {
    val shouldSound = testUntil > 0L || open.keys.any { it !in quiet }
    if (!shouldSound) {
      stopSound()
      return
    }
    acquireWakeLock()
    raiseVolume()
    if (player == null) {
      player = runCatching {
        MediaPlayer.create(this, R.raw.sos_alarm, alarmAttrs, audioManager()?.generateAudioSessionId() ?: 0)
      }.getOrNull()?.apply {
        isLooping = true
        start()
      }
    }
    startVibration()
    main.removeCallbacks(guard)
    main.postDelayed(guard, GUARD_MS)
  }

  /** every 5 s while sounding: volume back to max, 30-minute cap */
  private val guard = object : Runnable {
    override fun run() {
      val now = System.currentTimeMillis()
      val store = AlarmStore.get(this@AlarmService)
      var changed = false
      open.keys.forEach { id ->
        if (id !in quiet && now - (store.lastConfirmed(id) ?: now) > CAP_MS) {
          quiet.add(id)
          changed = true
        }
      }
      if (changed) {
        updateNotification()
        publish()
      }
      if (testUntil > 0L || open.keys.any { it !in quiet }) {
        raiseVolume()
        acquireWakeLock() // the lock has a timeout; an SOS the server keeps confirming rings on
        main.postDelayed(this, GUARD_MS)
      } else {
        stopSound()
      }
    }
  }

  private fun stopSound() {
    main.removeCallbacks(guard)
    player?.let { p -> runCatching { p.stop() }; runCatching { p.release() } }
    player = null
    stopVibration()
    restoreVolume()
    releaseWakeLock()
  }

  private fun audioManager(): AudioManager? = getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private fun raiseVolume() {
    val am = audioManager() ?: return
    runCatching {
      if (savedAlarmVolume == null) {
        savedAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest == null) {
          focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(alarmAttrs)
            .build()
            .also { am.requestAudioFocus(it) }
        }
      }
      val max = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
      if (am.getStreamVolume(AudioManager.STREAM_ALARM) < max) am.setStreamVolume(AudioManager.STREAM_ALARM, max, 0)
    }
  }

  private fun restoreVolume() {
    val am = audioManager() ?: return
    savedAlarmVolume?.let { v -> runCatching { am.setStreamVolume(AudioManager.STREAM_ALARM, v, 0) } }
    savedAlarmVolume = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) focusRequest?.let { runCatching { am.abandonAudioFocusRequest(it) } }
    focusRequest = null
  }

  @Suppress("DEPRECATION")
  private fun vibrator(): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

  @Suppress("DEPRECATION")
  private fun startVibration() {
    if (vibrating) return
    val v = vibrator() ?: return
    if (!v.hasVibrator()) return
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        v.vibrate(VibrationEffect.createWaveform(VIBRATION, 0), alarmAttrs)
      } else {
        v.vibrate(VIBRATION, 0, alarmAttrs)
      }
      vibrating = true
    }
  }

  private fun stopVibration() {
    if (!vibrating) return
    runCatching { vibrator()?.cancel() }
    vibrating = false
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toyam:alarm").apply {
      setReferenceCounted(false)
      acquire(CAP_MS + 60_000L)
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) runCatching { it.release() } }
    wakeLock = null
  }

  // ------------------------------------------------------------------ poll

  private fun startPolling() {
    if (polling) return
    polling = true
    worker.postDelayed(pollTick, POLL_MS)
  }

  private val pollTick = object : Runnable {
    override fun run() {
      if (!polling) return
      poll()
      if (polling) worker.postDelayed(this, POLL_MS)
    }
  }

  /** worker thread (or once from onStartCommand on a sticky restart: then moved to the worker) */
  private fun poll() {
    if (Looper.myLooper() != worker.looper) {
      worker.post { poll() }
      return
    }
    val store = AlarmStore.get(this)
    // queued SOS SMS first (their answers link "sms:" rings to server ids)
    runCatching { SmsAlerts.forwardPending(this) }
    val cred = store.credential()
    if (cred == null) {
      // signed out: nothing should ring
      main.post { restoring = false; stopAll(); finishIfIdle() }
      return
    }
    when (val r = AlarmClient.state(cred)) {
      is AlarmClient.Result.Ok -> {
        val state = r.value
        val openIds = state.open.map { it.payload.sosId }.toSet()
        runCatching { SmsAlerts.applyState(this, state.links) }
        main.post {
          restoring = false
          // an "sms:" ring is not known to the server by that id: only a link (above) or an acknowledgement stops it
          val gone = open.keys.filter { it !in openIds && !SosPayload.isSmsId(it) }
          if (gone.isNotEmpty()) stop(gone)
          if (state.acknowledged.isNotEmpty()) store.markAcknowledged(state.acknowledged)
          state.open.forEach { ring(it.payload, confirmed = true) }
          finishIfIdle()
        }
      }
      AlarmClient.Result.Refused -> {
        store.refused = true
        main.post { if (restoring) { restoring = false; finishIfIdle() } }
      }
      // keep ringing; the cap guard counts from the last confirmation
      AlarmClient.Result.Failed -> main.post { if (restoring) { restoring = false; finishIfIdle() } }
    }
  }

  // ------------------------------------------------------------------ state for JS

  /** main thread: copy the state for other threads (JS calls, lock-screen flags), then tell JS */
  private fun publish() {
    val alive = instance === this
    ringingSnapshot = if (alive) open.keys.toList() else emptyList()
    quietSnapshot = if (alive) open.keys.filter { it in quiet } else emptyList()
    testSnapshot = alive && testUntil > 0L
    AlarmLockScreen.update()
    ToyamAlarmModule.instance?.emitRinging()
  }

  companion object {
    const val ACTION_RING = "expo.modules.toyamalarm.RING"
    const val ACTION_TEST = "expo.modules.toyamalarm.TEST"
    const val ACTION_STOP = "expo.modules.toyamalarm.STOP"
    const val ACTION_STOP_ALL = "expo.modules.toyamalarm.STOP_ALL"
    const val EXTRA_IDS = "ids"
    const val EXTRA_SECONDS = "seconds"
    const val EXTRA_CONFIRMED = "confirmed"
    val KEYS = listOf("sos_id", "fe_name", "raised_at", "lat", "lon", "accuracy_m", "sms_received_at", "unknown_sender", "sms_from")

    private const val POLL_MS = 20_000L
    private const val GUARD_MS = 5_000L
    private const val CAP_MS = 30L * 60 * 1000
    private const val SMS_RESTORE_MS = 24L * 60 * 60 * 1000
    private val VIBRATION = longArrayOf(0, 900, 500)

    @Volatile
    var instance: AlarmService? = null

    @Volatile
    private var ringingSnapshot: List<String> = emptyList()
    @Volatile
    private var quietSnapshot: List<String> = emptyList()
    @Volatile
    private var testSnapshot = false

    /** ids open on this phone (ringing or quiet), newest first; safe from any thread */
    fun openIds(): List<String> = ringingSnapshot
    fun quietIds(): List<String> = quietSnapshot
    fun testing(): Boolean = testSnapshot
    fun alerting(): Boolean = ringingSnapshot.isNotEmpty()

    private fun intentFor(ctx: Context, action: String) = Intent(ctx, AlarmService::class.java).setAction(action)

    /** Throws when Android refuses a foreground-service start (caller falls back to a plain notification). */
    fun start(ctx: Context, intent: Intent) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent) else ctx.startService(intent)
    }

    internal fun ringIntent(ctx: Context, p: SosPayload, confirmed: Boolean): Intent = intentFor(ctx, ACTION_RING).apply {
      putExtra("sos_id", p.sosId)
      p.feName?.let { putExtra("fe_name", it) }
      p.raisedAt?.let { putExtra("raised_at", it) }
      p.lat?.let { putExtra("lat", it.toString()) }
      p.lon?.let { putExtra("lon", it.toString()) }
      p.accuracyM?.let { putExtra("accuracy_m", it.toString()) }
      p.smsReceivedAt?.let { putExtra("sms_received_at", it) }
      if (p.unknownSender) putExtra("unknown_sender", "1")
      p.smsFrom?.let { putExtra("sms_from", it) }
      putExtra(EXTRA_CONFIRMED, confirmed)
    }

    fun testIntent(ctx: Context, seconds: Long): Intent = intentFor(ctx, ACTION_TEST).putExtra(EXTRA_SECONDS, seconds)

    /** Stop ids on the main thread of the running service; without a service only remember them as acknowledged. */
    fun stopIds(ctx: Context, ids: Collection<String>) {
      if (ids.isEmpty()) return
      val svc = instance
      if (svc != null) Handler(Looper.getMainLooper()).post { svc.stop(ids) }
      else {
        AlarmStore.get(ctx).markAcknowledged(ids.map { it.lowercase() })
        AlarmNotifications.cancel(ctx)
      }
    }

    /**
     * Decision 11: the SMS ring `ringId` is the server SOS `p.sosId`. Running service: swap on its main thread.
     * Otherwise the SMS ring is not sounding here: remember the SMS id as done and ring the server SOS (it is open).
     */
    internal fun linkSms(ctx: Context, ringId: String, p: SosPayload) {
      val svc = instance
      if (svc != null) {
        Handler(Looper.getMainLooper()).post { svc.swapSms(ringId, p) }
        return
      }
      val store = AlarmStore.get(ctx)
      store.markAcknowledged(listOf(ringId))
      if (store.isAcknowledged(p.sosId)) return
      try {
        start(ctx, ringIntent(ctx, p, confirmed = true))
      } catch (e: Exception) {
        store.savePayload(p)
        store.confirmOpen(p.sosId)
        AlarmNotifications.postWithoutService(ctx, listOf(store.payload(p.sosId) ?: p))
      }
    }

    /** The role changed (JS setCanAcknowledge): show / remove the Acknowledge actions of a running alarm. */
    fun refreshNotification() {
      val svc = instance ?: return
      Handler(Looper.getMainLooper()).post { if (instance === svc) svc.updateNotification() }
    }

    fun stopAll(ctx: Context) {
      val svc = instance ?: run { AlarmNotifications.cancel(ctx); return }
      Handler(Looper.getMainLooper()).post { svc.stopAll(); svc.finishIfIdle() }
    }
  }
}
