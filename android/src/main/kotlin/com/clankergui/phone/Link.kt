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

/** [blocked] says what is in the way, if it is known. [pc] is the address the line runs to. */
data class Status(
    val online: Boolean = false,
    val pc: Pc? = null,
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
private val IN_THE_WAY = setOf(Reach.OFFLINE, Reach.TAILSCALE_OFF, Reach.ONLY_HOME, Reach.OUTDATED)

/** The app's own line to the PC, for alerts. Everything in it, callbacks included, happens inside [serial]. */
class Link(
    private val sockets: WebSocket.Factory,
    private val timer: Timer,
    private val serial: (() -> Unit) -> Unit,
    private val clock: () -> Long,
    /** Looks for the PC at all its addresses, which takes a moment, and answers in [serial]. */
    private val find: (Paired, (Found) -> Unit) -> Unit,
    private val changed: (Status) -> Unit,
    /** The PC says where it can be found from now on. */
    private val moved: (Paired, List<Pc>) -> Unit,
    private val refused: (Paired) -> Unit,
) {
    private var paired: Paired? = null
    private var onScreen = false
    private var chats = Chats()
    private var socket: WebSocket? = null
    /** Counts up with every try, so that an answer to an earlier one is left alone. */
    private var attempt = 0
    private var at: Pc? = null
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
        timer.set(CONNECT_LIMIT, ::lost)
        val mine = attempt
        find(paired) { if (mine == attempt) arrive(paired, it) }
        report()
    }

    private fun arrive(paired: Paired, found: Found) {
        blocked = found.reach.takeIf { it in IN_THE_WAY }
        val pc = found.pc
        when {
            pc != null -> {
                timer.set(CONNECT_LIMIT, ::lost)
                at = pc
                socket = sockets.newWebSocket(Request.Builder().url("${pc.origin}/ws").header("Origin", pc.origin).build(), Listener(paired))
            }
            found.tried -> lost()
            // Whatever is in the way, the network changes when it goes, and that calls wake().
            else -> timer.clear()
        }
        report()
    }

    private fun drop() {
        timer.clear()
        socket?.cancel()
        socket = null
        at = null
        online = false
        attempt++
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

    private fun receive(paired: Paired, text: String) {
        heard = clock()
        try {
            val message = JSONObject(text)
            message.optJSONArray("addresses")?.let { all ->
                val now = (0 until all.length()).mapNotNull { Pc.parse(all.optString(it))?.first }
                if (now.isNotEmpty()) moved(paired, now)
            }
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
        val status = Status(online, at.takeIf { online }, blocked, chats.working, chats.asks, chats.ends)
        if (status == reported) return
        reported = status
        changed(status)
    }

    private inner class Listener(private val paired: Paired) : WebSocketListener() {
        private fun on(from: WebSocket, action: () -> Unit) = serial { if (from === socket) action() }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            webSocket.send(JSONObject().put("token", paired.token).put("alerts", true).toString())
        }

        override fun onMessage(webSocket: WebSocket, text: String) = on(webSocket) { receive(paired, text) }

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
