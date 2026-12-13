// D89 sender: POST {SUPABASE_URL}/functions/v1/location-trail with the device credential (docs/25 "Edge function
// location-trail"). Body { device_id, secret, points: [≤ 500, oldest first] }; headers content-type + apikey (anon key,
// like the field-drain calls in src/outbox/drainServer.ts; no Authorization). Answer 200 { accepted: [ids], rejected }:
// only accepted ids that were in this batch are removed. 401 / 403 → the credential is blocked (points kept), the caller
// stops the duty if it was the current one. Anything else (no network, 5xx, 429, odd answer) → keep everything, retry at
// the next tick / when the network comes back. The same rules are tested in JS (src/trail/point.ts sendOutcome).
// The secret is never logged.
//
// Blocking network IO: call from a worker thread only (TrailService's send executor, or the module's flush thread).
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamtrail

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.locks.ReentrantLock

internal object TrailSender {
  const val MAX_POINTS = 500
  /** safety cap per send round (500 × 20 = 10 000 points, ~3.5 days of ticks) */
  private const val MAX_REQUESTS = 20

  enum class Result {
    /** the queue is empty (or holds only points of blocked credentials) */
    EMPTY,
    /** some points stay (network / server trouble, or the round hit its cap) */
    RETRY,
    /** the server refused the current duty's credential: stop the duty */
    BLOCKED_UNAUTHORIZED,
    BLOCKED_FORBIDDEN,
  }

  private val lock = ReentrantLock()

  fun sendAll(ctx: Context): Result {
    // one send at a time (service ticks, network-back callback, module flush)
    if (!lock.tryLock()) return Result.RETRY
    try {
      val store = TrailStore.get(ctx)
      store.purgeOldBlocked(System.currentTimeMillis())
      val url = store.url
      val anonKey = store.anonKey
      if (url.isNullOrEmpty() || anonKey.isNullOrEmpty()) return if (store.queued() == 0) Result.EMPTY else Result.RETRY
      var requests = 0
      var blockedCurrent: Result? = null
      for (device in store.devicesWithPoints()) {
        val secret = store.secret(device)
        if (secret == null) {
          // no usable credential for these points (Keystore key lost, or never stored): keep them, stop retrying
          store.block(device)
          if (device == store.deviceId) blockedCurrent = Result.BLOCKED_UNAUTHORIZED
          continue
        }
        while (requests < MAX_REQUESTS) {
          val batch = store.batch(device, MAX_POINTS)
          if (batch.isEmpty()) break
          requests += 1
          val body = buildString {
            append("{\"device_id\":").append(JSONObject.quote(device))
            append(",\"secret\":").append(JSONObject.quote(secret))
            append(",\"points\":[")
            batch.forEachIndexed { i, (_, json) -> if (i > 0) append(','); append(json) }
            append("]}")
          }
          val (code, text) = post("$url/functions/v1/location-trail", anonKey, body)
          when {
            code == 401 || code == 403 -> {
              store.block(device)
              if (device == store.deviceId) {
                blockedCurrent = if (code == 401) Result.BLOCKED_UNAUTHORIZED else Result.BLOCKED_FORBIDDEN
              }
              break
            }
            code != null && code in 200..299 -> {
              val sent = batch.map { it.first }.toHashSet()
              val accepted = runCatching { JSONObject(text ?: "").getJSONArray("accepted") }.getOrNull()
                ?: return Result.RETRY
              val remove = (0 until accepted.length()).mapNotNull { accepted.optString(it, null) }.filter { it in sent }
              store.remove(remove)
              if (remove.isNotEmpty()) store.lastSentAt = System.currentTimeMillis()
              // nothing of ours accepted: do not loop on the same batch
              if (remove.isEmpty()) return Result.RETRY
              if (batch.size < MAX_POINTS) break
            }
            else -> return Result.RETRY
          }
        }
      }
      if (blockedCurrent != null) return blockedCurrent
      return if (store.queued() == 0) Result.EMPTY else Result.RETRY
    } catch (e: Throwable) {
      return Result.RETRY
    } finally {
      lock.unlock()
    }
  }

  /** (HTTP status or null on a network error, body text) */
  private fun post(endpoint: String, anonKey: String, body: String): Pair<Int?, String?> {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 15_000
        readTimeout = 30_000
        doOutput = true
        useCaches = false
        setRequestProperty("content-type", "application/json")
        setRequestProperty("apikey", anonKey)
      }
      val bytes = body.toByteArray(Charsets.UTF_8)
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
          if (total > 1_000_000) break // the answer is a list of ids; never read more than ~1 MB
          out.write(buf, 0, n)
        }
        out.toString("UTF-8")
      }
      code to text
    } catch (e: Throwable) {
      null to null
    } finally {
      conn?.disconnect()
    }
  }
}
