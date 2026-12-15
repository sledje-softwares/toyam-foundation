// Notifications of the alarm (docs/26 "Native"):
//   - channel "SOS alarms" (importance high, no channel sound / vibration: AlarmService plays the alarm itself on the
//     alarm stream and vibrates; lock-screen visibility public so the FE name shows over the lock screen);
//   - one ongoing notification (id ALARM_ID) while any SOS is open on this phone: CATEGORY_ALARM, full-screen intent and
//     tap → toyamalert://sos/<id> (expo-router opens app/sos/[id].tsx). No "Dismiss" / "Silence" action: only an
//     acknowledgement stops it (spec decision 4). Orchestrator / admin phones (AlarmStore.canAcknowledge, set by JS)
//     get an "Acknowledge" action: it opens the same screen with ?ack=<token>, and the screen acknowledges at once;
//     the token is checked natively, so no web page or other app can acknowledge through a link;
//   - Android fires the full-screen intent / pops a notification up only when it is NEW (not on an update), so each new
//     SOS gets the next id (popId); the foreground service drops the previous id by itself;
//   - the Test ring uses the same notification id with "Test ring" text.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build

internal object AlarmNotifications {
  /** first of POP_IDS consecutive ids used by AlarmService (the next one for each new SOS, see popId) */
  private const val ALARM_ID = 0x5051
  private const val POP_IDS = 16
  /** notification without the service (postWithoutService) */
  private const val FALLBACK_ID = 0x5050
  private const val MAX_ACK_ACTIONS = 3
  const val CHANNEL = "sos_alarms"

  fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    if (nm.getNotificationChannel(CHANNEL) != null) return
    nm.createNotificationChannel(
      NotificationChannel(CHANNEL, "SOS alarms", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Rings when a field operator sends an SOS, until an orchestrator acknowledges"
        setSound(null, null)
        enableVibration(false)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true) // honoured only with Do Not Disturb access; the alarm stream rings in DND anyway
        setShowBadge(true)
      }
    )
  }

  /** importance of the channel as the user left it (NONE = turned off); HIGH when the channel does not exist yet */
  fun channelImportance(ctx: Context): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return NotificationManager.IMPORTANCE_HIGH
    ensureChannel(ctx)
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return NotificationManager.IMPORTANCE_NONE
    return nm.getNotificationChannel(CHANNEL)?.importance ?: NotificationManager.IMPORTANCE_HIGH
  }

  @Suppress("DEPRECATION")
  private fun builder(ctx: Context): Notification.Builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, CHANNEL) else Notification.Builder(ctx)

  fun popId(n: Int): Int = ALARM_ID + Math.floorMod(n, POP_IDS)

  /** toyamalert://sos/<id>[?ack=<token>], or toyamalert:/// (Home) for the Test ring */
  private fun openIntent(ctx: Context, sosId: String?, requestCode: Int, ackToken: String? = null): PendingIntent {
    // an SMS ring id "sms:<short id>" (decision 11) is encoded ("sms%3A…"); the screen decodes it
    val query = if (ackToken != null) "?ack=$ackToken" else ""
    val uri = if (sosId != null) Uri.parse("toyamalert://sos/" + Uri.encode(sosId) + query) else Uri.parse("toyamalert:///")
    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
      setPackage(ctx.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    return PendingIntent.getActivity(
      ctx, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** "Acknowledge" (one SOS open) or "Acknowledge Feroz" per SOS; empty for office staff and until JS gave the role */
  @Suppress("DEPRECATION")
  private fun ackActions(ctx: Context, open: List<SosPayload>): List<Notification.Action> {
    val store = AlarmStore.get(ctx)
    if (!store.canAcknowledge) return emptyList()
    return open.take(MAX_ACK_ACTIONS).mapIndexed { i, p ->
      val label = when {
        open.size == 1 -> "Acknowledge"
        p.unknownSender -> "Acknowledge unknown"
        else -> "Acknowledge ${p.name().substringBefore(' ')}"
      }
      Notification.Action.Builder(
        android.R.drawable.checkbox_on_background, label, openIntent(ctx, p.sosId, 10 + i, store.ackToken(p.sosId)),
      ).build()
    }
  }

  /**
   * The ongoing alarm notification. `open` = SOS on this phone (newest first), `sounding` = whether the sound is on
   * (false after the 30-minute cap without a server answer).
   */
  @Suppress("DEPRECATION")
  fun alarm(ctx: Context, open: List<SosPayload>, sounding: Boolean): Notification {
    ensureChannel(ctx)
    val first = open.firstOrNull()
    val title = when {
      open.size > 1 -> "${open.size} SOS open · ${open.joinToString(", ") { it.name() }}"
      first != null -> "SOS · ${first.name()}"
      else -> "SOS"
    }
    // SOS SMS (decision 11): "Received by SMS 10:41"; the name says "Unknown sender · check before acting" when the
    // number is not in the FE list
    val raised = first?.let { f ->
      if (f.isSms || f.smsReceivedAt != null) f.smsClock()?.let { "Received by SMS $it" } ?: "Received by SMS"
      else f.raisedClock()?.let { "Raised $it" }
    }
    val text = if (first == null) "Checking for open SOS…" else listOfNotNull(
      raised,
      if (sounding) "Tap to see where" else "No answer from the server for 30 min · tap to check",
    ).joinToString(" · ")
    val pi = openIntent(ctx, first?.sosId, 1)
    return builder(ctx)
      .setSmallIcon(android.R.drawable.ic_dialog_alert)
      .setContentTitle(title)
      .setContentText(text)
      .setCategory(Notification.CATEGORY_ALARM)
      .setPriority(Notification.PRIORITY_MAX)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setColor(0xFFB42318.toInt())
      .setOngoing(true)
      .setAutoCancel(false)
      .setOnlyAlertOnce(true)
      .setShowWhen(true)
      .setContentIntent(pi)
      .apply {
        // without an SOS (service just started, checking) nothing may open over the screen: it would open Home
        if (first != null) setFullScreenIntent(pi, true)
        ackActions(ctx, open).forEach { addAction(it) }
      }
      .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
      .build()
  }

  @Suppress("DEPRECATION")
  fun test(ctx: Context): Notification {
    ensureChannel(ctx)
    return builder(ctx)
      .setSmallIcon(android.R.drawable.ic_dialog_alert)
      .setContentTitle("Test ring")
      .setContentText("This is how an SOS sounds. It stops by itself.")
      .setCategory(Notification.CATEGORY_ALARM)
      .setPriority(Notification.PRIORITY_HIGH)
      .setOngoing(true)
      .setContentIntent(openIntent(ctx, null, 2))
      .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
      .build()
  }

  /**
   * Fallback when Android refuses to start the foreground service from a push (a push that arrived as normal
   * priority, or a background-start restriction): the same full-screen notification, without the looping sound.
   */
  fun postWithoutService(ctx: Context, open: List<SosPayload>) {
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    // cancel first: only a new notification opens full screen / pops up
    runCatching { nm.cancel(FALLBACK_ID); nm.notify(FALLBACK_ID, alarm(ctx, open, sounding = true)) }
  }

  fun cancel(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    nm.cancel(FALLBACK_ID)
    for (i in 0 until POP_IDS) nm.cancel(popId(i))
  }

  /** the service shows the alarm itself now */
  fun cancelFallback(ctx: Context) {
    ctx.getSystemService(NotificationManager::class.java)?.cancel(FALLBACK_ID)
  }
}
