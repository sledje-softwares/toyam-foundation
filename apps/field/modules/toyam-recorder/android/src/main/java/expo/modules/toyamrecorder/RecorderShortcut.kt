// D91: "Video" and "Audio" on the field app's "On duty" notification, next to SOS (docs/23 "From the notification bar").
//
// A tap starts RecorderService without opening the app; while anything records, the two buttons become one "Stop"
// button. Android lets a service started from a notification tap use the microphone and camera. It cannot ask for a
// permission, though, and it needs to know the case, so without a permission or a case the tap opens the app instead
// (toyamfield://record-shortcut), which asks and then starts.
//
//   - The case ("target") is written by JS (src/recorder/shortcut.ts decides) and named on the notification.
//   - The app's JS may be gone, so every finished part is written down next to its file in files/toyam-recorder (media +
//     .json, not the cache, which Android may empty) and stays until JS has put it on the outbox (ackPart).
//   - RecorderUploadService runs the JS upload task after every part, also with the app closed or the screen off.
//
// The recording is as visible as any other: its own ongoing notification plus Android's microphone / camera dots.
package expo.modules.toyamrecorder

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.io.File

object RecorderShortcut {
  data class Target(val caseId: String, val taskId: String, val label: String)

  /** Set by the duty service: redraw its notification (recording started / stopped, another case). Any thread. */
  @Volatile
  var onChanged: (() -> Unit)? = null

  private fun prefs(ctx: Context): SharedPreferences = ctx.getSharedPreferences("toyam_recorder_shortcut", Context.MODE_PRIVATE)

  fun changed() {
    runCatching { onChanged?.invoke() }
  }

  // ------------------------------------------------------------------ target

  fun target(ctx: Context): Target? {
    val p = prefs(ctx)
    val caseId = p.getString("caseId", null) ?: return null
    val taskId = p.getString("taskId", null) ?: return null
    return Target(caseId, taskId, p.getString("label", null) ?: "")
  }

  /** `target` null = no case is known to be the right one; a tap then asks in the app. */
  fun setTarget(ctx: Context, target: Target?, openUrl: String?) {
    prefs(ctx).edit().apply {
      putString("caseId", target?.caseId)
      putString("taskId", target?.taskId)
      putString("label", target?.label)
      if (openUrl != null) putString("openUrl", openUrl)
    }.commit()
    changed()
  }

  // ------------------------------------------------------------------ buttons on the "On duty" notification

  /** Second line of the duty notification; null = nothing to say. */
  fun line(ctx: Context): String? {
    if (RecorderService.recording) return null
    val t = target(ctx) ?: return "Video and audio: you choose the case first"
    return if (t.label.isBlank()) null else "Video and audio go to ${t.label}"
  }

  fun addActions(ctx: Context, b: Notification.Builder) {
    if (RecorderService.recording) {
      val stop = PendingIntent.getService(
        ctx, 0x5060, Intent(ctx, RecorderService::class.java).setAction(RecorderService.ACTION_STOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      b.addAction(action(ctx, if (RecorderService.recordingVideo) "Stop video" else "Stop audio", stop))
      return
    }
    b.addAction(action(ctx, "Video", start(ctx, video = true)))
    b.addAction(action(ctx, "Audio", start(ctx, video = false)))
  }

  private fun action(ctx: Context, title: String, pi: PendingIntent): Notification.Action =
    Notification.Action.Builder(Icon.createWithResource(ctx, android.R.drawable.ic_btn_speak_now), title, pi).build()

  private fun start(ctx: Context, video: Boolean): PendingIntent {
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    if (target(ctx) == null || !allowed(ctx, video)) {
      val url = prefs(ctx).getString("openUrl", null)
      val open = if (url != null) {
        Intent(Intent.ACTION_VIEW, Uri.parse(url).buildUpon().appendQueryParameter("mode", if (video) "video" else "audio").build())
          .setPackage(ctx.packageName)
      } else {
        ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: Intent()
      }
      open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      return PendingIntent.getActivity(ctx, if (video) 0x5061 else 0x5062, open, flags)
    }
    val intent = Intent(ctx, RecorderService::class.java)
      .setAction(if (video) RecorderService.ACTION_SHORTCUT_VIDEO else RecorderService.ACTION_SHORTCUT_AUDIO)
    val code = if (video) 0x5063 else 0x5064
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) PendingIntent.getForegroundService(ctx, code, intent, flags)
    else PendingIntent.getService(ctx, code, intent, flags)
  }

  private fun allowed(ctx: Context, video: Boolean): Boolean =
    granted(ctx, Manifest.permission.RECORD_AUDIO) && (!video || granted(ctx, Manifest.permission.CAMERA))

  private fun granted(ctx: Context, permission: String): Boolean =
    ctx.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  // ------------------------------------------------------------------ finished parts, until JS has them

  fun dir(ctx: Context): File = File(ctx.filesDir, "toyam-recorder")

  /** Written whole, then renamed: JS never reads half a note. Returns false when it could not be written. */
  fun savePart(ctx: Context, target: Target, part: Int, segment: Map<String, Any?>): Boolean = runCatching {
    val json = JSONObject(segment.filterValues { it != null }).apply {
      put("part", part)
      put("caseId", target.caseId)
      put("taskId", target.taskId)
    }
    val name = "${segment["sessionId"]}-$part"
    val tmp = File(dir(ctx), "$name.tmp")
    tmp.writeText(json.toString())
    tmp.renameTo(File(dir(ctx), "$name.json"))
  }.getOrDefault(false)

  /** Notes of the parts still waiting, each with its `name` for ackPart. */
  fun parts(ctx: Context): List<String> =
    (dir(ctx).listFiles { f -> f.extension == "json" } ?: emptyArray()).mapNotNull { f ->
      runCatching { JSONObject(f.readText()).put("name", f.nameWithoutExtension).toString() }.getOrNull()
    }

  /** JS has the part on its outbox (its own copy of the file): drop the note, then the file. */
  fun ackPart(ctx: Context, name: String) {
    if (name.contains('/') || name.contains("..")) return
    val note = File(dir(ctx), "$name.json")
    val media = runCatching { Uri.parse(JSONObject(note.readText()).getString("uri")).path }.getOrNull()
    note.delete()
    media?.let { File(it) }?.takeIf { it.parentFile == dir(ctx) }?.delete()
  }

  /** Sign-out: the case and whatever JS did not take over. */
  fun clear(ctx: Context) {
    prefs(ctx).edit().clear().commit()
    dir(ctx).listFiles()?.forEach { it.delete() }
    changed()
  }

  // ------------------------------------------------------------------ upload

  /** Something recorded may still be waiting on the phone; JS clears it when its outbox is empty. */
  fun setWaiting(ctx: Context, waiting: Boolean) = prefs(ctx).edit().putBoolean("waiting", waiting).apply()

  /** Run the JS upload task. Only from a running foreground service (Android refuses it from the background). */
  fun upload(ctx: Context) {
    runCatching { ctx.startService(Intent(ctx, RecorderUploadService::class.java)) }
  }

  /** The duty service saw the network come back. */
  fun uploadIfWaiting(ctx: Context) {
    if (prefs(ctx).getBoolean("waiting", false)) upload(ctx)
  }

  // ------------------------------------------------------------------ trouble without the app on screen

  /** A recording started from the notification ended by itself: say so, nobody is looking at the app. */
  fun stoppedByItself(ctx: Context, anyPart: Boolean) {
    runCatching {
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        nm.createNotificationChannel(
          NotificationChannel(CH_PROBLEM, "Recording problems", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "A recording did not start or stopped by itself"
          }
        )
      }
      @Suppress("DEPRECATION")
      val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, CH_PROBLEM) else Notification.Builder(ctx)
      b.setContentTitle(if (anyPart) "Recording stopped" else "Recording did not start")
        .setContentText(if (anyPart) "What was recorded so far is saved. Start again if you need more." else "The camera or microphone is busy. Try again.")
        .setSmallIcon(android.R.drawable.stat_notify_error)
        .setAutoCancel(true)
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
        b.setContentIntent(PendingIntent.getActivity(ctx, 0x5065, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
      }
      nm.notify(0x7a30, b.build())
    }
  }

  private const val CH_PROBLEM = "toyam-recording-problems"
}
