// D89 10-minute tick: AlarmManager.setAndAllowWhileIdle → this receiver (manifest-declared, not exported; added by
// plugins/with-trail.js). Android holds a wake lock while onReceive runs; TrailService.onAlarm() takes its own (≤ 90 s)
// before returning, so the fix and the send finish with the screen off.
//
// It only talks to the service running in this process. When the process is gone (Android killed it and refused the
// sticky restart, or the phone rebooted) the alarm finds no service and does nothing: starting a location service from
// the background is not allowed (Android 12+/14+), and the app restarts the duty at the next open (spec "Restart").
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamtrail

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class TrailAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION_TICK) return
    TrailService.instance?.onAlarm()
  }

  companion object {
    const val ACTION_TICK = "expo.modules.toyamtrail.TICK"
  }
}
