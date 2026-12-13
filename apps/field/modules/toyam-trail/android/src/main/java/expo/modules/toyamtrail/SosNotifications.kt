// D90 SOS notifications (docs/26-sos.md "Notification bar (on duty, Kotlin)"):
//   - the red first action "SOS" on the ongoing "On duty" notification (added by TrailNotifications.ongoing);
//   - click 1 → the same notification id re-posted as "Send SOS to the office?" with "Send SOS" (red) / "Cancel", on the
//     channel "SOS confirm" (high importance, silent, so it pops up with its two buttons); back to "On duty" by itself
//     after 10 s (SosSender) or on Cancel;
//   - the status notification on its own high channel "SOS" ("SOS sent · office phones are ringing", "SOS sent by SMS",
//     "SOS not sent yet · no signal", "SOS acknowledged by Rahul"); it alerts once per change of phase, stays while the
//     SOS is open (ongoing), and after the acknowledgement until tapped (or 12 h). Tap opens the app on the SOS screen.
// Actions are PendingIntents to TrailService (explicit, FLAG_IMMUTABLE), so they run without opening the app and work
// from the lock screen (Android may ask to unlock first; acceptable per spec). Words: src/sos/status.ts sosTexts.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README "SOS (D90)".
package expo.modules.toyamtrail

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan

internal object SosNotifications {
  const val STATUS_ID = 0x7a20

  private const val CH_SOS = "toyam_sos"
  private const val CH_SOS_CONFIRM = "toyam_sos_confirm"
  /** tones.late.fg of the field app */
  private const val RED = 0xFFB42318.toInt()

  fun ensureChannels(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    nm.createNotificationChannel(
      NotificationChannel(CH_SOS, "SOS", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Whether your SOS reached the office and who answered"
      }
    )
    nm.createNotificationChannel(
      NotificationChannel(CH_SOS_CONFIRM, "SOS confirm", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Asks once more before an SOS is sent from the On duty notification"
        setSound(null, null)
        enableVibration(false)
        setShowBadge(false)
      }
    )
  }

  @Suppress("DEPRECATION")
  private fun builder(ctx: Context, channel: String): Notification.Builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, channel) else Notification.Builder(ctx)

  private fun red(text: String): CharSequence =
    SpannableString(text).apply { setSpan(ForegroundColorSpan(RED), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

  private fun toService(ctx: Context, action: String, requestCode: Int): PendingIntent = PendingIntent.getService(
    ctx, requestCode, Intent(ctx, TrailService::class.java).setAction(action),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private fun action(ctx: Context, title: CharSequence, pi: PendingIntent): Notification.Action =
    Notification.Action.Builder(Icon.createWithResource(ctx, android.R.drawable.ic_dialog_alert), title, pi).build()

  /** Opens the app on the SOS screen (toyamfield://sos, given by JS), else the app. */
  private fun openSos(ctx: Context): PendingIntent? {
    val url = SosStore.get(ctx).openUrl
    val intent = if (url != null) {
      Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(ctx.packageName)
    } else {
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, 0x5051, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** Click 1: the red "SOS" action on the ongoing "On duty" notification. */
  fun addSosAction(ctx: Context, b: Notification.Builder) {
    b.addAction(action(ctx, red("SOS"), toService(ctx, TrailService.ACTION_SOS_ARM, 0x5052)))
  }

  /** The "On duty" notification turned into the question (same id: TrailNotifications.ONGOING_ID). */
  fun armed(ctx: Context): Notification {
    TrailNotifications.ensureChannels(ctx)
    ensureChannels(ctx)
    val b = builder(ctx, CH_SOS_CONFIRM)
      .setContentTitle("Send SOS to the office?")
      .setContentText("Tap Send SOS. The office phones will ring.")
      .setSmallIcon(android.R.drawable.ic_dialog_alert)
      .setColor(RED)
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(action(ctx, red("Send SOS"), toService(ctx, TrailService.ACTION_SOS_SEND, 0x5053)))
      .addAction(action(ctx, "Cancel", toService(ctx, TrailService.ACTION_SOS_CANCEL, 0x5054)))
    @Suppress("DEPRECATION")
    b.setPriority(Notification.PRIORITY_HIGH)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return b.build()
  }

  fun postArmed(ctx: Context) {
    runCatching { ctx.getSystemService(NotificationManager::class.java)?.notify(TrailNotifications.ONGOING_ID, armed(ctx)) }
  }

  /** Back to the plain "On duty" notification (only while the duty service runs: it owns that id). */
  fun disarm(ctx: Context) {
    if (TrailService.running) TrailNotifications.updateOngoing(ctx, ending = false)
  }

  /**
   * The status notification. `alert` = ring / pop up (a new phase); otherwise a silent update. `open` = the SOS is
   * not acknowledged yet (cannot be swiped away).
   */
  fun status(ctx: Context, title: String, text: String, open: Boolean, alert: Boolean) {
    ensureChannels(ctx)
    val b = builder(ctx, CH_SOS)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setSmallIcon(if (open) android.R.drawable.ic_dialog_alert else android.R.drawable.checkbox_on_background)
      .setColor(RED)
      .setOngoing(open)
      .setAutoCancel(!open)
      .setOnlyAlertOnce(!alert)
      .setShowWhen(true)
      .setCategory(Notification.CATEGORY_STATUS)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
    @Suppress("DEPRECATION")
    b.setPriority(Notification.PRIORITY_HIGH)
    if (!open && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b.setTimeoutAfter(12L * 60 * 60 * 1000)
    openSos(ctx)?.let { b.setContentIntent(it) }
    runCatching { ctx.getSystemService(NotificationManager::class.java)?.notify(STATUS_ID, b.build()) }
  }
}
