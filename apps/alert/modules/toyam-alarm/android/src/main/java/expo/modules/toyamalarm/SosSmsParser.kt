// Kotlin port of the server's SOS SMS parser (supabase/functions/_shared/sos/sms.ts parseSosSms /
// normaliseIndianPhone), so this phone can ring and show the location of an SOS SMS with no internet (decision 11).
// The same rules, line for line, are in JS src/sms/sosSms.ts, whose tests run the server parser on the same examples
// (src/sms/sosSms.test.ts): change all three together.
//
//   TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z
//             short id  lat,lon (or nofix) accuracy m, battery %, fix time UTC HHMM + Z
//
// Tolerant: any case, extra spaces, "lat, lon" with a space, parts missing or in another order after the short id.
// Text that starts with TOYAM SOS always counts as an SOS (without a location when the rest does not parse).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

internal object SosSmsParser {
  data class Parsed(
    val isSos: Boolean,
    /** 8 lower-case hex, or null */
    val shortId: String?,
    val noFix: Boolean,
    val lat: Double?,
    val lon: Double?,
    val accuracyM: Double?,
    val batteryPct: Int?,
    /** fix time (from t<HHMM>Z) or the receive time, epoch ms; null without a location */
    val recordedAtMs: Long?,
  ) {
    val hasLocation: Boolean get() = lat != null && lon != null
  }

  private val NOT_SOS = Parsed(false, null, false, null, null, null, null, null)
  private val SPACES = Regex("\\s+")
  private val PREFIX = Regex("^toyam sos(?: |$)", RegexOption.IGNORE_CASE)
  private val COMMA = Regex("\\s*,\\s*")
  private val SHORT = Regex("^[0-9a-f]{8}$")
  private val LATLON = Regex("^(-?\\d{1,3}(?:\\.\\d+)?),(-?\\d{1,3}(?:\\.\\d+)?)$")
  private val ACC = Regex("^a(\\d{1,6}(?:\\.\\d+)?)m?$")
  private val BAT = Regex("^b(\\d{1,3})%?$")
  private val TIME = Regex("^t(\\d{2})(\\d{2})z?$")

  /** Same test as the server: after collapsing spaces and trimming, the text starts with "TOYAM SOS" (any case). */
  fun isSos(text: String?): Boolean = text != null && PREFIX.containsMatchIn(text.replace(SPACES, " ").trim())

  /** The most recent HH:MM UTC at or before receivedAt (10 minutes of clock skew allowed), within 24 h. */
  fun resolveFixTime(hh: Int, mm: Int, receivedAtMs: Long): Long {
    val c = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US).apply {
      timeInMillis = receivedAtMs
      set(Calendar.HOUR_OF_DAY, hh)
      set(Calendar.MINUTE, mm)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
    var t = c.timeInMillis
    if (t > receivedAtMs + 10 * 60_000L) t -= 24 * 3_600_000L
    return t
  }

  fun parse(text: String?, receivedAtMs: Long): Parsed {
    if (text == null) return NOT_SOS
    val t = text.replace(SPACES, " ").trim()
    if (!PREFIX.containsMatchIn(t)) return NOT_SOS
    val tokens = t.substring("toyam sos".length).replace(COMMA, ",").split(" ")
      .filter { it.isNotEmpty() }.map { it.lowercase(Locale.US) }.toMutableList()
    var shortId: String? = null
    if (tokens.isNotEmpty() && SHORT.matches(tokens[0])) shortId = tokens.removeAt(0)

    var noFix = false
    var lat: Double? = null
    var lon: Double? = null
    var accuracy: Double? = null
    var battery: Int? = null
    var fixAt: Long? = null
    for (tok in tokens) {
      if (tok == "nofix") {
        noFix = true
        continue
      }
      val ll = if (lat == null) LATLON.matchEntire(tok) else null
      if (ll != null) {
        val a = ll.groupValues[1].toDouble()
        val b = ll.groupValues[2].toDouble()
        if (a >= -90 && a <= 90 && b >= -180 && b <= 180) {
          lat = a
          lon = b
        }
        continue
      }
      val acc = ACC.matchEntire(tok)
      if (acc != null) {
        accuracy = acc.groupValues[1].toDouble()
        continue
      }
      val bat = BAT.matchEntire(tok)
      if (bat != null) {
        val n = bat.groupValues[1].toInt()
        if (n <= 100) battery = n
        continue
      }
      val tm = TIME.matchEntire(tok)
      if (tm != null) {
        val hh = tm.groupValues[1].toInt()
        val mm = tm.groupValues[2].toInt()
        if (hh <= 23 && mm <= 59) fixAt = resolveFixTime(hh, mm, receivedAtMs)
      }
    }
    val located = !noFix && lat != null && lon != null
    return Parsed(
      isSos = true,
      shortId = shortId,
      noFix = noFix,
      lat = if (located) lat else null,
      lon = if (located) lon else null,
      accuracyM = if (located) accuracy else null,
      batteryPct = battery,
      recordedAtMs = if (located) (fixAt ?: receivedAtMs) else null,
    )
  }

  /**
   * E.164 of a phone number, or null. Same rules as the server (normaliseIndianPhone / private.phone_e164): spaces,
   * dashes, dots and brackets removed; "+…" / "00…" international; 10 digits (optionally after a leading 0) or
   * 91 + 10 digits -> +91.
   */
  fun normalisePhone(phone: String?): String? {
    if (phone == null) return null
    val s = phone.replace(Regex("[\\s().-]"), "")
    return when {
      Regex("^\\+[1-9]\\d{7,14}$").matches(s) -> s
      Regex("^00[1-9]\\d{7,14}$").matches(s) -> "+" + s.substring(2)
      Regex("^0[1-9]\\d{9}$").matches(s) -> "+91" + s.substring(1)
      Regex("^[1-9]\\d{9}$").matches(s) -> "+91$s"
      Regex("^91[1-9]\\d{9}$").matches(s) -> "+$s"
      else -> null
    }
  }

  /**
   * The local short id of an SMS: the one in the body, or (body without one) the first 8 hex of
   * SHA-256("<normalised from>|<body>|<received minute>") so the same SMS gets the same ring id. Same rule as JS
   * src/sms/sosSms.ts localShortId.
   */
  fun localShortId(p: Parsed, from: String, body: String, receivedAtMs: Long): String {
    p.shortId?.let { return it }
    val minute = (receivedAtMs / 60_000L) * 60_000L
    val sender = normalisePhone(from) ?: from.trim()
    val digest = MessageDigest.getInstance("SHA-256").digest("$sender|$body|$minute".toByteArray(Charsets.UTF_8))
    return digest.take(4).joinToString("") { "%02x".format(it.toInt() and 0xff) }
  }
}
