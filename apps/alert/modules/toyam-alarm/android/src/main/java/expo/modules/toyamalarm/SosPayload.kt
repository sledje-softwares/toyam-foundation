// The FCM data message of an SOS (docs/26 "Edge functions" sos-dispatch): all values are strings.
//   type = "sos_ring" | "sos_stop", sos_id, fe_name, raised_at (ISO 8601), lat, lon, accuracy_m
// Enough to show the notification without network. The same rules are tested in JS (src/sos/payload.ts).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.os.Build
import org.json.JSONObject
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal data class SosPayload(
  val sosId: String,
  val feName: String?,
  val raisedAt: String?,
  val lat: Double?,
  val lon: Double?,
  val accuracyM: Double?,
) {
  /** new values win; a field missing in this message keeps the older value */
  fun mergedOver(old: SosPayload?): SosPayload = if (old == null) this else SosPayload(
    sosId,
    feName ?: old.feName,
    raisedAt ?: old.raisedAt,
    lat ?: old.lat,
    lon ?: old.lon,
    accuracyM ?: old.accuracyM,
  )

  fun toJson(): JSONObject = JSONObject().apply {
    feName?.let { put("fe_name", it) }
    raisedAt?.let { put("raised_at", it) }
    lat?.let { put("lat", it) }
    lon?.let { put("lon", it) }
    accuracyM?.let { put("accuracy_m", it) }
  }

  /** "Feroz Khan" or "Field operator" */
  fun name(): String = feName?.trim()?.takeIf { it.isNotEmpty() } ?: "Field operator"

  /** "10:41" in the phone's time zone, or null when raised_at cannot be read */
  fun raisedClock(): String? {
    val s = raisedAt ?: return null
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
    return runCatching {
      OffsetDateTime.parse(s).atZoneSameInstant(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
    }.getOrNull()
  }

  companion object {
    const val TYPE_RING = "sos_ring"
    const val TYPE_STOP = "sos_stop"

    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    private fun num(v: Any?): Double? = when (v) {
      is Number -> v.toDouble().takeIf { it.isFinite() }
      is String -> v.trim().toDoubleOrNull()?.takeIf { it.isFinite() }
      else -> null
    }

    private fun text(v: Any?, max: Int): String? = (v as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(max)

    /** null unless sos_id is a uuid; lat / lon kept only when both are valid coordinates */
    fun fromMap(data: Map<String, Any?>): SosPayload? {
      val id = (data["sos_id"] as? String)?.trim() ?: return null
      if (!UUID.matches(id)) return null
      var lat = num(data["lat"])
      var lon = num(data["lon"])
      if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) { lat = null; lon = null }
      val acc = num(data["accuracy_m"])?.takeIf { it >= 0 }
      return SosPayload(id.lowercase(), text(data["fe_name"], 120), text(data["raised_at"], 40), lat, lon, acc)
    }

    fun fromJson(sosId: String, o: JSONObject): SosPayload = SosPayload(
      sosId,
      o.optString("fe_name").takeIf { it.isNotEmpty() },
      o.optString("raised_at").takeIf { it.isNotEmpty() },
      if (o.has("lat")) o.optDouble("lat") else null,
      if (o.has("lon")) o.optDouble("lon") else null,
      if (o.has("accuracy_m")) o.optDouble("accuracy_m") else null,
    )
  }
}
