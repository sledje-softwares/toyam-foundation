// JS bridge of the SOS alarm (docs/26 "Native"). JS adapter: src/alarm/native.ts (null without this module); the API is
// documented in ../../../../../../../README.md.
//
// getToken() -> string | null              FCM token (null: Firebase not configured in this build, or no Play services)
// setCredential({ deviceId, secret, url, anonKey, token?, profileId? }) -> null
//                                          After register_alert_device(): stored for the FCM / ringing services
//                                          (secret encrypted with the Android Keystore; never returned to JS).
// getCredential() -> { deviceId, profileId, registeredToken, refused } | null
// clearCredential() -> null                Sign-out: forget the credential, stop any ring.
// getSetup() -> { notifications, channel, fullScreen, battery, online, firebase, sdk }
// openSettings(kind) -> boolean            kind: "notifications" | "channel" | "full_screen" | "battery" | "app"
// testRing(seconds) -> null                Rings 1–15 s (Home "Test ring"); ignored while a real SOS rings.
// ring({ sos_id, fe_name?, raised_at?, lat?, lon?, accuracy_m? }) -> null
//                                          Ring for an open SOS JS saw (realtime / active_sos) while the app is open;
//                                          same rules as a push (no-op when known acknowledged or already ringing).
// acknowledged(ids) -> null                These SOS are acknowledged on the server: stop them, never ring again.
// getRinging() -> { ringing: string[], quiet: string[], test: boolean }
// setShowOverLockScreen(on) -> null        The JS alert screen is open (keeps it over the lock screen until closed).
// setCanAcknowledge(can) -> null           Orchestrator / admin signed in: "Acknowledge" on the alarm notification.
// checkAckToken({ id, token }) -> boolean  The ?ack= of an opened link is this phone's own notification action.
// SOS by SMS (decision 11; SmsReceiver.kt, SmsAlerts.kt, SosSmsParser.kt):
// setSmsSenders({ senders: [{ profile_id, fe_name, e164 }] }) -> null   The FE list from sos_sms_senders() (names the SMS sender).
// getSmsAlerts() -> [{ ringId, shortId, from, body, receivedAt, arrivedAt, feName, profileId, unknownSender, sosId,
//                      forwardedAt, outcome, acknowledged, ackQueued, ackNote, ackLocalAt, ackSentAt }]  newest first
// flushSms() -> [...] (as getSmsAlerts)   Forward every queued SMS to alert-device "sms" now (when online).
// forwardSms(shortId) -> { ok, sosId?, outcome?, acknowledged? }   Forward that one (JS before sending an acknowledgement).
// acknowledgeSmsOffline({ shortId, note? }) -> entry | null   Stop this phone's ring for that SMS and queue the
//                                          acknowledgement (JS offers it only to orchestrator / admin).
// smsAckSent({ shortId, acknowledged }) -> null   JS sent the queued acknowledgement (or had nothing to send it to).
// Events: onRinging({ ringing, quiet, test }), onToken({ token }), onSms({}) when the SMS queue changed or the network
// came back (JS reads getSmsAlerts and sends queued acknowledgements).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ToyamAlarmModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  private fun context(): Context? = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("ToyamAlarm")

    Events("onRinging", "onToken", "onSms")

    OnCreate { instance = this@ToyamAlarmModule }
    OnDestroy { if (instance === this@ToyamAlarmModule) instance = null }

    AsyncFunction("getToken") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      if (!firebaseReady(ctx)) return@AsyncFunction promise.resolve(null)
      try {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
          val token = if (task.isSuccessful) task.result else null
          if (token != null) AlarmStore.get(ctx).fcmToken = token
          promise.resolve(token)
        }
      } catch (e: Exception) {
        promise.resolve(null)
      }
    }

    AsyncFunction("setCredential") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_ALARM_CONTEXT", "No Android context", null)
      val deviceId = config["deviceId"] as? String
      val secret = config["secret"] as? String
      val url = config["url"] as? String
      val anonKey = config["anonKey"] as? String
      if (deviceId.isNullOrBlank() || secret.isNullOrBlank() || url.isNullOrBlank() || anonKey.isNullOrBlank()) {
        promise.reject("ERR_ALARM_CONFIG", "deviceId, secret, url and anonKey are required", null)
        return@AsyncFunction
      }
      worker(promise) {
        AlarmStore.get(ctx).setCredential(
          deviceId, secret, url, anonKey, config["token"] as? String, config["profileId"] as? String,
        )
        promise.resolve(null)
      }
    }

    AsyncFunction("getCredential") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      worker(promise) {
        val store = AlarmStore.get(ctx)
        val device = store.deviceId
        if (device == null || store.credential() == null) promise.resolve(null)
        else promise.resolve(
          mapOf(
            "deviceId" to device,
            "profileId" to store.profileId,
            "registeredToken" to store.registeredToken,
            "refused" to store.refused,
          )
        )
      }
    }

    AsyncFunction("clearCredential") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      worker(promise) {
        AlarmStore.get(ctx).clearCredential()
        SmsAlerts.clear(ctx)
        AlarmService.stopAll(ctx)
        promise.resolve(null)
      }
    }

    AsyncFunction("getSetup") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_ALARM_CONTEXT", "No Android context", null)
      worker(promise) { promise.resolve(setup(ctx)) }
    }

    AsyncFunction("openSettings") { kind: String, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(false)
      promise.resolve(openSettings(ctx, kind))
    }

    AsyncFunction("testRing") { seconds: Int, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_ALARM_CONTEXT", "No Android context", null)
      try {
        AlarmService.start(ctx, AlarmService.testIntent(ctx, seconds.toLong().coerceIn(1L, 15L)))
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("ERR_ALARM_START", e.message ?: e.javaClass.simpleName, e)
      }
    }

    AsyncFunction("ring") { payload: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_ALARM_CONTEXT", "No Android context", null)
      val p = SosPayload.fromMap(payload)
      if (p == null) {
        promise.reject("ERR_ALARM_PAYLOAD", "sos_id must be a uuid", null)
        return@AsyncFunction
      }
      if (AlarmStore.get(ctx).isAcknowledged(p.sosId)) return@AsyncFunction promise.resolve(null)
      try {
        AlarmService.start(ctx, AlarmService.ringIntent(ctx, p, confirmed = true))
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("ERR_ALARM_START", e.message ?: e.javaClass.simpleName, e)
      }
    }

    AsyncFunction("acknowledged") { ids: List<String>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      AlarmService.stopIds(ctx, ids)
      promise.resolve(null)
    }

    AsyncFunction("getRinging") { promise: Promise ->
      promise.resolve(ringingState())
    }

    AsyncFunction("setCanAcknowledge") { can: Boolean, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      val store = AlarmStore.get(ctx)
      if (store.canAcknowledge != can) {
        store.canAcknowledge = can
        AlarmService.refreshNotification()
      }
      promise.resolve(null)
    }

    AsyncFunction("checkAckToken") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(false)
      val id = (config["id"] as? String)?.lowercase() ?: ""
      promise.resolve(AlarmStore.get(ctx).checkAckToken(id, config["token"] as? String ?: ""))
    }

    // ---------------------------------------------------------------- SOS by SMS (decision 11)

    AsyncFunction("setSmsSenders") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      val senders = (config["senders"] as? List<*>)?.mapNotNull { item ->
        (item as? Map<*, *>)?.entries?.associate { (k, v) -> k.toString() to v }
      } ?: emptyList()
      worker(promise) {
        SmsAlerts.setSenders(ctx, senders)
        promise.resolve(null)
      }
    }

    AsyncFunction("getSmsAlerts") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(emptyList<Any>())
      worker(promise) { promise.resolve(SmsAlerts.list(ctx).map { it.toMap() }) }
    }

    AsyncFunction("flushSms") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(emptyList<Any>())
      worker(promise) {
        SmsAlerts.forwardPending(ctx)
        promise.resolve(SmsAlerts.list(ctx).map { it.toMap() })
      }
    }

    AsyncFunction("forwardSms") { shortId: String, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(mapOf("ok" to false))
      worker(promise) {
        SmsAlerts.forwardPending(ctx, 15_000, only = shortId)
        val e = SmsAlerts.get(ctx, shortId)
        promise.resolve(
          if (e == null) mapOf("ok" to false)
          else mapOf("ok" to (e.forwardedMs != null), "sosId" to e.sosId, "outcome" to e.outcome, "acknowledged" to e.acknowledged)
        )
      }
    }

    AsyncFunction("acknowledgeSmsOffline") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      val shortId = config["shortId"] as? String ?: return@AsyncFunction promise.resolve(null)
      worker(promise) { promise.resolve(SmsAlerts.acknowledgeOffline(ctx, shortId, config["note"] as? String)?.toMap()) }
    }

    AsyncFunction("smsAckSent") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.resolve(null)
      val shortId = config["shortId"] as? String ?: return@AsyncFunction promise.resolve(null)
      worker(promise) {
        SmsAlerts.ackSent(ctx, shortId, config["acknowledged"] == true)
        promise.resolve(null)
      }
    }

    AsyncFunction("setShowOverLockScreen") { on: Boolean, promise: Promise ->
      AlarmLockScreen.screenOpen = on
      AlarmLockScreen.update()
      promise.resolve(null)
    }
  }

  // ------------------------------------------------------------------ helpers

  private fun firebaseReady(ctx: Context): Boolean =
    runCatching { FirebaseApp.getApps(ctx).isNotEmpty() }.getOrDefault(false)

  private fun ringingState(): Map<String, Any> = mapOf(
    "ringing" to AlarmService.openIds(),
    "quiet" to AlarmService.quietIds(),
    "test" to AlarmService.testing(),
  )

  private fun setup(ctx: Context): Map<String, Any> {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val notifications = nm?.areNotificationsEnabled() ?: false
    val channel = AlarmNotifications.channelImportance(ctx) >= NotificationManager.IMPORTANCE_HIGH
    val fullScreen = if (Build.VERSION.SDK_INT >= 34) nm?.canUseFullScreenIntent() ?: false else true
    val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val battery = pm?.isIgnoringBatteryOptimizations(ctx.packageName) ?: false
    val sms = ctx.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
    return mapOf(
      "sms" to sms,
      "telephony" to hasTelephony(ctx),
      "smsSenders" to SmsAlerts.sendersCount(ctx),
      "notifications" to notifications,
      "channel" to channel,
      "fullScreen" to fullScreen,
      "battery" to battery,
      "online" to online(ctx),
      "firebase" to firebaseReady(ctx),
      "sdk" to Build.VERSION.SDK_INT,
    )
  }

  /** the phone can receive SMS (a SIM slot; false on a Wi-Fi-only tablet) */
  private fun hasTelephony(ctx: Context): Boolean = runCatching {
    val pm = ctx.packageManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY_MESSAGING)
    else pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
  }.getOrDefault(true)

  private fun online(ctx: Context): Boolean {
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
    val caps = cm.getNetworkCapabilities(cm.activeNetwork ?: return false) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
  }

  private fun openSettings(ctx: Context, kind: String): Boolean {
    val pkg = ctx.packageName
    val appDetails = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
    val intent = when (kind) {
      "notifications" ->
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
        } else appDetails
      "channel" ->
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          AlarmNotifications.ensureChannel(ctx)
          Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
            .putExtra(Settings.EXTRA_CHANNEL_ID, AlarmNotifications.CHANNEL)
        } else appDetails
      "full_screen" ->
        if (Build.VERSION.SDK_INT >= 34) {
          Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$pkg"))
        } else appDetails
      // Samsung / Xiaomi: App info → Battery → Unrestricted (no REQUEST_IGNORE_BATTERY_OPTIMIZATIONS permission)
      else -> appDetails
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      ctx.startActivity(intent)
      true
    } catch (e: Exception) {
      runCatching { ctx.startActivity(appDetails.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    }
  }

  /** Disk and network work off the JS / main threads. A throw before the promise settled rejects it. */
  private fun worker(promise: Promise, block: () -> Unit) {
    Thread({
      try {
        block()
      } catch (e: Throwable) {
        runCatching { promise.reject("ERR_ALARM", e.message ?: e.javaClass.simpleName, e) }
      }
    }, "toyam-alarm-js").start()
  }

  /** Called by AlarmService (any thread) when the set of ringing SOS changes. */
  fun emitRinging() {
    val state = ringingState()
    main.post { runCatching { sendEvent("onRinging", state) } }
  }

  /** SMS queue changed or the network came back (any thread). */
  fun emitSms() {
    main.post { runCatching { sendEvent("onSms", emptyMap<String, Any>()) } }
  }

  fun emitToken(token: String) {
    main.post { runCatching { sendEvent("onToken", mapOf("token" to token)) } }
  }

  companion object {
    /** The live module, so the services can push events to JS. Null when JS is not loaded. */
    @Volatile
    var instance: ToyamAlarmModule? = null
  }
}
