// Phone-side storage of the alarm (SharedPreferences "toyam_alarm"). Survives app kill and reboot, readable without JS
// (the FCM service and the ringing service run while the JS side may be dead).
//
//   - device credential from register_alert_device(): device_id + secret, plus the functions base URL and the anon key
//     (alert-device needs the apikey header). The secret is stored encrypted with an AES-GCM key kept in the Android
//     Keystore, exactly like apps/field/modules/toyam-trail TrailStore. It is never logged and never returned to JS.
//   - FCM token: the latest one Firebase gave us, and the one the server knows (registered / sent with "token");
//   - SOS ids known to be acknowledged (never ring again; pruned after 7 days);
//   - per SOS: the last time the server confirmed it open (FCM sos_ring or a poll), for the 30-minute sound cap, and
//     the last payload (FE name, raised_at, location) for the notification text, and the token of its "Acknowledge"
//     notification action (removed once acknowledged);
//   - whether the signed-in user may acknowledge (role, from JS): only decides if the action is shown, the server checks.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README.
package expo.modules.toyamalarm

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class AlarmStore private constructor(ctx: Context) {
  private val prefs: SharedPreferences = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // ------------------------------------------------------------------ credential

  class Credential(
    val deviceId: String,
    val secret: String,
    val url: String,
    val anonKey: String,
  )

  @Synchronized
  fun setCredential(deviceId: String, secret: String, url: String, anonKey: String, token: String?, profileId: String?) {
    prefs.edit()
      .putString("device_id", deviceId)
      .putString("secret_enc", encrypt(secret))
      .putString("url", url.trimEnd('/'))
      .putString("anon_key", anonKey)
      .putString("registered_token", token)
      .putString("profile_id", profileId)
      .putBoolean("refused", false)
      .apply()
  }

  @Synchronized
  fun clearCredential() {
    prefs.edit()
      .remove("device_id").remove("secret_enc").remove("url").remove("anon_key")
      .remove("registered_token").remove("profile_id").remove("refused").remove("can_ack").remove("ack_tokens")
      .apply()
  }

  /** null when signed out (or the Keystore key is gone: then the app registers again) */
  fun credential(): Credential? {
    val device = prefs.getString("device_id", null) ?: return null
    val enc = prefs.getString("secret_enc", null) ?: return null
    val url = prefs.getString("url", null) ?: return null
    val anon = prefs.getString("anon_key", null) ?: return null
    val secret = runCatching { decrypt(enc) }.getOrNull() ?: return null
    return Credential(device, secret, url, anon)
  }

  val deviceId: String? get() = prefs.getString("device_id", null)
  val profileId: String? get() = prefs.getString("profile_id", null)

  /** the FCM token the server has for this device */
  var registeredToken: String?
    get() = prefs.getString("registered_token", null)
    set(v) { prefs.edit().putString("registered_token", v).apply() }

  /** the latest token Firebase gave (onNewToken / getToken) */
  var fcmToken: String?
    get() = prefs.getString("fcm_token", null)
    set(v) { prefs.edit().putString("fcm_token", v).apply() }

  /** alert-device answered 401 / 403 for the stored credential: JS registers again at the next open */
  var refused: Boolean
    get() = prefs.getBoolean("refused", false)
    set(v) { prefs.edit().putBoolean("refused", v).apply() }

  /** orchestrator / admin signed in on this phone (JS setCanAcknowledge) */
  var canAcknowledge: Boolean
    get() = prefs.getBoolean("can_ack", false)
    set(v) { prefs.edit().putBoolean("can_ack", v).apply() }

  // ------------------------------------------------------------------ Acknowledge action tokens

  private fun ackTokensJson(): JSONObject =
    runCatching { JSONObject(prefs.getString("ack_tokens", "{}") ?: "{}") }.getOrDefault(JSONObject())

  /** random, one per SOS, the same for every update of its notification */
  @Synchronized
  fun ackToken(sosId: String): String {
    val all = ackTokensJson()
    all.optString(sosId).takeIf { it.isNotEmpty() }?.let { return it }
    val token = UUID.randomUUID().toString()
    all.put(sosId, token)
    prefs.edit().putString("ack_tokens", all.toString()).apply()
    return token
  }

  /** the link came from this phone's own notification action for this SOS */
  fun checkAckToken(sosId: String, token: String): Boolean = token.isNotEmpty() && ackTokensJson().optString(sosId) == token

  // ------------------------------------------------------------------ acknowledged ids

  private fun ackedJson(): JSONObject = runCatching { JSONObject(prefs.getString("acked", "{}") ?: "{}") }.getOrDefault(JSONObject())

  fun isAcknowledged(sosId: String): Boolean = ackedJson().has(sosId)

  @Synchronized
  fun markAcknowledged(ids: Collection<String>) {
    if (ids.isEmpty()) return
    val now = System.currentTimeMillis()
    val acked = ackedJson()
    ids.forEach { acked.put(it, now) }
    // prune after 7 days (an SOS id is never re-used; the server stops sending once acknowledged)
    val keys = acked.keys().asSequence().toList()
    keys.forEach { k -> if (now - acked.optLong(k, now) > KEEP_ACKED_MS) acked.remove(k) }
    val payloads = payloadsJson()
    val confirmed = confirmedJson()
    val tokens = ackTokensJson()
    ids.forEach { payloads.remove(it); confirmed.remove(it); tokens.remove(it) }
    prefs.edit()
      .putString("acked", acked.toString())
      .putString("payloads", payloads.toString())
      .putString("confirmed", confirmed.toString())
      .putString("ack_tokens", tokens.toString())
      .apply()
  }

  // ------------------------------------------------------------------ per-SOS state

  private fun payloadsJson(): JSONObject =
    runCatching { JSONObject(prefs.getString("payloads", "{}") ?: "{}") }.getOrDefault(JSONObject())

  private fun confirmedJson(): JSONObject =
    runCatching { JSONObject(prefs.getString("confirmed", "{}") ?: "{}") }.getOrDefault(JSONObject())

  @Synchronized
  fun savePayload(p: SosPayload) {
    val all = payloadsJson()
    val old = all.optJSONObject(p.sosId)?.let { SosPayload.fromJson(p.sosId, it) }
    all.put(p.sosId, p.mergedOver(old).toJson())
    prefs.edit().putString("payloads", all.toString()).apply()
  }

  fun payload(sosId: String): SosPayload? = payloadsJson().optJSONObject(sosId)?.let { SosPayload.fromJson(sosId, it) }

  /** the server says this SOS is open now (sos_ring push or a poll answer) */
  @Synchronized
  fun confirmOpen(sosId: String, atMs: Long = System.currentTimeMillis()) {
    val c = confirmedJson()
    c.put(sosId, atMs)
    prefs.edit().putString("confirmed", c.toString()).apply()
  }

  fun lastConfirmed(sosId: String): Long? = confirmedJson().optLong(sosId, -1L).takeIf { it >= 0 }

  // ------------------------------------------------------------------ Keystore (as TrailStore)

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return gen.generateKey()
  }

  private fun encrypt(plain: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
  }

  private fun decrypt(stored: String): String {
    val parts = stored.split(":", limit = 2)
    val iv = Base64.decode(parts[0], Base64.NO_WRAP)
    val ct = Base64.decode(parts[1], Base64.NO_WRAP)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
    return String(cipher.doFinal(ct), Charsets.UTF_8)
  }

  companion object {
    private const val PREFS = "toyam_alarm"
    private const val KEY_ALIAS = "toyam_alarm_device_secret"
    private const val KEEP_ACKED_MS = 7L * 24 * 60 * 60 * 1000

    @Volatile
    private var instance: AlarmStore? = null

    fun get(ctx: Context): AlarmStore =
      instance ?: synchronized(this) { instance ?: AlarmStore(ctx).also { instance = it } }
  }
}
