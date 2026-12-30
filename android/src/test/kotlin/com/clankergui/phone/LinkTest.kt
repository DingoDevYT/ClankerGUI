package com.clankergui.phone

import java.io.IOException
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeSocket(private val request: Request, val listener: WebSocketListener) : WebSocket {
    val sent = mutableListOf<JSONObject>()
    var open = true

    fun accept() = listener.onOpen(this, Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(101).message("").build())
    fun say(text: String) = listener.onMessage(this, text)
    fun fail() = listener.onFailure(this, IOException(), null)

    override fun request() = request
    override fun queueSize() = 0L
    override fun send(text: String) = sent.add(JSONObject(text))
    override fun send(bytes: ByteString) = error("Not used")
    override fun close(code: Int, reason: String?) = true
    override fun cancel() {
        open = false
    }
}

class LinkTest {
    private val sockets = mutableListOf<FakeSocket>()
    private val socket get() = sockets.last()
    private var now = 1_000_000L
    private var due: Pair<Long, () -> Unit>? = null
    private var obstacle: Reach? = null
    private var status = Status()
    private var refused: Paired? = null
    private val paired = Paired(listOf(Pc.parse("http://100.64.0.1:7717")!!.first, Pc.parse("http://192.168.1.20:7717")!!.first), "secret")
    /** Where the PC is found. */
    private var place = 0
    private var moved = emptyList<String>()

    private val timer = object : Timer {
        override fun set(ms: Long, action: () -> Unit) {
            due = now + ms to action
        }

        override fun clear() {
            due = null
        }
    }
    private val link = Link({ request, listener -> FakeSocket(request, listener).also(sockets::add) }, timer, { it() }, { now }, ::find, { status = it }, { _, pcs -> moved = pcs.map(Pc::origin) }, { refused = it })

    private fun find(paired: Paired, done: (Found) -> Unit) = done(obstacle?.let { Found(null, it, tried = it == Reach.NO_ANSWER) } ?: Found(paired.pcs[place], Reach.OK))

    /** Lets time pass until the timer runs, and says how long that took. */
    private fun ring(): Long {
        val (at, action) = due!!
        return (at - now).also {
            now = at
            due = null
            action()
        }
    }

    private fun snapshot(runs: String = "") = """{"snapshot":{"chats":[{"id":"a","title":"A"}],"runs":{$runs},"queues":{}}}"""
    private val asking = """"a":{"permissions":[{"id":"p","tool":"Bash","input":{"command":"dir"}}]}"""

    private fun connect(onScreen: Boolean = false, runs: String = "") {
        link.use(paired, onScreen)
        socket.accept()
        socket.say(snapshot(runs))
        assertTrue(status.online)
    }

    @Test
    fun `signs in and follows along`() {
        link.use(paired, false)
        assertEquals("http://100.64.0.1:7717/ws" to "http://100.64.0.1:7717", socket.request().run { "$url" to header("Origin") })
        assertEquals(emptyList<JSONObject>(), socket.sent)
        socket.accept()
        assertEquals("secret", socket.sent.single().getString("token"))
        assertFalse(status.online)
        socket.say(snapshot(asking))
        assertEquals(Triple(true, 1, "dir"), Triple(status.online, status.working, status.asks.single().detail))
        socket.say("""{"event":{"type":"chatDeleted","id":"a"}}""")
        assertEquals(0 to 0, status.working to status.asks.size)
        for (odd in listOf("", "[]", "{", """{"event":{"type":"new"}}""", """{"event":{"type":"queue"}}""", """{"id":1,"error":"x"}""")) socket.say(odd)
        assertTrue(status.online && socket.open)
    }

    @Test
    fun `waits longer after every failure, up to a limit`() {
        link.use(paired, false)
        val waits = List(12) {
            socket.fail()
            ring() / 1000
        }
        assertEquals(listOf<Long>(1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300), waits)
        assertEquals(13, sockets.size)

        link.use(paired, true)
        assertEquals(14, sockets.size)
        assertEquals(listOf<Long>(1, 2, 4, 8, 10, 10), List(6) { socket.fail(); ring() / 1000 })
    }

    @Test
    fun `starts over only after a link that lasted`() {
        connect()
        for (wait in listOf(1L, 2L, 4L)) {
            socket.fail()
            assertEquals(wait * 1000, ring())
            socket.accept()
            socket.say(snapshot())
        }
        now += 60_000
        socket.listener.onClosing(socket, 1001, "")
        assertFalse(status.online)
        assertEquals(1000L, ring())
    }

    @Test
    fun `gives up on a PC that does not answer or falls silent`() {
        link.use(paired, false)
        assertEquals(CONNECT_LIMIT, ring())
        assertFalse(socket.open)
        ring()
        socket.accept()
        socket.say(snapshot())
        now += 20_000
        socket.say("""{"ping":true}""")
        now += 20_000
        socket.say("""{"event":{"type":"chatDeleted","id":"b"}}""")
        assertEquals(25_000L, ring())
        assertTrue(status.online && socket.open)
        assertEquals(20_000L, ring())
        assertFalse(status.online || socket.open)
    }

    @Test
    fun `stops for good once it is no longer paired`() {
        connect()
        val old = socket
        old.listener.onClosing(old, 4401, "")
        old.fail()
        link.wake(true)
        assertEquals(paired, refused)
        assertEquals(1, sockets.size)
        assertNull(due)
        assertFalse(status.online)
    }

    @Test
    fun `follows the network`() {
        obstacle = Reach.TAILSCALE_OFF
        link.use(paired, false)
        assertEquals(Triple(0, null, Reach.TAILSCALE_OFF), Triple(sockets.size, due, status.blocked))
        obstacle = null
        link.wake(true)
        socket.accept()
        socket.say(snapshot())
        assertEquals(true to null, status.online to status.blocked)
        link.wake(false)
        assertEquals(1, sockets.size)
        now += 25_000
        link.wake(false)
        assertEquals(2, sockets.size)
        val old = sockets.first()
        assertFalse(old.open)
        old.fail()
        old.say(snapshot())
        assertTrue(socket.open && !status.online)
        link.use(null, false)
        assertFalse(socket.open)
        assertNull(due)
    }

    @Test
    fun `goes to wherever the PC is now`() {
        connect()
        assertEquals("http://100.64.0.1:7717", status.pc?.origin)
        place = 1
        link.wake(true)
        assertNull(status.pc)
        assertEquals("http://192.168.1.20:7717/ws", "${socket.request().url}")
        socket.accept()
        socket.say(snapshot())
        assertEquals("http://192.168.1.20:7717", status.pc?.origin)
        socket.say("""{"addresses":["http://100.64.0.9:7717","http://evil.com","http://192.168.1.31:7717"]}""")
        assertEquals(listOf("http://100.64.0.9:7717", "http://192.168.1.31:7717"), moved)
        assertTrue(status.online)
    }

    @Test
    fun `keeps trying when only some addresses are in the way`() {
        obstacle = Reach.NO_ANSWER
        link.use(paired, false)
        assertEquals(listOf<Long>(1, 2, 4), List(3) { ring() / 1000 })
        assertEquals(0, sockets.size)
        obstacle = null
        ring()
        assertEquals(1, sockets.size)
    }

    @Test
    fun `an answer reaches the PC once, and again if the link broke first`() {
        fun answers() = socket.sent.filter { it.has("method") }
        connect(runs = asking)
        link.answer(Answer("a", "p", "allow"))
        val call = answers().single()
        assertEquals("answer_permission", call.getString("method"))
        assertEquals(listOf("a", "p", "allow"), listOf("conversationId", "requestId", "decision").map(call.getJSONObject("params")::getString))
        assertTrue(status.asks.single().answered)
        socket.fail()
        ring()
        socket.accept()
        socket.say(snapshot(asking))
        assertEquals(1, answers().size)
        socket.say("""{"event":{"type":"turnEvents","id":"a","events":[{"type":"permissionClosed","id":"p"}]}}""")
        socket.fail()
        ring()
        socket.accept()
        socket.say(snapshot(asking))
        assertEquals(0, answers().size)
        assertFalse(status.asks.single().answered)
    }

    @Test
    fun `an answer given offline is sent only while the chat still asks`() {
        for ((runs, sent) in listOf("" to 0, asking to 1)) {
            link.use(null, false)
            link.use(paired, false)
            link.answer(Answer("a", "p", "allow"))
            socket.accept()
            socket.say(snapshot(runs))
            assertEquals(sent, socket.sent.count { it.has("method") })
        }
    }

    @Test
    fun `what ends in front of the owner is not news`() {
        connect(onScreen = true, runs = asking)
        socket.say("""{"event":{"type":"turnEnded","meta":{"id":"a","title":"A"},"reply":{"summary":{"stopped":false}}}}""")
        link.use(paired, false)
        assertEquals(emptyList<End>(), status.ends)
    }
}
