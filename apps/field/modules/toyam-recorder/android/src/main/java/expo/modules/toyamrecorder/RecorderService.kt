// Foreground service that records audio (MediaRecorder) or video + audio (MediaRecorder fed by a Camera2 session) in
// fixed-length clips, while the app is backgrounded or the screen is locked. Each finished clip is reported to JS
// (ToyamRecorderModule) so the outbox can upload it while recording continues. An ongoing notification and the OS
// microphone / camera indicators are shown the whole time — recording is never hidden; this service does not try to
// bypass those guards.
//
// Clip rotation: MediaRecorder.setMaxDuration(segmentMs) fires MEDIA_RECORDER_INFO_MAX_DURATION_REACHED; we finalise
// that clip, emit it, and start the next. There is a sub-second gap between clips (for video the capture session is
// rebuilt) — acceptable for evidence clips. Everything runs on a single background thread ("toyam-rec").
//
// Preview: while the camera screen shows RecorderPreviewView, its texture is a second target of the capture session; it
// is dropped when the app goes to the background and the recording goes on without it.
//
// Not run on a phone yet. See README "Not verified yet".
package expo.modules.toyamrecorder

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.media.MediaMetadataRetriever
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.Size
import android.view.Surface
import java.io.File
import java.lang.ref.WeakReference
import java.util.UUID

class RecorderService : Service() {
  private lateinit var thread: HandlerThread
  private lateinit var bg: Handler

  private var sessionId: String = ""
  private var video = false
  private var segmentMs = 60_000
  private var videoShortEdge = 720
  private var videoBitrate = 2_500_000
  private var videoFps = 30
  private var audioBitrate = 128_000
  private var audioSampleRate = 44_100
  private var audioChannels = 1
  private lateinit var outputDir: File

  private var index = 0
  private var segmentStartMs = 0L
  private var currentFile: File? = null
  private var recorder: MediaRecorder? = null
  private var stopping = false
  /** D91: started from the "On duty" notification for this case; null = started by the app, which knows its case. */
  private var target: RecorderShortcut.Target? = null
  private var part = 0
  @Volatile private var lastStartId = 0

  // video only
  private var cameraDevice: CameraDevice? = null
  private var captureSession: CameraCaptureSession? = null
  private var videoSize: Size = Size(1280, 720)
  private var openTries = 0
  /** The preview the running capture session draws to (made here, released here); null = recording without a picture. */
  private var previewSurface: Surface? = null
  private var previewTexture: SurfaceTexture? = null
  private var sessionStarting = false
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    thread = HandlerThread("toyam-rec").also { it.start() }
    bg = Handler(thread.looper)
    current = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastStartId = startId
    val action = intent?.action
    if (action == ACTION_STOP) {
      bg.post { if (recording) finalizeAndStop("user") else stopSelf(startId) }
      return START_NOT_STICKY
    }
    if (recording) return START_NOT_STICKY // one recording at a time: a second start changes nothing
    when (action) {
      ACTION_START -> {
        read(intent)
        target = null
        launch(intent.getStringExtra(EXTRA_NOTIF_TITLE) ?: "Recording", intent.getStringExtra(EXTRA_NOTIF_BODY) ?: "")
      }
      ACTION_SHORTCUT_VIDEO, ACTION_SHORTCUT_AUDIO -> {
        // the defaults of read() are the app's own settings (src/recorder/session.ts encoderSettings)
        read(
          Intent().putExtra(EXTRA_SESSION_ID, UUID.randomUUID().toString())
            .putExtra(EXTRA_VIDEO, action == ACTION_SHORTCUT_VIDEO)
            .putExtra(EXTRA_OUTPUT_DIR, RecorderShortcut.dir(this).absolutePath),
        )
        val t = RecorderShortcut.target(this)
        target = t
        launch(if (video) "Recording video" else "Recording audio", if (t == null || t.label.isBlank()) "Tap Stop to finish." else "For ${t.label}. Tap Stop to finish.")
      }
    }
    return START_NOT_STICKY
  }

  private fun read(i: Intent) {
    sessionId = i.getStringExtra(EXTRA_SESSION_ID) ?: ""
    video = i.getBooleanExtra(EXTRA_VIDEO, false)
    segmentMs = i.getIntExtra(EXTRA_SEGMENT_MS, 60_000).coerceIn(5_000, 30 * 60_000)
    videoShortEdge = i.getIntExtra(EXTRA_VIDEO_SHORT_EDGE, 720)
    videoBitrate = i.getIntExtra(EXTRA_VIDEO_BITRATE, 2_500_000)
    videoFps = i.getIntExtra(EXTRA_VIDEO_FPS, 30)
    audioBitrate = i.getIntExtra(EXTRA_AUDIO_BITRATE, 128_000)
    audioSampleRate = i.getIntExtra(EXTRA_AUDIO_SAMPLE_RATE, 44_100)
    audioChannels = i.getIntExtra(EXTRA_AUDIO_CHANNELS, 1)
    outputDir = File(pathOf(i.getStringExtra(EXTRA_OUTPUT_DIR) ?: cacheDir.absolutePath))
  }

  private fun launch(title: String, body: String) {
    val shortcut = target != null
    try {
      startAsForeground(title, body)
    } catch (e: Throwable) { // Android refused the microphone / camera (permission taken away since)
      fail("ERR_FOREGROUND", e.message ?: e.javaClass.simpleName)
      ToyamRecorderModule.instance?.emitStopped(sessionId, "error")
      if (shortcut) RecorderShortcut.stoppedByItself(this, anyPart = false)
      stopSelf()
      return
    }
    // the service object may be used again before Android has destroyed it
    stopping = false
    index = 0
    part = 0
    openTries = 0
    startedAtMs = System.currentTimeMillis()
    recordingVideo = video
    recordingSession = sessionId
    recordingShortcut = shortcut
    recording = true
    acquireWakeLock()
    if (shortcut) ToyamRecorderModule.instance?.emitStarted()
    RecorderShortcut.changed()
    bg.post { begin() }
  }

  // ------------------------------------------------------------------ notification

  private fun startAsForeground(title: String, body: String) {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "Recording", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shows while Toyam Field is recording"
        setShowBadge(false)
      }
      nm.createNotificationChannel(channel)
    }
    val stopIntent = PendingIntent.getService(
      this, 1, Intent(this, RecorderService::class.java).apply { action = ACTION_STOP },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    @Suppress("DEPRECATION")
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL_ID) else Notification.Builder(this)
    val notif = builder
      .setContentTitle(title)
      .setContentText(body)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .setUsesChronometer(true)
      .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopIntent)
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val type = (if (video) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0) or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      startForeground(NOTIF_ID, notif, type)
    } else {
      startForeground(NOTIF_ID, notif)
    }
  }

  private fun acquireWakeLock() {
    runCatching {
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toyam:recorder").apply { setReferenceCounted(false); acquire() }
    }
  }

  // ------------------------------------------------------------------ recording

  private fun begin() {
    outputDir.mkdirs()
    if (video) openCamera() else startSegment()
  }

  @SuppressLint("MissingPermission")
  private fun openCamera() {
    if (stopping) return
    openTries += 1
    try {
      val manager = getSystemService(Context.CAMERA_SERVICE) as CameraManager
      val id = backCameraId(manager) ?: run { fail("ERR_NO_CAMERA", "No back camera"); finalizeAndStop("error"); return }
      videoSize = chooseVideoSize(manager, id, videoShortEdge)
      tellPreviewSize()
      manager.openCamera(id, object : CameraDevice.StateCallback() {
        override fun onOpened(device: CameraDevice) {
          if (stopping) { device.close(); return }
          cameraDevice = device
          startSegment()
        }
        override fun onDisconnected(device: CameraDevice) {
          device.close(); cameraDevice = null
          if (stopping || retryOpen()) return
          finalizeAndStop("camera_lost")
        }
        override fun onError(device: CameraDevice, error: Int) {
          device.close(); cameraDevice = null
          if (stopping || retryOpen()) return
          fail("ERR_CAMERA", "Camera error $error")
          finalizeAndStop("error")
        }
      }, bg)
    } catch (e: Throwable) {
      if (retryOpen()) return
      fail("ERR_CAMERA_OPEN", e.message ?: e.javaClass.simpleName)
      finalizeAndStop("error")
    }
  }

  /** The photo camera of the same screen may still be letting go of the lens: try again before anything is recorded. */
  private fun retryOpen(): Boolean {
    if (index > 0 || openTries >= MAX_OPEN_TRIES) return false
    bg.postDelayed({ openCamera() }, 400)
    return true
  }

  private fun startSegment() {
    if (stopping) return
    index += 1
    val ext = if (video) "mp4" else "m4a"
    val file = File(outputDir, "seg-$sessionId-$index.$ext")
    runCatching { if (file.exists()) file.delete() }
    try {
      val rec = newRecorder(file)
      recorder = rec
      currentFile = file
      if (video) {
        startVideoSession(rec) { rec.start(); segmentStartMs = System.currentTimeMillis() }
      } else {
        rec.start()
        segmentStartMs = System.currentTimeMillis()
      }
    } catch (e: Throwable) {
      fail("ERR_SEGMENT", e.message ?: e.javaClass.simpleName)
      finalizeAndStop("error")
    }
  }

  @Suppress("DEPRECATION")
  private fun newRecorder(file: File): MediaRecorder {
    val rec = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(this) else MediaRecorder()
    if (video) rec.setVideoSource(MediaRecorder.VideoSource.SURFACE)
    rec.setAudioSource(MediaRecorder.AudioSource.MIC)
    rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
    rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
    rec.setAudioEncodingBitRate(audioBitrate)
    rec.setAudioSamplingRate(audioSampleRate)
    rec.setAudioChannels(audioChannels)
    if (video) {
      rec.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
      rec.setVideoEncodingBitRate(videoBitrate)
      rec.setVideoFrameRate(videoFps)
      rec.setVideoSize(videoSize.width, videoSize.height)
      // Back-camera sensors are landscape; 90 makes a hand-held portrait recording play upright (checked on a phone).
      rec.setOrientationHint(90)
    }
    rec.setOutputFile(file.absolutePath)
    rec.setMaxDuration(segmentMs)
    rec.setOnInfoListener { _, what, _ ->
      if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) bg.post { rotate() }
    }
    rec.setOnErrorListener { _, _, _ -> bg.post { if (!stopping) finalizeAndStop("error") } }
    rec.prepare()
    return rec
  }

  /** `onReady` null = the clip is already running and only its preview changes. */
  private fun startVideoSession(rec: MediaRecorder, onReady: (() -> Unit)?) {
    val device = cameraDevice ?: run { fail("ERR_NO_DEVICE", "Camera not open"); finalizeAndStop("error"); return }
    val texture = wantedTexture
    val preview = previewFor(texture)
    sessionStarting = true
    val cb = object : CameraCaptureSession.StateCallback() {
      override fun onConfigured(session: CameraCaptureSession) {
        sessionStarting = false
        if (stopping || recorder !== rec) { runCatching { session.close() }; return }
        captureSession = session
        runCatching {
          repeat(session, rec.surface)
          onReady?.invoke()
        }.onFailure { fail("ERR_SESSION_START", it.message ?: "session start"); finalizeAndStop("error"); return }
        if (wantedTexture !== texture) applyPreview() // the screen came or went while the session was being set up
      }
      override fun onConfigureFailed(session: CameraCaptureSession) {
        sessionStarting = false
        if (stopping || recorder !== rec) return
        if (preview != null) { // never lose a recording to its preview: go on without the picture
          if (wantedTexture === texture) wantedTexture = null
          runCatching { startVideoSession(rec, onReady) }.onFailure { finalizeAndStop("error") }
          return
        }
        fail("ERR_SESSION", "Capture session failed"); finalizeAndStop("error")
      }
    }
    @Suppress("DEPRECATION")
    device.createCaptureSession(listOfNotNull(rec.surface, preview), cb, bg)
  }

  /** (Re)send the repeating request: recorder + preview, with the torch as it is now. */
  private fun repeat(session: CameraCaptureSession, recorderSurface: Surface) {
    val request = session.device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
      addTarget(recorderSurface)
      previewSurface?.let { addTarget(it) }
      set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
      set(CaptureRequest.FLASH_MODE, if (torch) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF)
    }
    session.setRepeatingRequest(request.build(), null, bg)
  }

  // ------------------------------------------------------------------ preview (all on the recorder thread)

  private fun previewFor(texture: SurfaceTexture?): Surface? {
    if (texture === previewTexture && previewSurface != null) return previewSurface
    dropPreview()
    if (texture == null) return null
    return runCatching {
      texture.setDefaultBufferSize(videoSize.width, videoSize.height)
      Surface(texture).also { previewSurface = it; previewTexture = texture }
    }.getOrNull()
  }

  private fun dropPreview() {
    runCatching { previewSurface?.release() }
    previewSurface = null
    previewTexture = null
  }

  /** The preview came or went: rebuild the session around the running clip (a few frames are missed, the clip goes on). */
  private fun applyPreview() {
    if (!video || stopping || sessionStarting || wantedTexture === previewTexture) return
    val rec = recorder ?: return
    val session = captureSession ?: return
    captureSession = null
    runCatching { session.stopRepeating() }
    runCatching { session.close() }
    try {
      startVideoSession(rec, null)
    } catch (e: Throwable) {
      fail("ERR_PREVIEW", e.message ?: e.javaClass.simpleName)
      finalizeAndStop("error")
    }
  }

  private fun applyTorch() {
    val session = captureSession ?: return
    val rec = recorder ?: return
    if (!stopping) runCatching { repeat(session, rec.surface) }
  }

  private fun tellPreviewSize() {
    val view = previewView?.get() ?: return
    val size = videoSize
    view.post { view.setContentSize(size.height, size.width) } // upright (the sensor is landscape)
  }

  /** Finish the current clip and start the next one (max-duration reached). */
  private fun rotate() {
    if (stopping) return
    finishSegment(emit = true)
    if (!stopping) startSegment()
  }

  /** Stop + release the current recorder; emit the clip when it is a real file. For video also close the session. */
  private fun finishSegment(emit: Boolean) {
    val rec = recorder
    val file = currentFile
    recorder = null
    currentFile = null
    runCatching { captureSession?.stopRepeating() }
    runCatching { captureSession?.close() }
    captureSession = null
    var ok = false
    if (rec != null) {
      ok = runCatching { rec.stop() }.isSuccess // throws when the clip was too short to be valid
      runCatching { rec.reset() }
      runCatching { rec.release() }
    }
    // D86: the part's length is the media duration of the finished file (the server and the crop screen lay parts end
    // to end by it), never the wall clock. A file without a readable duration (no moov: write failed, cut short) is
    // not a usable part: deleted and not emitted, so the recording's parts stay 1..n.
    val duration = if (ok && file != null && file.exists() && file.length() > 0) mediaDurationMs(file) else null
    if (emit && ok && file != null && duration != null && duration > 0) {
      part += 1
      val segment = mapOf(
        "sessionId" to sessionId,
        "index" to index,
        "uri" to Uri.fromFile(file).toString(),
        "mediaType" to if (video) "video" else "audio",
        "startedAtMs" to segmentStartMs.toDouble(),
        "durationMs" to duration.toDouble().coerceAtLeast(0.0),
        "width" to if (video) videoSize.height else null, // upright width (sensor is landscape, 90 hint)
        "height" to if (video) videoSize.width else null,
      )
      val t = target
      if (t == null) {
        ToyamRecorderModule.instance?.emitSegment(segment)
      } else if (!RecorderShortcut.savePart(this, t, part, segment)) {
        fail("ERR_SAVE_PART", "Part $part could not be written down")
        part -= 1
      }
      RecorderShortcut.setWaiting(this, true)
      RecorderShortcut.upload(this)
    } else if (file != null && (!ok || file.length() == 0L || duration == null || duration <= 0)) {
      runCatching { file.delete() } // unusable clip (too short / write failed / no readable duration)
    }
  }

  /** Duration (ms) read from the finished MP4 / M4A (METADATA_KEY_DURATION); null when it cannot be read. */
  private fun mediaDurationMs(file: File): Long? {
    val r = MediaMetadataRetriever()
    return try {
      r.setDataSource(file.absolutePath)
      r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.takeIf { it > 0 }
    } catch (e: Throwable) {
      null
    } finally {
      runCatching { r.release() }
    }
  }

  private fun finalizeAndStop(reason: String) {
    if (stopping) return
    stopping = true
    finishSegment(emit = true)
    runCatching { cameraDevice?.close() }
    cameraDevice = null
    dropPreview()
    torch = false
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
    wakeLock = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    // a start that arrives after `recording` is off has a newer id, keeps the service and reuses these fields
    val lastId = lastStartId
    val session = sessionId
    val tellOperator = target != null && reason != "user"
    val anyPart = part > 0
    recording = false
    ToyamRecorderModule.instance?.emitStopped(session, reason)
    if (tellOperator) RecorderShortcut.stoppedByItself(this, anyPart)
    RecorderShortcut.changed()
    stopSelf(lastId)
  }

  private fun fail(code: String, message: String) {
    ToyamRecorderModule.instance?.emitError(code, message)
  }

  override fun onDestroy() {
    if (current === this) current = null
    if (recording && !stopping) bg.post { finalizeAndStop("destroyed") }
    thread.quitSafely()
    super.onDestroy()
  }

  // ------------------------------------------------------------------ camera helpers

  private fun backCameraId(manager: CameraManager): String? {
    for (id in manager.cameraIdList) {
      val facing = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)
      if (facing == CameraMetadata.LENS_FACING_BACK) return id
    }
    return manager.cameraIdList.firstOrNull()
  }

  /** The supported MediaRecorder size whose short edge is nearest the target (720), to keep clips small and uprightable. */
  private fun chooseVideoSize(manager: CameraManager, id: String, targetShort: Int): Size {
    val sizes = manager.getCameraCharacteristics(id)
      .get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
      ?.getOutputSizes(MediaRecorder::class.java)
      ?.toList()
      ?: emptyList()
    if (sizes.isEmpty()) return Size(1280, 720)
    return sizes.minByOrNull { kotlin.math.abs(minOf(it.width, it.height) - targetShort) } ?: Size(1280, 720)
  }

  private fun pathOf(uri: String): String =
    if (uri.startsWith("file://")) Uri.parse(uri).path ?: uri.removePrefix("file://") else uri

  companion object {
    /** Read by the module's isRecording(); set true while the service holds the recorder. */
    @Volatile
    var recording: Boolean = false

    /** What is being recorded, while `recording` (module status(), duty notification). */
    @Volatile var recordingVideo = false
    @Volatile var recordingSession = ""
    @Volatile var recordingShortcut = false
    @Volatile var startedAtMs = 0L

    private const val MAX_OPEN_TRIES = 5

    @Volatile
    private var current: RecorderService? = null

    /** Light on while recording video; the camera screen sets it before start and while recording. */
    @Volatile
    private var torch = false

    /** The texture of the preview on screen, if any, and its view. */
    @Volatile
    private var wantedTexture: SurfaceTexture? = null

    @Volatile
    private var previewView: WeakReference<RecorderPreviewView>? = null

    fun switchTorch(on: Boolean) {
      torch = on
      current?.let { s -> s.bg.post { s.applyTorch() } }
    }

    fun attachPreview(view: RecorderPreviewView, texture: SurfaceTexture) {
      previewView = WeakReference(view)
      wantedTexture = texture
      current?.let { s -> s.bg.post { s.tellPreviewSize(); s.applyPreview() } }
    }

    /** `release`: the view is gone, so the texture is freed here, after the camera has let go of it. */
    fun detachPreview(texture: SurfaceTexture, release: Boolean) {
      if (wantedTexture === texture) wantedTexture = null
      val s = current
      val posted = s != null && s.bg.post {
        s.applyPreview()
        if (release) runCatching { texture.release() }
      }
      if (!posted && release) runCatching { texture.release() }
    }

    const val ACTION_START = "in.toyaminvestigation.field.REC_START"
    const val ACTION_SHORTCUT_VIDEO = "in.toyaminvestigation.field.REC_SHORTCUT_VIDEO"
    const val ACTION_SHORTCUT_AUDIO = "in.toyaminvestigation.field.REC_SHORTCUT_AUDIO"
    const val ACTION_STOP = "in.toyaminvestigation.field.REC_STOP"
    const val EXTRA_SESSION_ID = "sessionId"
    const val EXTRA_VIDEO = "video"
    const val EXTRA_AUDIO = "audio"
    const val EXTRA_SEGMENT_MS = "segmentMs"
    const val EXTRA_VIDEO_SHORT_EDGE = "videoShortEdge"
    const val EXTRA_VIDEO_BITRATE = "videoBitrate"
    const val EXTRA_VIDEO_FPS = "videoFrameRate"
    const val EXTRA_AUDIO_BITRATE = "audioBitrate"
    const val EXTRA_AUDIO_SAMPLE_RATE = "audioSampleRate"
    const val EXTRA_AUDIO_CHANNELS = "audioChannels"
    const val EXTRA_OUTPUT_DIR = "outputDir"
    const val EXTRA_NOTIF_TITLE = "notifTitle"
    const val EXTRA_NOTIF_BODY = "notifBody"
    const val CHANNEL_ID = "toyam-recording"
    const val NOTIF_ID = 4201
  }
}
