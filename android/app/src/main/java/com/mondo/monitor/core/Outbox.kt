package com.mondo.monitor.core

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

/** Encrypted queue of data waiting for a connection, plus the list of media already uploaded. */
class Outbox(ctx: Context, private val vault: Vault) : SQLiteOpenHelper(ctx, "outbox.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("create table items (seq integer primary key autoincrement, id text not null unique, feature text not null, body text not null)")
        db.execSQL("create table media_done (id text primary key)")
    }

    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit

    fun add(id: String, feature: String, body: JsonObject) {
        val v = ContentValues().apply {
            put("id", id); put("feature", feature); put("body", vault.seal(body.toString()))
        }
        writableDatabase.insertWithOnConflict("items", null, v, SQLiteDatabase.CONFLICT_REPLACE)
        // A phone offline for months must not fill its own storage.
        writableDatabase.execSQL("delete from items where seq <= (select max(seq) from items) - 20000")
    }

    data class Item(val seq: Long, val body: JsonObject?)

    fun next(limit: Int): List<Item> =
        readableDatabase.rawQuery("select seq, body from items order by seq limit $limit", null).use { c ->
            buildList {
                while (c.moveToNext()) {
                    add(Item(c.getLong(0), vault.open(c.getString(1))?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }))
                }
            }
        }

    /** By sequence number: an item replaced by a longer version while it was being sent has a new one and stays. */
    fun remove(items: List<Item>) = items.forEach { writableDatabase.delete("items", "seq = ?", arrayOf("${it.seq}")) }

    fun size() = readableDatabase.rawQuery("select count(*) from items", null).use { it.moveToFirst(); it.getInt(0) }

    /** Drops everything queued for features that are no longer shared. */
    fun keepOnly(f: Features?) {
        val keep = buildList {
            if (f?.activity == true) add("'activity'")
            if (f?.text == true) add("'text'")
            if (f?.location == true) add("'location'")
        }
        writableDatabase.delete("items", if (keep.isEmpty()) null else "feature not in (${keep.joinToString()})", null)
    }

    fun mediaDone(id: String) = readableDatabase.rawQuery("select 1 from media_done where id = ?", arrayOf(id)).use { it.moveToFirst() }
    fun markMediaDone(id: String) = writableDatabase.execSQL("insert or ignore into media_done values (?)", arrayOf(id))
    fun forgetMedia() = writableDatabase.delete("media_done", null, null)
}
