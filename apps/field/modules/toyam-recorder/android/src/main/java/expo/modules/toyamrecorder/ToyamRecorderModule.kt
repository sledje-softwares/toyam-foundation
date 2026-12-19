// Background audio / video recording for the field app (docs/11 "Recording"). JS: src/recorder/native.ts; the
// decisions (clip length, encoding targets, which clips to keep, how clips become outbox messages) are made in JS
// (src/recorder/session.ts + controller.ts, tested). This module only starts / stops a foreground service and relays
// its events.
//
// start(options) -> { sessionId }
//   Starts RecorderService in the foreground (an ongoing notification is required by Android and is never hidden).
//   options: { video, audio, segmentMs, videoShortEdge, videoBitrate, videoFrameRate, audioBitrate, audioSampleRate,
//   audioChannels, outputDir (file:// of a cache folder), notifTitle, notifBody }. RECORD_AUDIO (and, for video,
//   CAMERA) must already be granted — the JS screen asks first.
// stop() -> null   Finalises the current clip and stops the service.
// isRecording() -> Boolean
// setTorch(on)     Light for a video recording; may be called before start, off again when the recording ends.
// View (default)   RecorderPreviewView: live picture of the running video recording (black when there is none).
// status() -> { recording, video, sessionId, startedAtMs, shortcut, caseId?, taskId?, label? } (the last three = the notification's case)
// D91 (RecorderShortcut.kt): setShortcut(caseId?, taskId?, label?, openUrl?), shortcutParts() -> JSON notes,
//   ackShortcutPart(name), clearShortcut(), uploadsDone(). Event onStarted (status()) for a start from the notification.
// Events: onSegment { sessionId, index, uri, mediaType, startedAtMs, durationMs, width, height } for each finished
//   clip; onStopped { sessionId, reason } ('user' = the operator stopped, anything else = the service gave up);
//   onError { code, message }.
//
// D86 playback (crop screen, recording bubbles, video file sheet; JS: src/recording/playerNative.ts, sequencing in
// src/recording/player.ts). One android.media.MediaPlayer for the app. No extra dependency.
//   playerLoad(uri) -> { durationMs }   file:// or https (an evidence-view link); replaces what was loaded
//   playerPlay() / playerPause()        playerSeek(ms) -> null (exact frame on Android 8+)
//   playerPosition() -> ms              playerRelease()
//   playerPicture() -> true             this build has the PlayerVideoView below (older builds: sound only)
//   View PlayerVideoView { active }     the picture of a playing video (PlayerVideoView.kt)
//   Event onPlayerEnded {} when the loaded file played to its end.
package expo.modules.toyamrecorder

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

class ToyamRecorderModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  private fun context(): Context? = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("ToyamRecorder")

    Events("onSegment", "onStarted", "onStopped", "onError", "onPlayerEnded")

    OnCreate {
      instance = this@ToyamRecorderModule
      PlayerVideoView.onSurface = { s -> runCatching { player?.setSurface(s) } }
    }
    OnDestroy {
      if (instance === this@ToyamRecorderModule) instance = null
      main.post { releasePlayer() }
    }

    // ---- D86 playback (all MediaPlayer calls on the main thread) ----

    AsyncFunction("playerLoad") { uri: String, promise: Promise ->
      val ctx = context()
      if (ctx == null) {
        promise.reject("ERR_PLAY_CONTEXT", "No Android context", null)
        return@AsyncFunction
      }
      main.post {
        releasePlayer()
        val mp = MediaPlayer()
        player = mp
        PlayerVideoView.videoSize(0, 0)
        var settled = false
        try {
          mp.setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()
          )
          mp.setDataSource(ctx, Uri.parse(uri))
          PlayerVideoView.surface()?.let { mp.setSurface(it) }
          mp.setOnVideoSizeChangedListener { _, w, h -> PlayerVideoView.videoSize(w, h) }
          mp.setOnPreparedListener {
            if (!settled) {
              settled = true
              promise.resolve(mapOf("durationMs" to it.duration))
            }
          }
          mp.setOnCompletionListener { runCatching { sendEvent("onPlayerEnded", mapOf<String, Any>()) } }
          mp.setOnErrorListener { _, what, extra ->
            if (!settled) {
              settled = true
              promise.reject("ERR_PLAY_LOAD", "MediaPlayer error $what/$extra", null)
            }
            true
          }
          mp.prepareAsync()
        } catch (e: Throwable) {
          if (!settled) {
            settled = true
            promise.reject("ERR_PLAY_LOAD", e.message ?: e.javaClass.simpleName, e)
          }
          releasePlayer()
        }
      }
    }

    Function("playerPlay") { main.post { runCatching { player?.start() } } }
    Function("playerPause") { main.post { runCatching { if (player?.isPlaying == true) player?.pause() } } }
    AsyncFunction("playerSeek") { ms: Int, promise: Promise ->
      main.post {
        runCatching {
          val at = ms.coerceAtLeast(0)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) player?.seekTo(at.toLong(), MediaPlayer.SEEK_CLOSEST) else player?.seekTo(at)
        }
        promise.resolve(null)
      }
    }
    Function("playerPosition") { runCatching { player?.currentPosition ?: 0 }.getOrDefault(0) }
    Function("playerRelease") { main.post { releasePlayer() } }
    Function("playerPicture") { true }

    Function("isRecording") { RecorderService.recording }

    Function("setTorch") { on: Boolean -> RecorderService.switchTorch(on) }

    View(RecorderPreviewView::class) {} // first view = the module's default (src/recorder/RecorderPreview.tsx)

    View(PlayerVideoView::class) {
      Prop("active") { view: PlayerVideoView, active: Boolean -> view.setActive(active) }
    }

    // ---- D91 recording from the "On duty" notification (RecorderShortcut) ----

    Function("status") {
      val t = context()?.let { RecorderShortcut.target(it) }
      status() + mapOf("caseId" to t?.caseId, "taskId" to t?.taskId, "label" to t?.label)
    }
    AsyncFunction("setShortcut") { caseId: String?, taskId: String?, label: String?, openUrl: String? ->
      context()?.let { ctx ->
        val t = if (caseId != null && taskId != null) RecorderShortcut.Target(caseId, taskId, label ?: "") else null
        RecorderShortcut.setTarget(ctx, t, openUrl)
      }
    }
    AsyncFunction("shortcutParts") { context()?.let { RecorderShortcut.parts(it) } ?: emptyList<String>() }
    AsyncFunction("ackShortcutPart") { name: String -> context()?.let { RecorderShortcut.ackPart(it, name) } }
    AsyncFunction("clearShortcut") { context()?.let { RecorderShortcut.clear(it) } }
    Function("uploadsDone") { context()?.let { RecorderShortcut.setWaiting(it, false) } }

    AsyncFunction("start") { options: Map<String, Any?>, promise: Promise ->
      val ctx = context()
      if (ctx == null) {
        promise.reject("ERR_REC_CONTEXT", "No Android context", null)
        return@AsyncFunction
      }
      try {
        val sessionId = UUID.randomUUID().toString()
        val intent = Intent(ctx, RecorderService::class.java).apply {
          action = RecorderService.ACTION_START
          putExtra(RecorderService.EXTRA_SESSION_ID, sessionId)
          putExtra(RecorderService.EXTRA_VIDEO, options["video"] as? Boolean ?: false)
          putExtra(RecorderService.EXTRA_AUDIO, options["audio"] as? Boolean ?: true)
          putExtra(RecorderService.EXTRA_SEGMENT_MS, (options["segmentMs"] as? Number)?.toInt() ?: 60_000)
          putExtra(RecorderService.EXTRA_VIDEO_SHORT_EDGE, (options["videoShortEdge"] as? Number)?.toInt() ?: 720)
          putExtra(RecorderService.EXTRA_VIDEO_BITRATE, (options["videoBitrate"] as? Number)?.toInt() ?: 2_500_000)
          putExtra(RecorderService.EXTRA_VIDEO_FPS, (options["videoFrameRate"] as? Number)?.toInt() ?: 30)
          putExtra(RecorderService.EXTRA_AUDIO_BITRATE, (options["audioBitrate"] as? Number)?.toInt() ?: 128_000)
          putExtra(RecorderService.EXTRA_AUDIO_SAMPLE_RATE, (options["audioSampleRate"] as? Number)?.toInt() ?: 44_100)
          putExtra(RecorderService.EXTRA_AUDIO_CHANNELS, (options["audioChannels"] as? Number)?.toInt() ?: 1)
          putExtra(RecorderService.EXTRA_OUTPUT_DIR, options["outputDir"] as? String ?: "")
          putExtra(RecorderService.EXTRA_NOTIF_TITLE, options["notifTitle"] as? String ?: "Recording")
          putExtra(RecorderService.EXTRA_NOTIF_BODY, options["notifBody"] as? String ?: "")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent) else ctx.startService(intent)
        promise.resolve(mapOf("sessionId" to sessionId))
      } catch (e: Throwable) {
        promise.reject("ERR_REC_START", e.message ?: e.javaClass.simpleName, e)
      }
    }

    AsyncFunction("stop") { promise: Promise ->
      val ctx = context()
      try {
        if (ctx != null && RecorderService.recording) {
          ctx.startService(Intent(ctx, RecorderService::class.java).apply { action = RecorderService.ACTION_STOP })
        }
        promise.resolve(null)
      } catch (e: Throwable) {
        promise.reject("ERR_REC_STOP", e.message ?: e.javaClass.simpleName, e)
      }
    }
  }

  @Volatile
  private var player: MediaPlayer? = null

  private fun releasePlayer() {
    val mp = player ?: return
    player = null
    runCatching { mp.setOnCompletionListener(null) }
    runCatching { mp.setOnVideoSizeChangedListener(null) }
    runCatching { mp.setSurface(null) }
    runCatching { mp.release() }
  }

  private fun status(): Map<String, Any> = mapOf(
    "recording" to RecorderService.recording,
    "video" to RecorderService.recordingVideo,
    "sessionId" to RecorderService.recordingSession,
    "startedAtMs" to RecorderService.startedAtMs.toDouble(),
    "shortcut" to RecorderService.recordingShortcut,
  )

  // ---- called by RecorderService (any thread) to deliver events to JS on the main thread ----

  fun emitSegment(map: Map<String, Any?>) = main.post { runCatching { sendEvent("onSegment", map) } }
  fun emitStarted() = main.post { runCatching { sendEvent("onStarted", status()) } }
  fun emitStopped(sessionId: String, reason: String) =
    main.post { runCatching { sendEvent("onStopped", mapOf("sessionId" to sessionId, "reason" to reason)) } }
  fun emitError(code: String, message: String) =
    main.post { runCatching { sendEvent("onError", mapOf("code" to code, "message" to message)) } }

  companion object {
    /** The live module, so the service can push events to JS. Null when JS is not loaded. */
    @Volatile
    var instance: ToyamRecorderModule? = null
  }
}
