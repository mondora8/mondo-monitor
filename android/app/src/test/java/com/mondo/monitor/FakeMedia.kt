package com.mondo.monitor

import android.content.ContentProvider
import android.content.ContentUris
import android.content.ContentValues
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.io.File

/** Stands in for Android's media store. Each row is id and date_added in seconds. */
class FakeMedia : ContentProvider() {
    companion object {
        val rows = mutableListOf<LongArray>()
        val jpeg: ByteArray by lazy { ByteArrayOutputStream().also { Bitmap.createBitmap(40, 30, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray() }
    }
    override fun onCreate() = true
    override fun query(uri: Uri, cols: Array<String>?, sel: String?, args: Array<String>?, sort: String?): Cursor = MatrixCursor(cols!!).apply {
        if ("images" in uri.path!!) rows.filter { it[1] >= args!![0].toLong() }.forEach { r ->
            addRow(cols.map { c -> when (c) { "_id" -> r[0]; "_display_name" -> "photo-${r[0]}.jpg"; "mime_type" -> "image/jpeg"; "date_added" -> r[1]; "width" -> 40; "height" -> 30; else -> null } })
        }
    }
    private fun file(uri: Uri) = File(context!!.cacheDir, "m${ContentUris.parseId(uri)}.jpg").apply { writeBytes(jpeg) }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor = ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY)
    override fun openTypedAssetFile(uri: Uri, type: String, opts: Bundle?) = AssetFileDescriptor(openFile(uri, "r"), 0, -1)
    override fun getType(uri: Uri) = "image/jpeg"
    override fun insert(uri: Uri, values: ContentValues?) = null
    override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<String>?) = 0
}
