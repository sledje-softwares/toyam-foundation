// HTTP calls to the edge function alert-device (docs/26 "Edge functions"), with the stored device credential. No user
// JWT: works while the JS side is dead. Headers content-type + apikey (anon key), like the field app's trail sender.
//
//   POST {url}/functions/v1/alert-device
//     { action: "state", device_id, secret }            → open SOS ids (+ acknowledgement + latest location)
//     { action: "token", device_id, secret, fcm_token } → the server stores the new FCM token (onNewToken)
//     { action: "sms", device_id, secret, from, body, received_at }   (decision 11) an SOS SMS this phone received
//        → 200 { ok: true, outcome, duplicate, sos_id | null, acknowledged }; outcome "raised" | "joined" (sos_id set)
//          or "unknown_sender" | "ambiguous_sender" | "rate_limited" | "not_sos" (no sos_id: nothing raised). Two
//          phones forwarding the same SMS make one SOS on the server.
//
// Answer of "state" (supabase/functions/alert-device/README.md): 200 { ok: true, sos: [ { sos_id, fe_name, fe_phone,
// raised_at, received_at, acknowledged, acknowledged_at, acknowledged_by_name, ack_note,
// sms_short_id, client_short_id, latest: { lat, lon, accuracy_m, mocked, recorded_at, source } | null } ] } — every open
// SOS and every SOS acknowledged in the last 24 h. sms_short_id / client_short_id (8 hex) link a ring that started from
// an SMS ("sms:<short id>") to the server SOS. Rule: ring only ids listed with acknowledged = false; stop every other ringing id.
// An answer we cannot read changes nothing (the ring goes on).
// 401 device_unknown / 403 not_allowed = the credential is refused (signed out elsewhere, device finished, user
// deactivated): marked, the ring goes on (JS registers again at the next open).
//
// Blocking network IO: call from a worker thread only. The secret is never logged.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

internal object AlarmClient {
  class OpenSos(val payload: SosPayload)

  /** short id (8 hex) of a server SOS: sms_short_id and client_short_id each give one */
  class ShortLink(val shortId: String, val sosId: String, val acknowledged: Boolean)

  /** open = still ringing on the server; acknowledged = ids the server reports as acknowledged */
  class State(val open: List<OpenSos>, val acknowledged: Set<String>, val links: List<ShortLink> = emptyList())

  /** Answer of action "sms" */
  class SmsAnswer(val outcome: String, val sosId: String?, val acknowledged: Boolean)

  sealed class Result<out T> {
    class Ok<T>(val value: T) : Result<T>()
    /** 401 / 403 */
    object Refused : Result<Nothing>()
    /** network error, 5xx, 429, an answer we cannot read */
    object Failed : Result<Nothing>()
  }

  fun state(cred: AlarmStore.Credential): Result<State> {
    val body = JSONObject()
      .put("action", "state")
      .put("device_id", cred.deviceId)
      .put("secret", cred.secret)
    val (code, text) = post(cred, body)
    return when {
      code == 401 || code == 403 -> Result.Refused
      code != null && code in 200..299 -> parseState(text)?.let { Result.Ok(it) } ?: Result.Failed
      else -> Result.Failed
    }
  }

  fun token(cred: AlarmStore.Credential, token: String): Result<Unit> {
    val body = JSONObject()
      .put("action", "token")
      .put("device_id", cred.deviceId)
      .put("secret", cred.secret)
      .put("fcm_token", token)
    val (code, _) = post(cred, body)
    return when {
      code == 401 || code == 403 -> Result.Refused
      code != null && code in 200..299 -> Result.Ok(Unit)
      else -> Result.Failed
    }
  }

  /** Forward an SOS SMS (decision 11). `receivedAtMs` = the SMS time (SmsMessage timestamp), sent as epoch ms. */
  fun sms(cred: AlarmStore.Credential, from: String, body: String, receivedAtMs: Long, timeoutMs: Int = 15_000): Result<SmsAnswer> {
    val json = JSONObject()
      .put("action", "sms")
      .put("device_id", cred.deviceId)
      .put("secret", cred.secret)
      .put("from", from.take(64))
      .put("body", body.take(1600))
      .put("received_at", receivedAtMs)
    val (code, text) = post(cred, json, timeoutMs)
    return when {
      code == 401 || code == 403 -> Result.Refused
      code != null && code in 200..299 -> runCatching {
        val o = JSONObject(text ?: "")
        val id = if (o.isNull("sos_id")) null else o.optString("sos_id").lowercase().ifEmpty { null }
        Result.Ok(SmsAnswer(o.optString("outcome", "unknown"), id, o.optBoolean("acknowledged", false)))
      }.getOrDefault(Result.Failed)
      // 400: the server cannot read it, sending it again will not help
      code == 400 || code == 413 -> Result.Ok(SmsAnswer("invalid", null, false))
      else -> Result.Failed
    }
  }

  private val SHORT = Regex("^[0-9a-f]{8}$")

  private val ARRAY_KEYS = listOf("sos", "open", "open_sos", "alerts")

  fun parseState(text: String?): State? {
    val raw = text?.trim() ?: return null
    val arr: JSONArray = runCatching {
      if (raw.startsWith("[")) JSONArray(raw)
      else {
        val o = JSONObject(raw)
        ARRAY_KEYS.firstNotNullOfOrNull { k -> o.optJSONArray(k) }
      }
    }.getOrNull() ?: return null
    val open = mutableListOf<OpenSos>()
    val acked = mutableSetOf<String>()
    val links = mutableListOf<ShortLink>()
    for (i in 0 until arr.length()) {
      val item = arr.optJSONObject(i) ?: continue
      val id = (item.optString("sos_id").ifEmpty { item.optString("id") }).lowercase()
      if (id.isEmpty()) continue
      val ackAt = if (item.isNull("acknowledged_at")) null else item.optString("acknowledged_at").ifEmpty { null }
      val isAcked = ackAt != null || item.optBoolean("acknowledged", false)
      for (k in listOf("sms_short_id", "client_short_id")) {
        val short = if (item.isNull(k)) "" else item.optString(k).lowercase()
        if (SHORT.matches(short)) links.add(ShortLink(short, id, isAcked))
      }
      if (isAcked) {
        acked.add(id)
        continue
      }
      val loc = item.optJSONObject("latest")
      val map = mutableMapOf<String, Any?>(
        "sos_id" to id,
        "fe_name" to item.optString("fe_name").ifEmpty { item.optString("full_name") },
        "raised_at" to item.optString("raised_at"),
      )
      val src = loc ?: item
      if (src.has("lat")) map["lat"] = src.optDouble("lat")
      if (src.has("lon")) map["lon"] = src.optDouble("lon")
      if (src.has("accuracy_m")) map["accuracy_m"] = src.optDouble("accuracy_m")
      SosPayload.fromMap(map)?.let { open.add(OpenSos(it)) }
    }
    return State(open, acked, links)
  }

  /** (HTTP status or null on a network error, body text) */
  private fun post(cred: AlarmStore.Credential, body: JSONObject, readTimeoutMs: Int = 15_000): Pair<Int?, String?> {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL("${cred.url}/functions/v1/alert-device").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = minOf(10_000, readTimeoutMs)
        readTimeout = readTimeoutMs
        doOutput = true
        useCaches = false
        setRequestProperty("content-type", "application/json")
        setRequestProperty("apikey", cred.anonKey)
      }
      val bytes = body.toString().toByteArray(Charsets.UTF_8)
      conn.setFixedLengthStreamingMode(bytes.size)
      conn.outputStream.use { it.write(bytes) }
      val code = conn.responseCode
      val stream = if (code >= 400) conn.errorStream else conn.inputStream
      val text = stream?.use { s ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
          val n = s.read(buf)
          if (n < 0) break
          total += n
          if (total > MAX_ANSWER_BYTES) break
          out.write(buf, 0, n)
        }
        out.toString("UTF-8")
      }
      code to text
    } catch (e: Exception) {
      null to null
    } finally {
      conn?.disconnect()
    }
  }

  private const val MAX_ANSWER_BYTES = 256 * 1024
}
