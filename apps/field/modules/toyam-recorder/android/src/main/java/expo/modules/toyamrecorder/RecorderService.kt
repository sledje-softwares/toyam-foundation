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
// NOT COMPILED OR RUN HERE (no Android build in this session), like modules/toyam-media. See README "Needs a phone".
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
import java.io.File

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

  // video only
  private var cameraDevice: CameraDevice? = null
  private var captureSession: CameraCaptureSession? = null
  private var videoSize: Size = Size(1280, 720)
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    thread = HandlerThread("toyam-rec").also { it.start() }
    bg = Handler(thread.looper)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> bg.post { finalizeAndStop("user") }
      ACTION_START -> {
        sessionId = intent.getStringExtra(EXTRA_SESSION_ID) ?: ""
        video = intent.getBooleanExtra(EXTRA_VIDEO, false)
        segmentMs = intent.getIntExtra(EXTRA_SEGMENT_MS, 60_000).coerceIn(5_000, 30 * 60_000)
        videoShortEdge = intent.getIntExtra(EXTRA_VIDEO_SHORT_EDGE, 720)
        videoBitrate = intent.getIntExtra(EXTRA_VIDEO_BITRATE, 2_500_000)
        videoFps = intent.getIntExtra(EXTRA_VIDEO_FPS, 30)
        audioBitrate = intent.getIntExtra(EXTRA_AUDIO_BITRATE, 128_000)
        audioSampleRate = intent.getIntExtra(EXTRA_AUDIO_SAMPLE_RATE, 44_100)
        audioChannels = intent.getIntExtra(EXTRA_AUDIO_CHANNELS, 1)
        outputDir = File(pathOf(intent.getStringExtra(EXTRA_OUTPUT_DIR) ?: cacheDir.absolutePath))
        val title = intent.getStringExtra(EXTRA_NOTIF_TITLE) ?: "Recording"
        val body = intent.getStringExtra(EXTRA_NOTIF_BODY) ?: ""
        startAsForeground(title, body)
        recording = true
        acquireWakeLock()
        bg.post { begin() }
      }
    }
    return START_NOT_STICKY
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
    try {
      val manager = getSystemService(Context.CAMERA_SERVICE) as CameraManager
      val id = backCameraId(manager) ?: run { fail("ERR_NO_CAMERA", "No back camera"); return }
      videoSize = chooseVideoSize(manager, id, videoShortEdge)
      manager.openCamera(id, object : CameraDevice.StateCallback() {
        override fun onOpened(device: CameraDevice) {
          cameraDevice = device
          startSegment()
        }
        override fun onDisconnected(device: CameraDevice) {
          device.close(); cameraDevice = null
          if (!stopping) bg.post { finalizeAndStop("camera_lost") }
        }
        override fun onError(device: CameraDevice, error: Int) {
          device.close(); cameraDevice = null
          fail("ERR_CAMERA", "Camera error $error")
          if (!stopping) bg.post { finalizeAndStop("error") }
        }
      }, bg)
    } catch (e: Throwable) {
      fail("ERR_CAMERA_OPEN", e.message ?: e.javaClass.simpleName)
      finalizeAndStop("error")
    }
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
        startVideoSession(rec.surface) { rec.start(); segmentStartMs = System.currentTimeMillis() }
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

  private fun startVideoSession(surface: android.view.Surface, onReady: () -> Unit) {
    val device = cameraDevice ?: run { fail("ERR_NO_DEVICE", "Camera not open"); finalizeAndStop("error"); return }
    val request = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply { addTarget(surface) }
    val cb = object : CameraCaptureSession.StateCallback() {
      override fun onConfigured(session: CameraCaptureSession) {
        captureSession = session
        runCatching {
          session.setRepeatingRequest(request.build(), null, bg)
          onReady()
        }.onFailure { fail("ERR_SESSION_START", it.message ?: "session start"); finalizeAndStop("error") }
      }
      override fun onConfigureFailed(session: CameraCaptureSession) {
        fail("ERR_SESSION", "Capture session failed"); finalizeAndStop("error")
      }
    }
    @Suppress("DEPRECATION")
    device.createCaptureSession(listOf(surface), cb, bg)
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
      ToyamRecorderModule.instance?.emitSegment(
        mapOf(
          "sessionId" to sessionId,
          "index" to index,
          "uri" to Uri.fromFile(file).toString(),
          "mediaType" to if (video) "video" else "audio",
          "startedAtMs" to segmentStartMs.toDouble(),
          "durationMs" to duration.toDouble().coerceAtLeast(0.0),
          "width" to if (video) videoSize.height else null, // upright width (sensor is landscape, 90 hint)
          "height" to if (video) videoSize.width else null,
        ),
      )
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
    recording = false
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
    wakeLock = null
    ToyamRecorderModule.instance?.emitStopped(sessionId, reason)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    stopSelf()
  }

  private fun fail(code: String, message: String) {
    ToyamRecorderModule.instance?.emitError(code, message)
  }

  override fun onDestroy() {
    if (!stopping) bg.post { finalizeAndStop("destroyed") }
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

    const val ACTION_START = "in.toyaminvestigation.field.REC_START"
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
