// D90 SOS by SMS (docs/26-sos.md decisions 9 and 11, "SMS body"). When the internet path is not confirmed within 20 s,
// or the phone has no network, SosSender sends one SMS round with SmsManager: one SMS to each SOS number (≤ 2, from
// sos_sms_numbers() via JS configureSos; EXPO_PUBLIC_SOS_SMS_NUMBER only when none are stored). A number is an
// orchestrator's phone running Toyam Alert (rings at once, forwards to the server) or an SMS provider's inbound number
// (calls our edge function sos-sms). No phone calls of any kind (user decision).
//
// Body (same rules as JS src/sos/sms.ts sosSmsBody and the server parser _shared/sos/sms.ts parseSosSms):
//   TOYAM SOS <first 8 hex of client_sos_id> <lat,lon 5 decimals | nofix> a<accuracy m> b<battery %> t<HHMM UTC>Z
// Plain ASCII, ≤ 160 characters: always ONE GSM-7 part, never divided (sendTextMessage, not sendMultipartTextMessage).
//
// Result of a try (callback, on the given handler's thread): "sent" (the mobile network took it: RESULT_OK on the
// sent PendingIntent), "failed" (radio off, no service, generic failure, or no answer within 60 s),
// "no_permission" (SEND_SMS not granted), "unavailable" (no telephony / no SmsManager / no number). The delivery
// report is only logged in the store as "delivered" by the caller if it comes (operators often do not send one).
//
// SEND_SMS comes from plugins/with-trail.js and is asked at Start duty (src/trail/startFlow.ts). No READ_SMS /
// RECEIVE_SMS: the phone never reads messages.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README "SOS (D90)".
package expo.modules.toyamtrail

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.telephony.SmsManager
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

internal object SosSms {
  const val MAX_CHARS = 160
  private const val SENT_TIMEOUT_MS = 60_000L
  private val ONE_PART_SAFE = Regex("^[A-Za-z0-9 ,.-]*$")
  private val requestCodes = AtomicInteger(0x5050)

  /** "on" | "no_number" | "no_permission" | "unavailable" (src/sos/types.ts SmsBackup) */
  fun backup(ctx: Context, numbers: List<String>): String = when {
    numbers.none { it.isNotBlank() } -> "no_number"
    !hasTelephony(ctx) -> "unavailable"
    !permissionGranted(ctx) -> "no_permission"
    else -> "on"
  }

  fun permissionGranted(ctx: Context): Boolean =
    ctx.checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED

  private fun hasTelephony(ctx: Context): Boolean = runCatching {
    val pm = ctx.packageManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY_MESSAGING)
    else pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
  }.getOrDefault(true)

  private fun manager(ctx: Context): SmsManager? = runCatching {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) ctx.getSystemService(SmsManager::class.java) else null
  }.getOrNull() ?: runCatching {
    @Suppress("DEPRECATION")
    SmsManager.getDefault()
  }.getOrNull()

  fun fitsOnePart(text: String): Boolean = text.length <= MAX_CHARS && ONE_PART_SAFE.matches(text)

  /** First 8 hex of client_sos_id, lower case (the server joins the SMS and the internet raise on it). */
  fun shortId(clientSosId: String): String = clientSosId.filter { it.isDigit() || it.lowercaseChar() in 'a'..'f' }.take(8).lowercase(Locale.US)

  /**
   * The SMS body. `fixMs` = fix time (epoch ms). Optional parts left out when unknown; dropped from the end if the text
   * were ever too long for one part (it cannot be: ≤ ~60 characters).
   */
  fun body(clientSosId: String, lat: Double?, lon: Double?, accuracyM: Double?, batteryPct: Int?, fixMs: Long?): String {
    val head = mutableListOf("TOYAM SOS", shortId(clientSosId))
    val hasFix = lat != null && lon != null && !lat.isNaN() && !lon.isNaN() && lat in -90.0..90.0 && lon in -180.0..180.0
    head.add(if (hasFix) String.format(Locale.US, "%.5f,%.5f", lat, lon) else "nofix")
    val optional = mutableListOf<String>()
    if (hasFix && accuracyM != null && !accuracyM.isNaN() && accuracyM >= 0) optional.add("a${Math.round(accuracyM)}")
    if (batteryPct != null && batteryPct in 0..100) optional.add("b$batteryPct")
    if (hasFix && fixMs != null && fixMs > 0) {
      val cal = java.util.Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US).apply { timeInMillis = fixMs }
      optional.add(String.format(Locale.US, "t%02d%02dZ", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE)))
    }
    var parts = head + optional
    while (!fitsOnePart(parts.joinToString(" ")) && parts.size > head.size) parts = parts.dropLast(1)
    return parts.joinToString(" ")
  }

  /**
   * Send one SMS. `done(result)` runs exactly once on `handler`'s thread. `onDelivered` runs if the operator sends a
   * delivery report (informational).
   */
  fun send(ctx: Context, number: String?, text: String, handler: Handler, done: (String) -> Unit, onDelivered: (() -> Unit)? = null) {
    val app = ctx.applicationContext
    val finished = AtomicBoolean(false)
    fun finish(result: String) {
      if (finished.compareAndSet(false, true)) handler.post { done(result) }
    }
    val to = number?.trim()?.takeIf { it.isNotEmpty() } ?: return finish("unavailable")
    if (!hasTelephony(app)) return finish("unavailable")
    if (!permissionGranted(app)) return finish("no_permission")
    if (!fitsOnePart(text)) return finish("failed") // never divided (bug if it happens: the body is built above)
    val sm = manager(app) ?: return finish("unavailable")

    val tag = UUID.randomUUID().toString()
    val sentAction = "${app.packageName}.toyam.SOS_SMS_SENT.$tag"
    val deliveredAction = "${app.packageName}.toyam.SOS_SMS_DELIVERED.$tag"
    var sentReceiver: BroadcastReceiver? = null
    var deliveredReceiver: BroadcastReceiver? = null
    lateinit var timeout: Runnable
    fun unregisterSent() {
      handler.removeCallbacks(timeout)
      sentReceiver?.let { r -> runCatching { app.unregisterReceiver(r) } }
      sentReceiver = null
    }
    timeout = Runnable {
      unregisterSent()
      deliveredReceiver?.let { r -> runCatching { app.unregisterReceiver(r) } }
      finish("failed")
    }
    sentReceiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, intent: Intent) {
        val ok = resultCode == Activity.RESULT_OK
        unregisterSent()
        if (!ok) deliveredReceiver?.let { r -> runCatching { app.unregisterReceiver(r) } }
        finish(if (ok) "sent" else "failed")
      }
    }
    deliveredReceiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, intent: Intent) {
        runCatching { app.unregisterReceiver(this) }
        onDelivered?.let { cb -> handler.post { cb() } }
      }
    }
    try {
      register(app, sentReceiver!!, sentAction, handler)
      register(app, deliveredReceiver!!, deliveredAction, handler)
      // explicit package: only this app receives them (our own PendingIntents, so not-exported receivers get them)
      val flags = PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
      val sentPi = PendingIntent.getBroadcast(app, requestCodes.incrementAndGet(), Intent(sentAction).setPackage(app.packageName), flags)
      val deliveredPi = PendingIntent.getBroadcast(app, requestCodes.incrementAndGet(), Intent(deliveredAction).setPackage(app.packageName), flags)
      handler.postDelayed(timeout, SENT_TIMEOUT_MS)
      sm.sendTextMessage(to, null, text, sentPi, deliveredPi)
    } catch (e: SecurityException) {
      unregisterSent()
      deliveredReceiver?.let { r -> runCatching { app.unregisterReceiver(r) } }
      finish("no_permission")
    } catch (e: Throwable) {
      unregisterSent()
      deliveredReceiver?.let { r -> runCatching { app.unregisterReceiver(r) } }
      finish("failed")
    }
  }

  private fun register(ctx: Context, r: BroadcastReceiver, action: String, handler: Handler) {
    val filter = IntentFilter(action)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ctx.registerReceiver(r, filter, null, handler, Context.RECEIVER_NOT_EXPORTED)
    } else {
      ctx.registerReceiver(r, filter, null, handler)
    }
  }
}
