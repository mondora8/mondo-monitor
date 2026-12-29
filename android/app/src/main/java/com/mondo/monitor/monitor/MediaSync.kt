package com.mondo.monitor.monitor

import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Size
import com.mondo.monitor.core.ApiException
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.Permissions
import com.mondo.monitor.core.iso
import com.mondo.monitor.core.str
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source

data class MediaItem(
    val uri: Uri, val clientId: String, val video: Boolean, val name: String, val mime: String,
    val added: Long, val taken: Long?, val width: Int?, val height: Int?, val duration: Long?,
)

class MediaSync(private val engine: Engine) {
    private val resolver get() = engine.ctx.contentResolver

    private fun allowed() = engine.store.consent?.gallery == true && engine.permissions.read().gallery != Permissions.NONE

    /** Items the person allowed that are not uploaded yet, newest first. */
    fun pending(): List<MediaItem> {
        if (!allowed()) return emptyList()
        // Items picked by hand in Android's photo picker were chosen on purpose, so their age does not matter.
        val since = if (engine.store.existingMedia || engine.permissions.selectedOnly()) 0 else engine.store.gallerySince
        return (query(false, since) + query(true, since)).filter { !engine.outbox.mediaDone(it.clientId) }.sortedByDescending { it.added }
    }

    private fun query(video: Boolean, since: Long): List<MediaItem> {
        val base = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val cols = buildList {
            add("_id"); add("_display_name"); add("mime_type"); add("date_added"); add("datetaken"); add("width"); add("height")
            if (video) add("duration")
        }.toTypedArray()
        return try {
            resolver.query(base, cols, "date_added >= ?", arrayOf("${since / 1000}"), null)?.use { c ->
                fun long(name: String) = c.getColumnIndex(name).let { if (it < 0 || c.isNull(it)) null else c.getLong(it) }
                fun text(name: String) = c.getColumnIndex(name).let { if (it < 0) null else c.getString(it) }
                buildList {
                    while (c.moveToNext()) {
                        val id = long("_id") ?: continue
                        val added = (long("date_added") ?: 0) * 1000
                        add(MediaItem(
                            uri = ContentUris.withAppendedId(base, id), clientId = "${if (video) "v" else "i"}:$id:${added / 1000}", video = video,
                            name = text("_display_name") ?: "$id", mime = text("mime_type") ?: if (video) "video/mp4" else "image/jpeg",
                            added = added, taken = long("datetaken")?.takeIf { it > 0 } ?: added.takeIf { it > 0 },
                            width = long("width")?.toInt(), height = long("height")?.toInt(), duration = long("duration"),
                        ))
                    }
                }
            } ?: emptyList()
        } catch (_: SecurityException) {
            emptyList() // Permission for this kind of media is not granted.
        }
    }

    /** Uploads one after another. Consent and permission are checked again before each item. */
    suspend fun run() = withContext(Dispatchers.IO) {
        for (item in pending()) {
            if (!allowed()) return@withContext
            try {
                upload(item)
                engine.outbox.markMediaDone(item.clientId)
            } catch (e: ApiException) {
                // This one file is not acceptable; try the rest. Any other refusal ends the run.
                if (e.code == "too_large" || e.code == "invalid_request") engine.outbox.markMediaDone(item.clientId) else throw e
            } catch (_: MissingFile) {
                engine.outbox.markMediaDone(item.clientId)
            }
        }
        engine.touch()
    }

    private class MissingFile : Exception()

    private suspend fun upload(m: MediaItem) {
        val size = try {
            resolver.openFileDescriptor(m.uri, "r")?.use { it.statSize } ?: throw MissingFile()
        } catch (_: java.io.FileNotFoundException) {
            throw MissingFile()
        }
        if (size <= 0) throw MissingFile()
        val thumb = thumbnail(m) ?: throw MissingFile()
        val init = engine.api.call("POST", "/media/init", buildJsonObject {
            put("clientId", m.clientId); put("kind", if (m.video) "video" else "photo"); put("mime", m.mime); put("name", m.name.take(300))
            put("size", size); put("thumbSize", thumb.size)
            m.width?.let { put("width", it) }; m.height?.let { put("height", it) }; m.duration?.let { put("durationMs", it) }
            m.taken?.let { put("takenAt", iso(it)) }
        })
        val id = init.str("id") ?: return // Already stored.
        engine.api.upload(init["thumb"]!!.jsonObject.str("url")!!, thumb.toRequestBody("image/jpeg".toMediaType()))
        (init["original"] as? JsonObject)?.let { engine.api.upload(it.str("url")!!, body(m, size)) }
        engine.api.call("POST", "/media/$id/complete")
    }

    private fun body(m: MediaItem, size: Long) = object : RequestBody() {
        override fun contentType() = m.mime.toMediaType()
        override fun contentLength() = size
        override fun writeTo(sink: BufferedSink) {
            (resolver.openInputStream(m.uri) ?: throw IOException("File is gone")).source().use { sink.writeAll(it) }
        }
    }

    private fun thumbnail(m: MediaItem): ByteArray? {
        val ready = if (Build.VERSION.SDK_INT >= 29) runCatching { resolver.loadThumbnail(m.uri, Size(512, 512), null) }.getOrNull() else null
        val bmp = ready ?: runCatching { if (m.video) firstFrame(m.uri) else decodeSmall(m.uri) }.getOrNull() ?: return null
        val scale = 512f / maxOf(bmp.width, bmp.height)
        val small = if (scale < 1) Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt().coerceAtLeast(1), (bmp.height * scale).toInt().coerceAtLeast(1), true) else bmp
        return ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
    }

    private fun firstFrame(uri: Uri): Bitmap? = MediaMetadataRetriever().run {
        try { setDataSource(engine.ctx, uri); frameAtTime } finally { release() }
    }

    private fun decodeSmall(uri: Uri): Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, o) }
        o.inJustDecodeBounds = false
        o.inSampleSize = Integer.highestOneBit(maxOf(1, maxOf(o.outWidth, o.outHeight) / 512))
        return resolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, o) }
    }
}
