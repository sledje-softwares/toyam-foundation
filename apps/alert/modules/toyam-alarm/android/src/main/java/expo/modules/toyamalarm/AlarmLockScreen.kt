// Show the app over the lock screen and turn the screen on while an SOS rings (docs/26 "Native": activity flags while
// an alarm rings), and while the JS alert screen is open (so an acknowledged alert stays visible until closed).
// Off otherwise: the app is not a lock-screen app.
//
// ToyamAlarmPackage is found by Expo autolinking (a class implementing expo.modules.core.interfaces.Package, like
// expo-linking's ExpoLinkingPackage) and gives the main activity's lifecycle to AlarmLockScreen.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.lang.ref.WeakReference

internal object AlarmLockScreen {
  private var activity: WeakReference<Activity>? = null

  /** set by the JS alert screen (setShowOverLockScreen) */
  @Volatile
  var screenOpen = false

  fun attach(a: Activity) {
    activity = WeakReference(a)
    apply(a)
  }

  /** re-apply on the main thread (ring started / stopped, alert screen opened / closed) */
  fun update() {
    val a = activity?.get() ?: return
    Handler(Looper.getMainLooper()).post { apply(a) }
  }

  @Suppress("DEPRECATION")
  private fun apply(a: Activity) {
    val on = AlarmService.alerting() || screenOpen
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      a.setShowWhenLocked(on)
      a.setTurnScreenOn(on)
    } else {
      val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      if (on) a.window.addFlags(flags) else a.window.clearFlags(flags)
    }
    if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }
}

class AlarmActivityListener : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    activity?.let { AlarmLockScreen.attach(it) }
  }

  override fun onResume(activity: Activity?) {
    activity?.let { AlarmLockScreen.attach(it) }
  }
}

class ToyamAlarmPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(AlarmActivityListener())
}
