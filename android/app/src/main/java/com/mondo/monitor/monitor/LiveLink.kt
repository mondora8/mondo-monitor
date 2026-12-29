package com.mondo.monitor.monitor

import com.mondo.monitor.core.DeviceConfig
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.Link
import com.mondo.monitor.core.json
import com.mondo.monitor.core.str
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * What "online" rests on: status goes out, settings and sync requests come in. Over a WebSocket, or by
 * checking in every so often when the server says its host cannot hold connections open.
 */
class LiveLink(
    private val engine: Engine, private val scope: CoroutineScope,
    private val screenOn: () -> Boolean = { true }, private val onSync: () -> Unit,
) {
    private var job: Job? = null
    @Volatile private var socket: WebSocket? = null
    @Volatile private var wake = CompletableDeferred<Unit>()

    fun start() {
        if (job?.isActive == true) return
        job = scope.launch {
            var wait = 2_000L
            while (isActive) {
                engine.link.value = Link.CONNECTING
                val lasted = runCatching { if (engine.checksIn) checkIns() else session() }.getOrDefault(false)
                socket = null
                engine.link.value = Link.OFFLINE
                wait = if (lasted) 2_000 else (wait * 2).coerceAtMost(60_000)
                wake = CompletableDeferred()
                withTimeoutOrNull(wait) { wake.await() }
            }
        }
    }

    /** The network came back: try now instead of waiting out the backoff. */
    fun hurry() { wake.complete(Unit) }

    /** Something the administrator should see now, such as a changed permission. */
    fun statusChanged() { if (engine.checksIn) hurry() else sendStatus() }

    /** Runs until the server stops answering. True if it had answered at least once. */
    private suspend fun checkIns(): Boolean {
        var first = true
        while (engine.checksIn) {
            val c = engine.store.config
            val next = if (screenOn()) c.checkInSec else c.idleCheckInSec
            wake = CompletableDeferred()
            val asked = try {
                // Data first, so the dashboard has it by the time it hears from the phone.
                engine.sync()
                engine.reportStatus(next)
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                return !first
            }
            engine.link.value = Link.ONLINE
            if (first || asked) onSync()
            first = false
            val started = System.currentTimeMillis()
            withTimeoutOrNull(next * 1000L) { wake.await() }
            // A burst of wake-ups (network and screen together) is one check-in.
            val passed = System.currentTimeMillis() - started
            if (passed < 3_000) delay(3_000 - passed)
        }
        return true
    }

    fun sendStatus() {
        socket?.takeIf { engine.link.value == Link.ONLINE }?.send(buildJsonObject { put("type", "status"); put("status", engine.status()) }.toString())
    }

    fun stop() {
        job?.cancel()
        socket?.close(1000, null)
        socket = null
        engine.link.value = Link.OFFLINE
    }

    /** Returns when the connection ends. True if it had been accepted by the server. */
    private suspend fun session(): Boolean {
        val token = engine.api.freshToken()
        val url = (engine.store.server ?: return false).replaceFirst("http", "ws") + "/ws"
        val ended = CompletableDeferred<Int>()
        var ready = false
        val ws = engine.api.http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(buildJsonObject { put("type", "auth"); put("kind", "device"); put("token", token) }.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val m = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                when (m.str("type")) {
                    "ready" -> {
                        ready = true
                        socket = webSocket
                        engine.link.value = Link.ONLINE
                        sendStatus()
                        onSync()
                    }
                    "config" -> m["config"]?.let { engine.applyConfig(json.decodeFromJsonElement<DeviceConfig>(it)) }
                    "sync" -> onSync()
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); ended.complete(code) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { ended.complete(code) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { ended.complete(0) }
        })
        try {
            // 4410: removed by the administrator. Any call now answers 410 and resets the app.
            if (ended.await() == 4410) engine.api.call("GET", "/config")
        } finally {
            ws.cancel()
        }
        return ready
    }
}
