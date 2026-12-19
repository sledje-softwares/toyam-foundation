// Video compression, metadata and poster frames for the field app (D74; docs/11 "Videos"). JS: src/media/native.ts,
// the decisions (keep or compress, sizes, bitrate, frame time) are made in JS (src/capture/video.ts, tested).
//
// probe(uri) -> { durationMs, width, height, rotation, bitrate, containerMime, videoMime, audioMime, frameRate, date }
//   MediaMetadataRetriever (duration, stream size before rotation, rotation, average bitrate, container type,
//   METADATA_KEY_DATE raw) + MediaExtractor (codec types, frame rate). Any value may be null.
// transcode(id, inputUri, outputUri, { width, height, videoBitrate, maxFrameRate }) -> null
//   androidx.media3 Transformer: H.264 video + AAC audio in MP4. width / height are the upright (display) size
//   to scale to (0 = keep the size); maxFrameRate > 0 drops frames down to that rate. Transformer reads the
//   input's rotation and writes upright output (portrait may be encoded landscape plus a rotation flag, which
//   every player and MediaMetadataRetriever apply). One export at a time per id; progress(id) is 0..1, -1 when
//   unknown; cancel(id) rejects the pending call with ERR_CANCELLED.
// frame(uri, outputUri, { atMs, maxEdge, quality, exact }) -> { uri, width, height }
//   One JPEG frame (nearest sync frame; with exact: true the frame at atMs, used by the player picture and the crop
//   screen), upright, long edge <= maxEdge, pixels only (no metadata). uri may be file:// or https.
package expo.modules.toyammedia

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@OptIn(UnstableApi::class)
class ToyamMediaModule : Module() {
  /** Transformer is built, started, polled and cancelled on the main looper (its calling thread). */
  private val main = Handler(Looper.getMainLooper())
  private val running = HashMap<String, Transformer>()
  private val pending = HashMap<String, Promise>()
  private val progress = ConcurrentHashMap<String, Double>()
  /** probe / frame: decoding off the UI thread and off the shared module queue, one at a time. */
  private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
    Thread(r, "toyam-media").apply { priority = Thread.MIN_PRIORITY }
  }

  private fun context(): Context? = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("ToyamMedia")

    AsyncFunction("probe") { uri: String, promise: Promise ->
      val ctx = context()
      if (ctx == null) {
        promise.reject("ERR_MEDIA_CONTEXT", "No Android context", null)
      } else {
        executor.execute {
          try {
            promise.resolve(probe(ctx, uri))
          } catch (e: Throwable) {
            promise.reject("ERR_MEDIA_PROBE", e.message ?: e.javaClass.simpleName, e)
          }
        }
      }
    }

    AsyncFunction("transcode") { id: String, input: String, output: String, options: Map<String, Any>, promise: Promise ->
      val ctx = context()
      if (ctx == null) {
        promise.reject("ERR_MEDIA_CONTEXT", "No Android context", null)
      } else {
        main.post { start(ctx, id, input, output, options, promise) }
      }
    }

    Function("progress") { id: String -> progress[id] ?: -1.0 }

    Function("cancel") { id: String ->
      main.post {
        running.remove(id)?.cancel()
        progress.remove(id)
        pending.remove(id)?.reject("ERR_CANCELLED", "Cancelled", null)
      }
    }

    AsyncFunction("frame") { uri: String, output: String, options: Map<String, Any>, promise: Promise ->
      val ctx = context()
      if (ctx == null) {
        promise.reject("ERR_MEDIA_CONTEXT", "No Android context", null)
      } else {
        val atMs = (options["atMs"] as? Number)?.toLong() ?: 0L
        val maxEdge = (options["maxEdge"] as? Number)?.toInt() ?: 512
        val quality = (options["quality"] as? Number)?.toInt() ?: 80
        val exact = options["exact"] as? Boolean ?: false
        executor.execute {
          try {
            promise.resolve(frame(ctx, uri, atMs, maxEdge, output, quality, exact))
          } catch (e: Throwable) {
            promise.reject("ERR_MEDIA_FRAME", e.message ?: e.javaClass.simpleName, e)
          }
        }
      }
    }

    OnDestroy {
      main.post {
        for (t in running.values) t.cancel()
        running.clear()
        for (p in pending.values) p.reject("ERR_CANCELLED", "Module destroyed", null)
        pending.clear()
        progress.clear()
      }
      executor.shutdown()
    }
  }

  // ------------------------------------------------------------------ probe

  private fun probe(ctx: Context, uri: String): Map<String, Any?> {
    val out = HashMap<String, Any?>()
    val r = MediaMetadataRetriever()
    try {
      r.setDataSource(ctx, Uri.parse(uri))
      out["durationMs"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.toDouble()
      out["width"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()
      out["height"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()
      out["rotation"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
      out["bitrate"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()?.toDouble()
      out["containerMime"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
      out["date"] = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE)
    } finally {
      runCatching { r.release() }
    }
    var videoMime: String? = null
    var audioMime: String? = null
    var frameRate: Double? = null
    val ex = MediaExtractor()
    try {
      ex.setDataSource(ctx, Uri.parse(uri), null)
      for (i in 0 until ex.trackCount) {
        val f = ex.getTrackFormat(i)
        val m = f.getString(MediaFormat.KEY_MIME) ?: continue
        if (m.startsWith("video/") && videoMime == null) {
          videoMime = m
          if (f.containsKey(MediaFormat.KEY_FRAME_RATE)) {
            // stored as an Integer or a Float depending on the container
            frameRate = runCatching { f.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble() }.getOrNull()
              ?: runCatching { f.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble() }.getOrNull()
          }
        } else if (m.startsWith("audio/") && audioMime == null) {
          audioMime = m
        }
      }
    } catch (e: Throwable) {
      // codec details are optional: without them the video is compressed (never kept blindly)
    } finally {
      runCatching { ex.release() }
    }
    out["videoMime"] = videoMime
    out["audioMime"] = audioMime
    out["frameRate"] = frameRate
    return out
  }

  // ------------------------------------------------------------------ transcode (main looper)

  private fun start(ctx: Context, id: String, input: String, output: String, options: Map<String, Any>, promise: Promise) {
    if (running.containsKey(id)) {
      promise.reject("ERR_MEDIA_BUSY", "Already compressing this video", null)
      return
    }
    try {
      val outFile = File(pathOf(output))
      outFile.parentFile?.mkdirs()
      if (outFile.exists()) outFile.delete() // a half file from a run that was killed
      val width = (options["width"] as? Number)?.toInt() ?: 0
      val height = (options["height"] as? Number)?.toInt() ?: 0
      val bitrate = (options["videoBitrate"] as? Number)?.toInt() ?: 2_500_000
      val maxFrameRate = (options["maxFrameRate"] as? Number)?.toFloat() ?: 0f

      val effects = ArrayList<Effect>()
      if (maxFrameRate > 0f) effects.add(FrameDropEffect.createDefaultFrameDropEffect(maxFrameRate))
      if (width > 0 && height > 0) effects.add(Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT))
      val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.parse(input)))
        .setEffects(Effects(emptyList(), effects))
        .build()
      val encoders = DefaultEncoderFactory.Builder(ctx)
        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(bitrate).build())
        .build()
      val transformer = Transformer.Builder(ctx)
        .setVideoMimeType(MimeTypes.VIDEO_H264)
        .setAudioMimeType(MimeTypes.AUDIO_AAC)
        .setEncoderFactory(encoders)
        .addListener(object : Transformer.Listener {
          override fun onCompleted(composition: Composition, exportResult: ExportResult) {
            finish(id)?.resolve(null)
          }

          override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
            runCatching { if (outFile.exists()) outFile.delete() }
            finish(id)?.reject("ERR_MEDIA_TRANSCODE", "code ${exportException.errorCode}: ${exportException.message}", exportException)
          }
        })
        .build()
      running[id] = transformer
      pending[id] = promise
      progress[id] = 0.0
      transformer.start(item, outFile.absolutePath)
      main.postDelayed(object : Runnable {
        override fun run() {
          val t = running[id] ?: return
          val holder = ProgressHolder()
          if (t.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) progress[id] = holder.progress / 100.0
          main.postDelayed(this, 500)
        }
      }, 500)
    } catch (e: Throwable) {
      running.remove(id)
      pending.remove(id)
      progress.remove(id)
      promise.reject("ERR_MEDIA_TRANSCODE", e.message ?: e.javaClass.simpleName, e)
    }
  }

  private fun finish(id: String): Promise? {
    running.remove(id)
    progress.remove(id)
    return pending.remove(id)
  }

  // ------------------------------------------------------------------ poster frame

  private fun frame(ctx: Context, uri: String, atMs: Long, maxEdge: Int, output: String, quality: Int, exact: Boolean = false): Map<String, Any?> {
    val r = MediaMetadataRetriever()
    var streamW = 0
    var streamH = 0
    var rotation = 0
    val raw: Bitmap = try {
      r.setDataSource(ctx, Uri.parse(uri))
      streamW = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
      streamH = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
      rotation = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
      val option = if (exact) MediaMetadataRetriever.OPTION_CLOSEST else MediaMetadataRetriever.OPTION_CLOSEST_SYNC
      r.getFrameAtTime(atMs.coerceAtLeast(0L) * 1000L, option)
        ?: r.frameAtTime
        ?: throw IllegalStateException("No frame in this video")
    } finally {
      runCatching { r.release() }
    }
    val upright = upright(raw, streamW, streamH, rotation)
    val longEdge = maxOf(upright.width, upright.height)
    val scaled = if (maxEdge in 1 until longEdge) {
      val s = maxEdge.toFloat() / longEdge
      Bitmap.createScaledBitmap(upright, maxOf(1, Math.round(upright.width * s)), maxOf(1, Math.round(upright.height * s)), true)
    } else {
      upright
    }
    val outFile = File(pathOf(output))
    outFile.parentFile?.mkdirs()
    FileOutputStream(outFile).use { scaled.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(1, 100), it) }
    val result = mapOf("uri" to Uri.fromFile(outFile).toString(), "width" to scaled.width, "height" to scaled.height)
    if (scaled !== upright) scaled.recycle()
    if (upright !== raw) upright.recycle()
    raw.recycle()
    return result
  }

  /**
   * The platform returns display-oriented frames; this only turns a frame whose shape contradicts the display
   * orientation (stream size + rotation flag), so a frame can never end up sideways either way.
   */
  private fun upright(bmp: Bitmap, streamW: Int, streamH: Int, rotation: Int): Bitmap {
    val rot = ((rotation % 360) + 360) % 360
    if (rot != 90 && rot != 270) return bmp
    if (streamW <= 0 || streamH <= 0 || streamW == streamH || bmp.width == bmp.height) return bmp
    val displayLandscape = streamH > streamW // rotated by 90 / 270
    val frameLandscape = bmp.width > bmp.height
    if (displayLandscape == frameLandscape) return bmp
    val m = Matrix().apply { postRotate(rot.toFloat()) }
    return Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
  }

  private fun pathOf(uri: String): String = if (uri.startsWith("file://")) Uri.parse(uri).path ?: uri.removePrefix("file://") else uri
}
