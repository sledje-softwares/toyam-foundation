// D89 point builder (docs/25 "Point format"; the same rules are pinned in JS by src/trail/point.ts + trail.test.ts):
//   { client_point_id (uuid v4), kind, recorded_at (device time with offset, "2026-12-11T10:40:02.123+05:30"),
//     lat, lon, accuracy_m, mocked  — only on `fix` —, battery_pct (optional, every point) }
// Event points (duty_start / duty_resumed / location_on / …) stay location-free: a fix that comes at once is recorded
// as its own `fix` point.
//
// Also the live phone state the service and the module read (permission, location services).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamtrail

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

internal object TrailPoints {
  /** `XXX` gives "+05:30" (and "Z" for UTC, which the server accepts too). Not thread-safe: one per call. */
  fun iso(ms: Long): String =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).apply { timeZone = TimeZone.getDefault() }.format(Date(ms))

  fun battery(ctx: Context): Int? = runCatching {
    val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
    bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
  }.getOrNull()

  /** An event point (no location fields). */
  fun event(ctx: Context, kind: String, ms: Long): JSONObject = JSONObject().apply {
    put("client_point_id", UUID.randomUUID().toString())
    put("kind", kind)
    put("recorded_at", iso(ms))
    battery(ctx)?.let { put("battery_pct", it) }
  }

  private val END_REASONS = setOf("work_finished", "no_signal", "other", "signed_out")

  /**
   * The duty_end point, with the FE's reason when there is one (asked when duty is ended during a location problem;
   * signed_out on sign-out). An unknown reason is dropped; the note is trimmed and cut to 200 characters.
   */
  fun dutyEnd(ctx: Context, ms: Long, reason: String?, note: String?): JSONObject = event(ctx, "duty_end", ms).apply {
    if (reason != null && reason in END_REASONS) {
      put("end_reason", reason)
      note?.trim()?.take(200)?.takeIf { it.isNotEmpty() }?.let { put("end_note", it) }
    }
  }

  /** A `fix` point from the fused provider; recorded_at = the fix time. Null when the coordinates are unusable. */
  fun fix(ctx: Context, loc: Location): JSONObject? {
    val lat = loc.latitude
    val lon = loc.longitude
    if (lat.isNaN() || lon.isNaN() || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
    val time = if (loc.time > 0) loc.time else System.currentTimeMillis()
    return JSONObject().apply {
      put("client_point_id", UUID.randomUUID().toString())
      put("kind", "fix")
      put("recorded_at", iso(time))
      put("lat", lat)
      put("lon", lon)
      if (loc.hasAccuracy()) put("accuracy_m", loc.accuracy.toDouble())
      put("mocked", isMock(loc))
      battery(ctx)?.let { put("battery_pct", it) }
    }
  }

  fun fixTime(loc: Location): Long = if (loc.time > 0) loc.time else System.currentTimeMillis()

  /** "Fake location" apps: the platform's own flag (Android 12+ isMock, older isFromMockProvider). */
  private fun isMock(loc: Location): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) loc.isMock
    else @Suppress("DEPRECATION") loc.isFromMockProvider

  // ------------------------------------------------------------------ live phone state

  /** While-in-use location permission (fine or coarse). Background location stays blocked (docs/25). */
  fun hasPermission(ctx: Context): Boolean =
    ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
      ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

  fun locationEnabled(ctx: Context): Boolean = runCatching {
    val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) lm.isLocationEnabled
    else lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
  }.getOrDefault(true)

  /** The status map JS reads (src/trail/status.ts parseStatus). Times as Double (JS numbers). */
  fun status(ctx: Context): Map<String, Any?> {
    val store = TrailStore.get(ctx)
    return mapOf(
      "onDuty" to store.onDuty,
      "running" to TrailService.running,
      "since" to store.since?.toDouble(),
      "lastKind" to store.lastKind,
      "lastPointAt" to store.lastPointAt?.toDouble(),
      "lastFixAt" to store.lastFixAt?.toDouble(),
      "lastSentAt" to store.lastSentAt?.toDouble(),
      "queued" to store.queued(),
      "locationEnabled" to locationEnabled(ctx),
      "permission" to if (hasPermission(ctx)) "granted" else "denied",
      "noFixStreak" to store.noFixStreak,
      "stoppedReason" to store.stoppedReason,
    )
  }
}
