// The FCM data message of an SOS (docs/26 "Edge functions" sos-dispatch): all values are strings.
//   type = "sos_ring" | "sos_stop", sos_id, fe_name, raised_at (ISO 8601), lat, lon, accuracy_m
// Enough to show the notification without network. The same rules are tested in JS (src/sos/payload.ts).
//
// Decision 11 (SMS received by this phone, SmsAlerts.kt): the ring id is "sms:<short id>" (8 hex) until the server
// links it to its SOS id, and three more fields travel with it (never in a push):
//   sms_received_at  ISO time the SMS was received ("Received by SMS 10:41")
//   unknown_sender   "1" when the sender is not in the cached FE list ("Unknown sender · check before acting")
//   sms_from         the sender as the SMS gave it (the Call button when the FE is unknown)
// fromMap accepts an "sms:" id only when asked (allowSms): a push can never carry one.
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
  val smsReceivedAt: String? = null,
  val unknownSender: Boolean = false,
  val smsFrom: String? = null,
) {
  /** new values win; a field missing in this message keeps the older value */
  fun mergedOver(old: SosPayload?): SosPayload = if (old == null) this else SosPayload(
    sosId,
    feName ?: old.feName,
    raisedAt ?: old.raisedAt,
    lat ?: old.lat,
    lon ?: old.lon,
    accuracyM ?: old.accuracyM,
    smsReceivedAt ?: old.smsReceivedAt,
    // a server message (known FE) clears "unknown"; an SMS payload says it itself
    if (feName != null && !unknownSender) false else (unknownSender || old.unknownSender),
    smsFrom ?: old.smsFrom,
  )

  fun toJson(): JSONObject = JSONObject().apply {
    feName?.let { put("fe_name", it) }
    raisedAt?.let { put("raised_at", it) }
    lat?.let { put("lat", it) }
    lon?.let { put("lon", it) }
    accuracyM?.let { put("accuracy_m", it) }
    smsReceivedAt?.let { put("sms_received_at", it) }
    if (unknownSender) put("unknown_sender", "1")
    smsFrom?.let { put("sms_from", it) }
  }

  /** "Feroz Khan", "Unknown sender · check before acting" (SMS from a number not in the FE list) or "Field operator" */
  fun name(): String = when {
    unknownSender -> UNKNOWN_SENDER
    else -> feName?.trim()?.takeIf { it.isNotEmpty() } ?: "Field operator"
  }

  /** "10:41" in the phone's time zone, or null when raised_at cannot be read */
  fun raisedClock(): String? = clockOf(raisedAt)

  /** "10:41" of the SMS receive time, or null (not an SMS alert) */
  fun smsClock(): String? = clockOf(smsReceivedAt)

  val isSms: Boolean get() = isSmsId(sosId)

  companion object {
    const val TYPE_RING = "sos_ring"
    const val TYPE_STOP = "sos_stop"
    const val UNKNOWN_SENDER = "Unknown sender · check before acting"
    const val SMS_PREFIX = "sms:"

    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    private val SMS_ID = Regex("^sms:[0-9a-f]{8}$")

    fun isSmsId(id: String): Boolean = SMS_ID.matches(id)

    fun smsRingId(shortId: String): String = SMS_PREFIX + shortId.lowercase()

    private fun clockOf(s: String?): String? {
      if (s == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
      return runCatching {
        OffsetDateTime.parse(s).atZoneSameInstant(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
      }.getOrNull()
    }

    private fun num(v: Any?): Double? = when (v) {
      is Number -> v.toDouble().takeIf { it.isFinite() }
      is String -> v.trim().toDoubleOrNull()?.takeIf { it.isFinite() }
      else -> null
    }

    private fun text(v: Any?, max: Int): String? = (v as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(max)

    /**
     * null unless sos_id is a uuid (or, with allowSms, an "sms:<8 hex>" ring id); lat / lon kept only when both are
     * valid coordinates
     */
    fun fromMap(data: Map<String, Any?>, allowSms: Boolean = false): SosPayload? {
      val id = (data["sos_id"] as? String)?.trim()?.lowercase() ?: return null
      if (!UUID.matches(id) && !(allowSms && SMS_ID.matches(id))) return null
      var lat = num(data["lat"])
      var lon = num(data["lon"])
      if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) { lat = null; lon = null }
      val acc = num(data["accuracy_m"])?.takeIf { it >= 0 }
      return SosPayload(
        id, text(data["fe_name"], 120), text(data["raised_at"], 40), lat, lon, acc,
        text(data["sms_received_at"], 40), data["unknown_sender"] == "1" || data["unknown_sender"] == true,
        text(data["sms_from"], 64),
      )
    }

    fun fromJson(sosId: String, o: JSONObject): SosPayload = SosPayload(
      sosId,
      o.optString("fe_name").takeIf { it.isNotEmpty() },
      o.optString("raised_at").takeIf { it.isNotEmpty() },
      if (o.has("lat")) o.optDouble("lat") else null,
      if (o.has("lon")) o.optDouble("lon") else null,
      if (o.has("accuracy_m")) o.optDouble("accuracy_m") else null,
      o.optString("sms_received_at").takeIf { it.isNotEmpty() },
      o.optString("unknown_sender") == "1",
      o.optString("sms_from").takeIf { it.isNotEmpty() },
    )
  }
}
