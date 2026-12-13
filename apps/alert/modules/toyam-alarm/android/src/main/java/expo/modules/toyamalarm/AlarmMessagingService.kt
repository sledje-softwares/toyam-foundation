// The app's only FirebaseMessagingService (no expo-notifications in Toyam Alert). Declared by plugins/with-alarm.js
// with the com.google.firebase.MESSAGING_EVENT intent filter.
//
//   data type = "sos_ring" → AlarmService rings (unless that SOS is known acknowledged; an id already ringing only
//                            refreshes its payload). Ignored while signed out (no device credential).
//   data type = "sos_stop" → that SOS stops on this phone and is remembered as acknowledged.
//   onNewToken             → stored; sent at once to alert-device "token" when a credential exists (JS also compares
//                            and re-registers at the next app open).
//
// A high-priority data message may start a foreground service from the background. If Android still refuses (the
// message was delivered as normal priority, battery restrictions), the same full-screen notification is posted
// without the looping sound, so the person still sees it.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class AlarmMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    val data = message.data
    val store = AlarmStore.get(this)
    if (store.credential() == null) return // signed out on this phone
    val payload = SosPayload.fromMap(data) ?: return
    when (data["type"]) {
      SosPayload.TYPE_RING -> {
        if (store.isAcknowledged(payload.sosId)) return
        try {
          AlarmService.start(this, AlarmService.ringIntent(this, payload, confirmed = true))
        } catch (e: Exception) {
          // ForegroundServiceStartNotAllowedException (Android 12+) or IllegalStateException (background start)
          store.savePayload(payload)
          store.confirmOpen(payload.sosId)
          AlarmNotifications.postWithoutService(this, listOf(store.payload(payload.sosId) ?: payload))
        }
      }
      SosPayload.TYPE_STOP -> AlarmService.stopIds(this, listOf(payload.sosId))
    }
  }

  override fun onNewToken(token: String) {
    val store = AlarmStore.get(this)
    store.fcmToken = token
    ToyamAlarmModule.instance?.emitToken(token)
    val cred = store.credential() ?: return
    // onNewToken runs on a Firebase worker thread: blocking IO is fine here
    when (AlarmClient.token(cred, token)) {
      is AlarmClient.Result.Ok -> store.registeredToken = token
      AlarmClient.Result.Refused -> store.refused = true
      AlarmClient.Result.Failed -> Unit // JS sees registeredToken != token at the next open and registers again
    }
  }
}
