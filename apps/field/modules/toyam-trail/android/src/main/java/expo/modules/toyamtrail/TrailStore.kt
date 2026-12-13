// D89 phone-side storage for the duty service: its own SQLite file (points queue + device credentials) and
// SharedPreferences (duty flags, last point / send times, config). Survives app kill and reboot; nothing here is shared
// with the JS outbox. The device secret is stored encrypted with an AES-GCM key kept in the Android Keystore (the same
// protection expo-secure-store gives the JS copy); it never appears in logs.
//
// Points are stored per device_id: a point is always sent with the credential of the duty it was recorded in (a
// different FE signing in on the same phone never sends another FE's points). A credential the server refused with
// 401 / 403 is marked blocked: its points are kept ("drop nothing") but not counted or retried; blocked points older
// than 31 days are deleted (the server would skip them anyway, docs/25 "older than 30 days").
//
// NOT COMPILED OR RUN HERE (no Android build in this session), like modules/toyam-recorder. See README.
package expo.modules.toyamtrail

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class TrailStore private constructor(ctx: Context) :
  SQLiteOpenHelper(ctx.applicationContext, DB_NAME, null, DB_VERSION) {

  private val prefs: SharedPreferences = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      "create table points (seq integer primary key autoincrement, id text not null unique, device_id text not null, " +
        "recorded_ms integer not null, json text not null)"
    )
    db.execSQL("create index points_device_time on points (device_id, recorded_ms, seq)")
    db.execSQL("create table creds (device_id text primary key, secret_enc text not null, blocked integer not null default 0)")
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // version 1 only
  }

  // ------------------------------------------------------------------ prefs

  var onDuty: Boolean
    get() = prefs.getBoolean("on_duty", false)
    set(v) { prefs.edit().putBoolean("on_duty", v).apply() }

  var since: Long?
    get() = prefs.getLong("since", -1L).takeIf { it >= 0 }
    set(v) { prefs.edit().apply { if (v == null) remove("since") else putLong("since", v) }.apply() }

  /** credential of the current / last duty (new points are stored under it) */
  var deviceId: String?
    get() = prefs.getString("device_id", null)
    set(v) { prefs.edit().putString("device_id", v).apply() }

  val url: String? get() = prefs.getString("url", null)
  val anonKey: String? get() = prefs.getString("anon_key", null)
  /** deep link the "Location is off" notification opens (JS: Linking.createURL('duty-alert')) */
  val alertUrl: String? get() = prefs.getString("alert_url", null)

  fun setConfig(url: String, anonKey: String, alertUrl: String?) {
    prefs.edit().putString("url", url.trimEnd('/')).putString("anon_key", anonKey).putString("alert_url", alertUrl).apply()
  }

  val lastKind: String? get() = prefs.getString("last_kind", null)
  val lastPointAt: Long? get() = prefs.getLong("last_point_at", -1L).takeIf { it >= 0 }
  val lastFixAt: Long? get() = prefs.getLong("last_fix_at", -1L).takeIf { it >= 0 }
  var lastSentAt: Long?
    get() = prefs.getLong("last_sent_at", -1L).takeIf { it >= 0 }
    set(v) { prefs.edit().putLong("last_sent_at", v ?: -1L).apply() }
  val noFixStreak: Int get() = prefs.getInt("no_fix_streak", 0)

  /** null | "unauthorized" | "forbidden" | "start_failed" */
  var stoppedReason: String?
    get() = prefs.getString("stopped_reason", null)
    set(v) { prefs.edit().putString("stopped_reason", v).apply() }

  /** last location-services state the service saw (PROVIDERS_CHANGED fires several times per switch) */
  var locationWasEnabled: Boolean
    get() = prefs.getBoolean("location_was_enabled", true)
    set(v) { prefs.edit().putBoolean("location_was_enabled", v).apply() }

  // ------------------------------------------------------------------ points

  /**
   * Store one point under the current credential and update the status fields. Returns false when there is no
   * credential yet (startDuty always sets one first).
   */
  @Synchronized
  fun record(kind: String, recordedMs: Long, point: JSONObject): Boolean {
    val device = deviceId ?: return false
    val id = point.getString("client_point_id")
    writableDatabase.insertWithOnConflict(
      "points", null,
      ContentValues().apply {
        put("id", id); put("device_id", device); put("recorded_ms", recordedMs); put("json", point.toString())
      },
      SQLiteDatabase.CONFLICT_IGNORE,
    )
    val e = prefs.edit().putString("last_kind", kind).putLong("last_point_at", recordedMs)
    when (kind) {
      "fix" -> e.putLong("last_fix_at", recordedMs).putInt("no_fix_streak", 0)
      "no_fix" -> e.putInt("no_fix_streak", noFixStreak + 1)
      "duty_start", "duty_end" -> e.putInt("no_fix_streak", 0)
    }
    e.apply()
    return true
  }

  /** points waiting to be sent (blocked credentials not counted) */
  fun queued(): Int = readableDatabase.rawQuery(
    "select count(*) from points p where not exists (select 1 from creds c where c.device_id = p.device_id and c.blocked = 1)",
    null,
  ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

  /** credentials with points to send, the one with the oldest point first */
  fun devicesWithPoints(): List<String> = readableDatabase.rawQuery(
    "select p.device_id, min(p.recorded_ms) m from points p " +
      "where not exists (select 1 from creds c where c.device_id = p.device_id and c.blocked = 1) " +
      "group by p.device_id order by m",
    null,
  ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }

  /** oldest first: (client_point_id, json) */
  fun batch(device: String, limit: Int): List<Pair<String, String>> = readableDatabase.rawQuery(
    "select id, json from points where device_id = ? order by recorded_ms, seq limit $limit",
    arrayOf(device),
  ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0) to c.getString(1)) } }

  @Synchronized
  fun remove(ids: Collection<String>) {
    if (ids.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      ids.chunked(400).forEach { chunk ->
        db.delete("points", "id in (${chunk.joinToString(",") { "?" }})", chunk.toTypedArray())
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  @Synchronized
  fun purgeOldBlocked(nowMs: Long) {
    writableDatabase.delete(
      "points",
      "recorded_ms < ? and device_id in (select device_id from creds where blocked = 1)",
      arrayOf((nowMs - BLOCKED_KEEP_MS).toString()),
    )
  }

  // ------------------------------------------------------------------ credentials

  /** Save (or replace) a credential; a credential given again by JS is no longer blocked. */
  @Synchronized
  fun putCreds(device: String, secret: String) {
    writableDatabase.insertWithOnConflict(
      "creds", null,
      ContentValues().apply { put("device_id", device); put("secret_enc", encrypt(secret)); put("blocked", 0) },
      SQLiteDatabase.CONFLICT_REPLACE,
    )
  }

  fun secret(device: String): String? = readableDatabase.rawQuery(
    "select secret_enc from creds where device_id = ? and blocked = 0", arrayOf(device),
  ).use { c -> if (c.moveToFirst()) runCatching { decrypt(c.getString(0)) }.getOrNull() else null }

  @Synchronized
  fun block(device: String) {
    // a credential we have no row for is blocked too (its points must not be retried forever). No UPSERT: Android
    // 7-10 ship SQLite < 3.24.
    val db = writableDatabase
    val changed = db.update("creds", ContentValues().apply { put("blocked", 1) }, "device_id = ?", arrayOf(device))
    if (changed == 0) {
      db.insertWithOnConflict(
        "creds", null,
        ContentValues().apply { put("device_id", device); put("secret_enc", ""); put("blocked", 1) },
        SQLiteDatabase.CONFLICT_IGNORE,
      )
    }
  }

  // ------------------------------------------------------------------ Keystore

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
    val (iv, ct) = stored.split(":", limit = 2).let { Base64.decode(it[0], Base64.NO_WRAP) to Base64.decode(it[1], Base64.NO_WRAP) }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
    return String(cipher.doFinal(ct), Charsets.UTF_8)
  }

  companion object {
    private const val DB_NAME = "toyam_trail.db"
    private const val DB_VERSION = 1
    private const val PREFS = "toyam_trail"
    private const val KEY_ALIAS = "toyam_trail_device_secret"
    private const val BLOCKED_KEEP_MS = 31L * 24 * 60 * 60 * 1000

    @Volatile
    private var instance: TrailStore? = null

    fun get(ctx: Context): TrailStore =
      instance ?: synchronized(this) { instance ?: TrailStore(ctx).also { instance = it } }
  }
}
