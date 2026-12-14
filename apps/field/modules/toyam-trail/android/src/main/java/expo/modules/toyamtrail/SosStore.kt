// D90 phone-side storage of the SOS (docs/26-sos.md "Notification bar" step 1): its own SQLite file `toyam_sos.db`
// (the trail's toyam_trail.db is left alone) and SharedPreferences "toyam_sos" (SOS number, deep link). Survives app
// kill and reboot: a queued SOS is sent again at the next app open / duty resume.
//
//   sos_outbox    one row per SOS raised on this phone (client_sos_id uuid v4, raised_at with offset, battery, state
//                 queued → confirmed → acknowledged, server id, acknowledgement, SMS tries)
//   sos_points    the locations of each SOS (json in the server's format), sent = 1 once the server answered 200
//   recent_fixes  the last trail fixes of the duty (≤ 2 h), copied when TrailService records a fix, because the trail
//                 queue deletes points once they are sent and the SOS attaches "already sent or not" fixes
//
// The device credential stays in TrailStore (Keystore-encrypted); the SOS is sent with the credential of the duty
// (device_id stored per row). No secret is written here.
//
// NOT COMPILED OR RUN HERE (no Android build in this session). See README "SOS (D90)".
package expo.modules.toyamtrail

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray

internal class SosStore private constructor(ctx: Context) :
  SQLiteOpenHelper(ctx.applicationContext, DB_NAME, null, DB_VERSION) {

  private val prefs: SharedPreferences = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** One SOS as stored. Times epoch ms (device clock); ackAtIso is the server's text. */
  data class Row(
    val clientSosId: String,
    val deviceId: String?,
    val source: String,
    val raisedMs: Long,
    val raisedAt: String,
    val battery: Int?,
    val sosId: String?,
    val confirmedMs: Long?,
    val ackMs: Long?,
    val ackAtIso: String?,
    val ackBy: String?,
    val ackNote: String?,
    val smsCount: Int,
    val smsSentMs: Long?,
    val smsTryMs: Long?,
    val blocked: String?,
    val state: String,
  ) {
    val acknowledged: Boolean get() = ackMs != null
  }

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      "create table sos_outbox (client_sos_id text primary key, device_id text, source text not null, " +
        "raised_ms integer not null, raised_at text not null, battery integer, sos_id text, confirmed_ms integer, " +
        "ack_ms integer, ack_at text, ack_by text, ack_note text, sms_count integer not null default 0, " +
        "sms_sent_ms integer, sms_try_ms integer, blocked text, state text not null default 'queued')"
    )
    db.execSQL(
      "create table sos_points (client_point_id text primary key, client_sos_id text not null, recorded_ms integer not null, " +
        "json text not null, sent integer not null default 0)"
    )
    db.execSQL("create index sos_points_sos on sos_points (client_sos_id, sent, recorded_ms)")
    db.execSQL("create table recent_fixes (client_point_id text primary key, recorded_ms integer not null, json text not null)")
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // version 1 only
  }

  // ------------------------------------------------------------------ prefs

  /** EXPO_PUBLIC_SOS_SMS_NUMBER: the build-time fallback (used only when no server numbers are stored) */
  val smsNumber: String? get() = prefs.getString("sms_number", null)?.takeIf { it.isNotBlank() }

  /** D90 decision 11: the ≤ 2 numbers from sos_sms_numbers() that JS cached and handed over (configureSos) */
  val serverSmsNumbers: List<String>
    get() = runCatching {
      val arr = JSONArray(prefs.getString("sms_numbers", "[]") ?: "[]")
      (0 until arr.length()).map { arr.optString(it).trim() }.filter { it.isNotEmpty() }.distinct().take(MAX_SMS_NUMBERS)
    }.getOrDefault(emptyList())

  /** Where an SOS SMS goes: the server numbers when there are any, else the fallback, else nowhere (SMS path off). */
  val smsNumbers: List<String>
    get() = serverSmsNumbers.ifEmpty { listOfNotNull(smsNumber) }

  /** deep link the SOS status notification opens (JS: Linking.createURL('sos')) */
  val openUrl: String? get() = prefs.getString("open_url", null)

  /** `smsNumbers` null (JS of an older build) keeps the stored list. */
  fun setConfig(smsNumbers: List<String>?, smsNumber: String?, openUrl: String?) {
    prefs.edit().putString("sms_number", smsNumber?.trim() ?: "").apply {
      if (smsNumbers != null) {
        val clean = smsNumbers.map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(MAX_SMS_NUMBERS)
        putString("sms_numbers", JSONArray(clean).toString())
      }
      if (openUrl != null) putString("open_url", openUrl)
    }.apply()
  }

  /** the notification state last posted (so an update only alerts when the phase changes) */
  var notified: String?
    get() = prefs.getString("notified", null)
    set(v) { prefs.edit().putString("notified", v).apply() }

  // ------------------------------------------------------------------ SOS rows

  private fun row(c: Cursor): Row {
    fun long(name: String): Long? = c.getColumnIndexOrThrow(name).let { if (c.isNull(it)) null else c.getLong(it) }
    fun int(name: String): Int? = c.getColumnIndexOrThrow(name).let { if (c.isNull(it)) null else c.getInt(it) }
    fun text(name: String): String? = c.getColumnIndexOrThrow(name).let { if (c.isNull(it)) null else c.getString(it) }
    return Row(
      clientSosId = text("client_sos_id")!!, deviceId = text("device_id"), source = text("source") ?: "app",
      raisedMs = long("raised_ms") ?: 0L, raisedAt = text("raised_at") ?: "", battery = int("battery"),
      sosId = text("sos_id"), confirmedMs = long("confirmed_ms"), ackMs = long("ack_ms"), ackAtIso = text("ack_at"),
      ackBy = text("ack_by"), ackNote = text("ack_note"), smsCount = int("sms_count") ?: 0, smsSentMs = long("sms_sent_ms"),
      smsTryMs = long("sms_try_ms"), blocked = text("blocked"), state = text("state") ?: "queued",
    )
  }

  /**
   * The open SOS (not acknowledged, raised in the last 24 h), newest; null when none. After 24 h without an answer the
   * phone stops retrying (the server still has it; the office closes it).
   */
  fun open(): Row? = readableDatabase.rawQuery(
    "select * from sos_outbox where ack_ms is null and raised_ms >= ? order by raised_ms desc limit 1",
    arrayOf((System.currentTimeMillis() - OPEN_MAX_MS).toString()),
  ).use { c -> if (c.moveToFirst()) row(c) else null }

  /** The latest SOS: open, or acknowledged within `keepAckMs`. */
  fun latest(nowMs: Long, keepAckMs: Long): Row? = open() ?: readableDatabase.rawQuery(
    "select * from sos_outbox where ack_ms >= ? order by raised_ms desc limit 1", arrayOf((nowMs - keepAckMs).toString()),
  ).use { c -> if (c.moveToFirst()) row(c) else null }

  fun get(clientSosId: String): Row? = readableDatabase.rawQuery(
    "select * from sos_outbox where client_sos_id = ?", arrayOf(clientSosId),
  ).use { c -> if (c.moveToFirst()) row(c) else null }

  @Synchronized
  fun insert(clientSosId: String, deviceId: String?, source: String, raisedMs: Long, raisedAt: String, battery: Int?) {
    writableDatabase.insertWithOnConflict(
      "sos_outbox", null,
      ContentValues().apply {
        put("client_sos_id", clientSosId); put("device_id", deviceId); put("source", source); put("raised_ms", raisedMs)
        put("raised_at", raisedAt); if (battery != null) put("battery", battery) else putNull("battery"); put("state", "queued")
      },
      SQLiteDatabase.CONFLICT_IGNORE,
    )
  }

  @Synchronized
  fun update(clientSosId: String, values: ContentValues) {
    writableDatabase.update("sos_outbox", values, "client_sos_id = ?", arrayOf(clientSosId))
  }

  /** Server answered 200: confirmed (once), server id, acknowledgement (set once, like the server). */
  @Synchronized
  fun applyServer(clientSosId: String, sosId: String, nowMs: Long, acknowledged: Boolean, ackAt: String?, ackBy: String?, ackNote: String?) {
    val cur = get(clientSosId) ?: return
    val v = ContentValues().apply {
      put("sos_id", sosId)
      if (cur.confirmedMs == null) put("confirmed_ms", nowMs)
      putNull("blocked")
      if (acknowledged && cur.ackMs == null) {
        put("ack_ms", nowMs); put("ack_at", ackAt); put("ack_by", ackBy); put("ack_note", ackNote); put("state", "acknowledged")
      } else if (!acknowledged) {
        put("state", "confirmed")
      }
    }
    update(clientSosId, v)
  }

  // ------------------------------------------------------------------ points

  @Synchronized
  fun addPoint(clientSosId: String, pointId: String, recordedMs: Long, json: String) {
    writableDatabase.insertWithOnConflict(
      "sos_points", null,
      ContentValues().apply { put("client_point_id", pointId); put("client_sos_id", clientSosId); put("recorded_ms", recordedMs); put("json", json) },
      SQLiteDatabase.CONFLICT_IGNORE,
    )
  }

  /** (client_point_id, json) not yet stored by the server, newest first. */
  fun unsent(clientSosId: String, limit: Int): List<Pair<String, String>> = readableDatabase.rawQuery(
    "select client_point_id, json from sos_points where client_sos_id = ? and sent = 0 order by recorded_ms desc limit $limit",
    arrayOf(clientSosId),
  ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0) to c.getString(1)) } }

  fun unsentCount(clientSosId: String): Int = readableDatabase.rawQuery(
    "select count(*) from sos_points where client_sos_id = ? and sent = 0", arrayOf(clientSosId),
  ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

  /** Newest location of the SOS (sent or not), (recorded_ms, json): the SMS body. */
  fun newestPoint(clientSosId: String): Pair<Long, String>? = readableDatabase.rawQuery(
    "select recorded_ms, json from sos_points where client_sos_id = ? order by recorded_ms desc limit 1", arrayOf(clientSosId),
  ).use { c -> if (c.moveToFirst()) c.getLong(0) to c.getString(1) else null }

  fun newestPointMs(clientSosId: String): Long? = readableDatabase.rawQuery(
    "select max(recorded_ms) from sos_points where client_sos_id = ? and json not like '%\"source\":\"trail\"%'", arrayOf(clientSosId),
  ).use { c -> if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else null }

  @Synchronized
  fun markSent(ids: Collection<String>) {
    if (ids.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      ids.chunked(400).forEach { chunk ->
        db.update("sos_points", ContentValues().apply { put("sent", 1) }, "client_point_id in (${chunk.joinToString(",") { "?" }})", chunk.toTypedArray())
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  // ------------------------------------------------------------------ recent trail fixes

  @Synchronized
  fun rememberFix(pointId: String, recordedMs: Long, json: String, nowMs: Long) {
    val db = writableDatabase
    db.insertWithOnConflict(
      "recent_fixes", null,
      ContentValues().apply { put("client_point_id", pointId); put("recorded_ms", recordedMs); put("json", json) },
      SQLiteDatabase.CONFLICT_IGNORE,
    )
    db.delete("recent_fixes", "recorded_ms < ?", arrayOf((nowMs - RECENT_KEEP_MS).toString()))
  }

  /** (client_point_id, recorded_ms, json) of trail fixes newer than `sinceMs`, newest first. */
  fun recentFixes(sinceMs: Long, limit: Int): List<Triple<String, Long, String>> = readableDatabase.rawQuery(
    "select client_point_id, recorded_ms, json from recent_fixes where recorded_ms >= ? order by recorded_ms desc limit $limit",
    arrayOf(sinceMs.toString()),
  ).use { c -> buildList { while (c.moveToNext()) add(Triple(c.getString(0), c.getLong(1), c.getString(2))) } }

  /** Acknowledged SOS older than a week and their points go (the server keeps everything). */
  @Synchronized
  fun purge(nowMs: Long) {
    val db = writableDatabase
    val before = (nowMs - PURGE_ACK_MS).toString()
    db.delete("sos_points", "client_sos_id in (select client_sos_id from sos_outbox where ack_ms is not null and ack_ms < ?)", arrayOf(before))
    db.delete("sos_outbox", "ack_ms is not null and ack_ms < ?", arrayOf(before))
  }

  companion object {
    private const val DB_NAME = "toyam_sos.db"
    private const val DB_VERSION = 1
    private const val PREFS = "toyam_sos"
    private const val RECENT_KEEP_MS = 2L * 60 * 60 * 1000 + 5 * 60 * 1000
    private const val PURGE_ACK_MS = 7L * 24 * 60 * 60 * 1000
    private const val OPEN_MAX_MS = 24L * 60 * 60 * 1000
    const val MAX_SMS_NUMBERS = 2

    @Volatile
    private var instance: SosStore? = null

    fun get(ctx: Context): SosStore =
      instance ?: synchronized(this) { instance ?: SosStore(ctx).also { instance = it } }
  }
}
