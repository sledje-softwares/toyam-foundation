// D89 notifications (docs/25 "While on duty"). Three channels:
//   - "On duty" (low importance, silent): the ongoing foreground-service notification, shown the whole duty — tracking
//     is never hidden. Tap opens the app.
//   - "Location problems" (high importance): "Location is off · You are on duty. Tap to turn location on." (and the
//     permission / no-fix variants). Tap deep-links the app to the duty alert (toyamfield://duty-alert, given by JS),
//     which calls the "Turn on location" dialog. setOnlyAlertOnce: re-posted every tick while the problem lasts without
//     ringing again.
//   - "Location status" (default importance): "Location is on again · Your route is being shared.", dismissed after a
//     minute; cancels the problem notification.
// Wording is the spec's; the problem title varies with the problem like the duty card does.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamtrail

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import expo.modules.toyamrecorder.RecorderShortcut

internal object TrailNotifications {
  const val ONGOING_ID = 0x7a11
  private const val PROBLEM_ID = 0x7a12
  private const val BACK_ON_ID = 0x7a13

  private const val CH_DUTY = "toyam_duty"
  private const val CH_PROBLEMS = "toyam_location_problems"
  private const val CH_STATUS = "toyam_location_status"

  fun ensureChannels(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    nm.createNotificationChannel(
      NotificationChannel(CH_DUTY, "On duty", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shows the whole time you are on duty and your location is shared"
        setShowBadge(false)
      }
    )
    nm.createNotificationChannel(
      NotificationChannel(CH_PROBLEMS, "Location problems", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Location is off or could not be recorded while you are on duty"
      }
    )
    nm.createNotificationChannel(
      NotificationChannel(CH_STATUS, "Location status", NotificationManager.IMPORTANCE_DEFAULT).apply {
        description = "Location is on again"
        setShowBadge(false)
      }
    )
  }

  @Suppress("DEPRECATION")
  private fun builder(ctx: Context, channel: String): Notification.Builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, channel) else Notification.Builder(ctx)

  private fun openApp(ctx: Context, requestCode: Int): PendingIntent? {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    } ?: return null
    return PendingIntent.getActivity(ctx, requestCode, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun openAlert(ctx: Context): PendingIntent? {
    val url = TrailStore.get(ctx).alertUrl ?: return openApp(ctx, 2)
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
      setPackage(ctx.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    return PendingIntent.getActivity(ctx, 3, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** The foreground-service notification. `ending` = duty ended, the last points are being sent. */
  fun ongoing(ctx: Context, ending: Boolean): Notification {
    ensureChannels(ctx)
    val b = builder(ctx, CH_DUTY)
      .setContentTitle(if (ending) "Duty ended" else "On duty")
      .setContentText(if (ending) "Sending your last locations" else "Sharing your location every 10 minutes")
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
    openApp(ctx, 1)?.let { b.setContentIntent(it) }
    if (!ending) {
      SosNotifications.addSosAction(ctx, b) // D90: red "SOS" first action (click 1 of 2)
      RecorderShortcut.addActions(ctx, b) // D91: "Video" and "Audio", or "Stop" while recording (3 actions = Android's limit)
      RecorderShortcut.line(ctx)?.let {
        b.setStyle(Notification.BigTextStyle().bigText("Sharing your location every 10 minutes\n$it"))
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return b.build()
  }

  fun updateOngoing(ctx: Context, ending: Boolean) {
    runCatching { ctx.getSystemService(NotificationManager::class.java)?.notify(ONGOING_ID, ongoing(ctx, ending)) }
  }

  /** `problem`: "location_off" | "permission_off" | "no_fix". Needs POST_NOTIFICATIONS on Android 13+ (else dropped). */
  fun problem(ctx: Context, problem: String) {
    ensureChannels(ctx)
    val (title, text) = when (problem) {
      "permission_off" -> "Location permission removed" to "You are on duty. Tap to allow location."
      "no_fix" -> "Could not get your location" to "You are on duty. Tap to see what to do."
      else -> "Location is off" to "You are on duty. Tap to turn location on."
    }
    @Suppress("DEPRECATION")
    val b = builder(ctx, CH_PROBLEMS)
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(android.R.drawable.stat_notify_error)
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_ERROR)
      .setPriority(Notification.PRIORITY_HIGH)
    openAlert(ctx)?.let { b.setContentIntent(it) }
    runCatching {
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return@runCatching
      nm.cancel(BACK_ON_ID)
      nm.notify(PROBLEM_ID, b.build())
    }
  }

  fun cancelProblem(ctx: Context) {
    runCatching { ctx.getSystemService(NotificationManager::class.java)?.cancel(PROBLEM_ID) }
  }

  fun backOn(ctx: Context) {
    ensureChannels(ctx)
    val b = builder(ctx, CH_STATUS)
      .setContentTitle("Location is on again")
      .setContentText("Your route is being shared.")
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setAutoCancel(true)
    openApp(ctx, 4)?.let { b.setContentIntent(it) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b.setTimeoutAfter(60_000)
    runCatching {
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return@runCatching
      nm.cancel(PROBLEM_ID)
      nm.notify(BACK_ON_ID, b.build())
    }
  }

  fun cancelAll(ctx: Context) {
    runCatching {
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return@runCatching
      nm.cancel(PROBLEM_ID)
      nm.cancel(BACK_ON_ID)
    }
  }
}
