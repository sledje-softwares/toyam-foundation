// D89 FE location trail while on duty (docs/25-fe-location-trail.md "Phone (field app)"). JS: src/trail/native.ts;
// decisions about what to show (card, alert, restart at app open) are pure TypeScript in src/trail/status.ts (tested).
// This module starts / ends the foreground service TrailService and reads its status.
//
// startDuty(config) -> status
//   config: { url, anonKey, deviceId, secret, alertUrl?, resumed? }. Stores the config and the device credential
//   (secret encrypted with the Android Keystore), then starts TrailService in the foreground. resumed = true: the app
//   restarts a duty that is on but whose service is gone (records duty_resumed instead of duty_start). The location
//   permission must already be granted (rejects ERR_PERMISSION) and the app must be visible (Android allows a location
//   foreground service with the while-in-use permission only then).
// endDuty(reason, note) -> null Records duty_end, sends what is queued, stops the service. Works also when the service is not
//                          running (records duty_end and sends from a worker thread).
// getStatus() -> status   { onDuty, running, since, lastKind, lastPointAt, lastFixAt, lastSentAt, queued,
//                          locationEnabled, permission, noFixStreak, stoppedReason }; times as epoch ms.
// requestFixNow() -> { kind }  "fix" | "no_fix" | "location_off" | "permission_off" | "off_duty" (service not running).
// flush() -> status       Send the queue now from a worker thread (app open with points left, no service running).
// Event onStatus(status) on every change the service makes.
//
// D90 SOS (docs/26-sos.md; SosSender.kt, SosSms.kt, SosStore.kt, SosNotifications.kt; JS src/sos/native.ts):
// configureSos({ smsNumbers, smsNumber, openUrl? }) -> sos status   SOS SMS numbers (≤ 2 from sos_sms_numbers(), decision
//                          11; smsNumber = EXPO_PUBLIC_SOS_SMS_NUMBER, used only when smsNumbers is empty; none = SMS off)
//                          and the deep link of the "SOS" notification (toyamfield://sos). Stored natively.
// sendSos({ source }) -> sos status   On duty only (else rejects ERR_SOS_OFF_DUTY: JS sends with the user's JWT).
//                          Same path as the notification's Send SOS; a second call while one is open adds a fresh fix.
// getSosStatus() -> sos status   { exists, clientSosId, sosId, source, raisedAt, confirmedAt, acknowledgedAt (server
//                          text), acknowledgedByName, ackNote, smsCount, smsSentAt, smsInFlight, smsBackup, lastFixAt,
//                          pending, blocked }; also resumes sending an SOS left open when the process died.
// sendSosSms({ number, body }) -> { result }   One SMS (off-duty JS path): "sent" | "failed" | "no_permission" |
//                          "unavailable".
// Event onSos(sos status) on every SOS change.
//
// NOT COMPILED OR RUN HERE (no Android build in this session), like modules/toyam-recorder. See README.
package expo.modules.toyamtrail

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ToyamTrailModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  private fun context(): Context? = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("ToyamTrail")

    Events("onStatus", "onSos")

    OnCreate { instance = this@ToyamTrailModule }
    OnDestroy { if (instance === this@ToyamTrailModule) instance = null }

    AsyncFunction("getStatus") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      worker(promise) { promise.resolve(TrailPoints.status(ctx)) }
    }

    AsyncFunction("startDuty") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      val url = config["url"] as? String
      val anonKey = config["anonKey"] as? String
      val deviceId = config["deviceId"] as? String
      val secret = config["secret"] as? String
      if (url.isNullOrBlank() || anonKey.isNullOrBlank() || deviceId.isNullOrBlank() || secret.isNullOrBlank()) {
        promise.reject("ERR_TRAIL_CONFIG", "url, anonKey, deviceId and secret are required", null)
        return@AsyncFunction
      }
      if (!TrailPoints.hasPermission(ctx)) {
        promise.reject("ERR_PERMISSION", "Location permission is not granted", null)
        return@AsyncFunction
      }
      val resumed = config["resumed"] == true
      worker {
        try {
          val store = TrailStore.get(ctx)
          store.setConfig(url, anonKey, config["alertUrl"] as? String)
          store.putCreds(deviceId, secret)
          store.deviceId = deviceId
          store.stoppedReason = null
          if (!resumed && !TrailService.running) {
            // the answer below already says "on duty" (the service records duty_start and resets `since` itself;
            // failStart() turns this back off if Android refuses the service)
            store.onDuty = true
            store.since = System.currentTimeMillis()
          }
          val intent = Intent(ctx, TrailService::class.java).apply {
            action = if (resumed) TrailService.ACTION_RESUME else TrailService.ACTION_START
          }
          main.post {
            try {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent) else ctx.startService(intent)
              promise.resolve(TrailPoints.status(ctx))
            } catch (e: Throwable) {
              if (!resumed && !TrailService.running) TrailStore.get(ctx).onDuty = false
              promise.reject("ERR_TRAIL_START", e.message ?: e.javaClass.simpleName, e)
            }
          }
        } catch (e: Throwable) {
          promise.reject("ERR_TRAIL_START", e.message ?: e.javaClass.simpleName, e)
        }
      }
    }

    AsyncFunction("endDuty") { reason: String?, note: String?, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      val svc = TrailService.instance
      if (svc != null) {
        svc.requestEnd(reason, note)
        promise.resolve(null)
        return@AsyncFunction
      }
      worker(promise) {
        val store = TrailStore.get(ctx)
        if (store.onDuty) {
          val now = System.currentTimeMillis()
          store.record("duty_end", now, TrailPoints.dutyEnd(ctx, now, reason, note))
          store.onDuty = false
        }
        TrailNotifications.cancelAll(ctx)
        emitStatus()
        promise.resolve(null)
        TrailSender.sendAll(ctx)
        emitStatus()
      }
    }

    AsyncFunction("requestFixNow") { promise: Promise ->
      val svc = TrailService.instance
      if (svc == null) {
        promise.resolve(mapOf("kind" to "off_duty"))
        return@AsyncFunction
      }
      svc.fixNow { kind -> promise.resolve(mapOf("kind" to kind)) }
    }

    // ---------------------------------------------------------------- D90 SOS

    AsyncFunction("configureSos") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      worker(promise) {
        val numbers = (config["smsNumbers"] as? List<*>)?.mapNotNull { it as? String }
        SosSender.configure(ctx, numbers, config["smsNumber"] as? String, config["openUrl"] as? String)
        promise.resolve(SosSender.status(ctx))
      }
    }

    AsyncFunction("sendSos") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      if (!TrailStore.get(ctx).onDuty) {
        promise.reject("ERR_SOS_OFF_DUTY", "Not on duty: send the SOS with the signed-in session", null)
        return@AsyncFunction
      }
      val source = if (config["source"] == "notification") "notification" else "app"
      SosSender.raise(ctx, source) { status -> promise.resolve(status) }
    }

    AsyncFunction("getSosStatus") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      worker(promise) {
        SosSender.resume(ctx)
        promise.resolve(SosSender.status(ctx))
      }
    }

    AsyncFunction("sendSosSms") { config: Map<String, Any?>, promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      val body = config["body"] as? String ?: ""
      SosSender.sendSmsFromJs(ctx, config["number"] as? String, body) { result -> promise.resolve(mapOf("result" to result)) }
    }

    AsyncFunction("flush") { promise: Promise ->
      val ctx = context() ?: return@AsyncFunction promise.reject("ERR_TRAIL_CONTEXT", "No Android context", null)
      worker(promise) {
        TrailSender.sendAll(ctx)
        promise.resolve(TrailPoints.status(ctx))
        emitStatus()
      }
    }
  }

  /** Disk and network work off the JS / main threads. A throw before the promise settled rejects it. */
  private fun worker(promise: Promise? = null, block: () -> Unit) {
    Thread({
      try {
        block()
      } catch (e: Throwable) {
        runCatching { promise?.reject("ERR_TRAIL", e.message ?: e.javaClass.simpleName, e) }
      }
    }, "toyam-trail-js").start()
  }

  /** D90: called by SosSender (any thread): pushes the SOS status to JS on the main thread. */
  fun emitSos() {
    val ctx = context() ?: return
    worker {
      val status = SosSender.status(ctx)
      main.post { runCatching { sendEvent("onSos", status) } }
    }
  }

  /** Called by the service / sender (any thread): pushes the current status to JS on the main thread. */
  fun emitStatus() {
    val ctx = context() ?: return
    worker {
      val status = TrailPoints.status(ctx)
      main.post { runCatching { sendEvent("onStatus", status) } }
    }
  }

  companion object {
    /** The live module, so the service can push status events to JS. Null when JS is not loaded. */
    @Volatile
    var instance: ToyamTrailModule? = null
  }
}
