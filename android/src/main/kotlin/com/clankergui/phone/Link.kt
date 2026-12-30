package com.clankergui.phone

import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONException
import org.json.JSONObject

/** Holds one action at a time, and runs it where the link runs. */
interface Timer {
    fun set(ms: Long, action: () -> Unit)
    fun clear()
}

/** [blocked] says why there is no point in trying right now. */
data class Status(
    val online: Boolean = false,
    val blocked: Reach? = null,
    val working: Int = 0,
    val asks: List<Ask> = emptyList(),
    val ends: List<End> = emptyList(),
)

const val FIRST_DELAY = 1_000L
const val SCREEN_LIMIT = 10_000L
const val AWAY_LIMIT = 300_000L
const val CONNECT_LIMIT = 15_000L
/** The PC speaks at least every 20 seconds. */
const val SILENCE = 45_000L
private const val FRESH = 25_000L
/** A link that breaks sooner than this keeps backing off, so a PC that hangs up at once is not hammered. */
private const val STEADY = 60_000L
private const val NOT_PAIRED = 4401

/** The app's own line to the PC, for alerts. Everything in it, callbacks included, happens inside [serial]. */
class Link(
    private val sockets: WebSocket.Factory,
    private val timer: Timer,
    private val serial: (() -> Unit) -> Unit,
    private val clock: () -> Long,
    private val obstacle: (Pc) -> Reach?,
    private val changed: (Status) -> Unit,
    private val refused: (Paired) -> Unit,
) {
    private var paired: Paired? = null
    private var onScreen = false
    private var chats = Chats()
    private var socket: WebSocket? = null
    private var online = false
    private var blocked: Reach? = null
    private var delay = FIRST_DELAY
    private var heard = 0L
    private var onlineSince = 0L
    private var lastId = 0
    private var reported = Status()

    /** Connects to a PC, or to none. */
    fun use(to: Paired?, onScreen: Boolean) {
        val opened = onScreen && !this.onScreen
        this.onScreen = onScreen
        if (to !== paired) {
            paired = to
            chats = Chats()
            drop()
            wake(true)
        } else if (opened) {
            wake(false)
        }
        report()
    }

    /** Tries right away. Without [replace], a link that works is left alone. */
    fun wake(replace: Boolean) {
        if (!replace && online && clock() - heard < FRESH) return
        delay = FIRST_DELAY
        open()
    }

    /** An answer given while offline waits, and goes out if the chat is still asking by then. */
    fun answer(answer: Answer) {
        chats.answer(answer)
        if (online) send(answer) else wake(false)
        report()
    }

    private fun open() {
        val paired = paired ?: return
        drop()
        blocked = obstacle(paired.pc)
        // Whatever is in the way, the network changes when it goes, and that calls wake().
        if (blocked == null) {
            timer.set(CONNECT_LIMIT, ::lost)
            val request = Request.Builder().url("${paired.pc.origin}/ws").header("Origin", paired.pc.origin).build()
            socket = sockets.newWebSocket(request, Listener(paired))
        }
        report()
    }

    private fun drop() {
        timer.clear()
        socket?.cancel()
        socket = null
        online = false
    }

    private fun lost() {
        if (online && clock() - onlineSince >= STEADY) delay = FIRST_DELAY
        drop()
        timer.set(delay, ::open)
        delay = minOf(delay * 2, if (onScreen) SCREEN_LIMIT else AWAY_LIMIT)
        report()
    }

    private fun listen() {
        val left = SILENCE - (clock() - heard)
        if (left > 0) timer.set(left, ::listen) else lost()
    }

    private fun receive(text: String) {
        heard = clock()
        try {
            val message = JSONObject(text)
            message.optJSONObject("event")?.let { chats.event(it) }
            message.optJSONObject("snapshot")?.let {
                chats.snapshot(it)
                online = true
                onlineSince = heard
                chats.answers.forEach(::send)
            }
            if (online && !message.has("event")) listen()
        } catch (_: JSONException) {
            // A newer PC may say things this version does not know.
        }
        report()
    }

    private fun send(answer: Answer) {
        val params = JSONObject().put("conversationId", answer.chat).put("requestId", answer.ask).put("decision", answer.decision)
        socket?.send(JSONObject().put("id", ++lastId).put("method", "answer_permission").put("params", params).toString())
    }

    private fun report() {
        if (onScreen) chats.forgetEnds()
        val status = Status(online, blocked, chats.working, chats.asks, chats.ends)
        if (status == reported) return
        reported = status
        changed(status)
    }

    private inner class Listener(private val paired: Paired) : WebSocketListener() {
        private fun on(from: WebSocket, action: () -> Unit) = serial { if (from === socket) action() }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            webSocket.send(JSONObject().put("token", paired.token).put("alerts", true).toString())
        }

        override fun onMessage(webSocket: WebSocket, text: String) = on(webSocket) { receive(text) }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            on(webSocket) {
                if (code != NOT_PAIRED) return@on lost()
                drop()
                this@Link.paired = null
                chats = Chats()
                refused(paired)
                report()
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = on(webSocket, ::lost)
    }
}
