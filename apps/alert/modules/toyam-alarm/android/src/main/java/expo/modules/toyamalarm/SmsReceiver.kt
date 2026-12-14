// Incoming SMS (decision 11): the manifest receiver for android.provider.Telephony.SMS_RECEIVED (declared by
// plugins/with-alarm.js with android:permission="android.permission.BROADCAST_SMS", so only the system can send it;
// RECEIVE_SMS asked in the app's setup). Every app holding RECEIVE_SMS gets the broadcast; this one only looks at
// messages whose text starts with "TOYAM SOS" (case-insensitive, after trimming) and leaves every other SMS alone
// (it never reads the inbox: no READ_SMS).
//
// A long SMS arrives as several PDUs: Telephony.Sms.Intents.getMessagesFromIntent() decodes them (with the intent's
// "format" extra); the parts of one sender are joined in order. Then SmsAlerts.onSms rings at once (works with no
// internet), and the SMS is forwarded to the server on a background thread within goAsync() (short timeout; what does
// not get through is sent later by the poll, the network callback or the app).
//
// Starting the alarm's foreground service from here: Android puts the receiver of SMS_RECEIVED on a temporary
// allowlist, which allows a foreground-service start on Android 12+ (README "Needs a real phone" checks it); if it is
// still refused, SmsAlerts posts the same full-screen notification without the looping sound.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

class SmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
    val parts = runCatching { Telephony.Sms.Intents.getMessagesFromIntent(intent) }.getOrNull() ?: return
    if (parts.isEmpty()) return
    // join the parts per sender, in arrival order (one intent normally carries one message)
    val bySender = LinkedHashMap<String, StringBuilder>()
    val firstTime = HashMap<String, Long>()
    for (m in parts) {
      if (m == null) continue
      val from = (m.displayOriginatingAddress ?: m.originatingAddress ?: "").trim()
      bySender.getOrPut(from) { StringBuilder() }.append(m.messageBody ?: "")
      if (!firstTime.containsKey(from)) firstTime[from] = m.timestampMillis.takeIf { it > 0 } ?: System.currentTimeMillis()
    }
    val app = context.applicationContext
    var forward = false
    for ((from, text) in bySender) {
      val body = text.toString()
      if (from.isEmpty() || !SosSmsParser.isSos(body)) continue
      val shortId = SmsAlerts.onSms(app, from, body, firstTime[from] ?: System.currentTimeMillis())
      if (shortId != null) forward = true
    }
    if (!forward) return
    // forward now when online; a broadcast may stay alive only ~10 s, so 4 s connect + 4 s read
    val pending = goAsync()
    SmsAlerts.forwardAsync(app, 4_000) { runCatching { pending.finish() } }
  }
}
