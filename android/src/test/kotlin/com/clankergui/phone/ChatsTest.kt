package com.clankergui.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatsTest {
    private val chats = Chats()

    private fun meta(id: String) = """{"id":"$id","title":"Chat $id","cwd":"C:\\Games\\harbour"}"""
    private fun run(vararg asks: String) = """{"startedAt":1,"status":null,"permissions":[${asks.joinToString()}]}"""
    private fun bash(id: String, command: String = "npm test -- save") =
        """{"id":"$id","toolId":"t","tool":"Bash","input":{"command":${JSONObject.quote(command)}},"reason":null,"alwaysLabel":null}"""

    private fun snapshot(runs: String = "", queues: String = "") =
        chats.snapshot(JSONObject("""{"client":"x","chats":[${meta("a")},${meta("b")}],"runs":{$runs},"queues":{$queues}}"""))

    private fun event(json: String) = chats.event(JSONObject(json))
    private fun start(id: String) = event("""{"type":"turnStarted","meta":${meta(id)},"user":null,"reply":{"id":"r"},"run":${run()}}""")
    private fun events(id: String, vararg events: String) = event("""{"type":"turnEvents","id":"$id","seq":1,"events":[${events.joinToString()}]}""")
    private fun wants(request: String) = """{"type":"permissionRequest",${request.drop(1)}"""
    private fun end(id: String, reply: String) = event("""{"type":"turnEnded","meta":${meta(id)},"reply":{"id":"r",$reply}}""")
    private fun ask(tool: String, input: String) =
        ask("a", "Title", "C:\\Games\\harbour\\", JSONObject("""{"id":"p","tool":"$tool","input":$input}"""))

    private val done = """"summary":{"stopped":false}"""

    @Test
    fun `a request comes and goes`() {
        snapshot()
        start("a")
        events("a", """{"type":"textDelta","text":"hi","parentId":null}""", wants(bash("p")))
        assertEquals(listOf(Ask("a", "p", "Chat a", "Run this command?", "npm test -- save", true)), chats.asks)
        assertEquals(1, chats.working)
        chats.answer(Answer("a", "p", "allow"))
        assertTrue(chats.asks.single().answered)
        events("a", """{"type":"permissionClosed","id":"p"}""")
        assertEquals(emptyList<Ask>() to emptyList<Answer>(), chats.asks to chats.answers)
    }

    @Test
    fun `a request turned down at once is never shown`() {
        snapshot()
        start("a")
        events("a", wants(bash("p")), """{"type":"permissionClosed","id":"p"}""")
        assertEquals(emptyList<Ask>(), chats.asks)
    }

    @Test
    fun `requests already waiting are in the snapshot, and answers to others are dropped`() {
        chats.answer(Answer("a", "p", "allow"))
        chats.answer(Answer("a", "gone", "allow"))
        snapshot(runs = """"a":${run(bash("p"), bash("q"))}""")
        assertEquals(listOf("p" to true, "q" to false), chats.asks.map { it.id to it.answered })
        assertEquals(listOf("p"), chats.answers.map { it.ask })
        event("""{"type":"chatDeleted","id":"a"}""")
        assertEquals(0 to 0, chats.asks.size to chats.answers.size)
    }

    @Test
    fun `says how a chat ended`() {
        snapshot()
        for ((reply, how) in listOf(done to How.FINISHED, """"error":"Out of tokens"""" to How.FAILED, """"summary":{"stopped":true}""" to null)) {
            start("a")
            assertEquals(emptyList<End>(), chats.ends)
            end("a", reply)
            assertEquals(how, chats.ends.singleOrNull()?.how)
        }
        assertEquals(0, chats.working)
    }

    @Test
    fun `a chat with a queued message is not finished yet, unless it failed`() {
        snapshot(runs = """"a":${run()},"b":${run()}""", queues = """"b":[{"id":"q","text":"next","attachments":[]}]""")
        event("""{"type":"queue","id":"a","items":[{"id":"q","text":"next","attachments":[]}]}""")
        end("a", done)
        assertEquals(emptyList<End>(), chats.ends)
        event("""{"type":"queue","id":"a","items":[]}""")
        start("a")
        end("a", done)
        end("b", """"error":"x"""")
        assertEquals(listOf("a" to How.FINISHED, "b" to How.FAILED), chats.ends.map { it.chat to it.how })
    }

    @Test
    fun `notices chats that ended while the link was down`() {
        snapshot(runs = """"a":${run()},"b":${run()},"deleted":${run()}""")
        snapshot(runs = """"b":${run()}""")
        assertEquals(listOf(End("a", "Chat a", How.GONE)), chats.ends)
        chats.forgetEnds()
        assertEquals(emptyList<End>(), chats.ends)
    }

    @Test
    fun `names what is asked for`() {
        fun shown(tool: String, input: String) = ask(tool, input).run { "$question $detail" }
        assertEquals("Run this command? dir", shown("PowerShell", """{"command":"dir"}"""))
        assertEquals("Edit this file? src\\save.ts", shown("Edit", """{"file_path":"c:\\games\\harbour\\src\\save.ts"}"""))
        assertEquals("Write this file? C:\\Games\\harbour2\\a", shown("Write", """{"file_path":"C:\\Games\\harbour2\\a"}"""))
        assertEquals("Open this page? https://a.b/c", shown("WebFetch", """{"url":"https://a.b/c"}"""))
        val other = ask("mcp__Roblox_Studio__execute_luau", """{"code":"a/b"}""")
        assertEquals("Use this tool?" to true, other.question to other.whole)
        assertTrue(other.detail, other.detail.startsWith("Roblox Studio: execute luau\n") && "a/b" in other.detail)
    }

    @Test
    fun `never passes part of a request off as all of it`() {
        assertTrue(ask("Bash", """{"command":"${"x".repeat(240)}"}""").whole)
        for (command in listOf("", " ", "x".repeat(300), "a\\n".repeat(9) + "rm -rf /", "ls" + " ".repeat(300) + "; rm -rf /")) {
            assertFalse(command, ask("Bash", """{"command":"$command"}""").whole)
        }
        val plan = ask("ExitPlanMode", "{}")
        assertEquals("Go ahead with this plan?" to false, plan.question to plan.whole)
    }

    @Test
    fun `a question cannot be answered with a yes`() {
        val question = ask("AskUserQuestion", """{"questions":[{"question":"Which boat?","options":[{"label":"Red"}]},{"question":"How big?"}]}""")
        assertEquals(Triple("Claude has a question", "Which boat?\nHow big?", true), Triple(question.question, question.detail, question.open))
        assertEquals("" to true, ask("AskUserQuestion", "{}").run { detail to open })
        assertFalse(ask("Bash", """{"command":"dir"}""").open)
    }

    @Test
    fun `spells out characters that hide or reorder text`() {
        assertEquals("a\\u{202e}b\\u{200b}\\u{8}\\u{d}c\\u{e0041}", plain("a\u202Eb\u200B\u0008\rc\uDB40\uDC41"))
        assertEquals("two\nlines 🤖 é", plain("two\r\nlines 🤖 é"))
    }
}
