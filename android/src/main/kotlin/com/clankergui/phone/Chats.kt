package com.clankergui.phone

import org.json.JSONArray
import org.json.JSONObject

/** A chat waiting for an answer. [whole] is false if [detail] leaves something out, [open] is true if a yes or no is not enough. */
data class Ask(
    val chat: String,
    val id: String,
    val title: String,
    val question: String,
    val detail: String,
    val whole: Boolean,
    val open: Boolean = false,
    val answered: Boolean = false,
)

/** GONE means it ended while this phone was not connected, so how it went is not known. */
enum class How { FINISHED, FAILED, GONE }

data class End(val chat: String, val title: String, val how: How)

class Answer(val chat: String, val ask: String, val decision: String)

/** About what an opened notification can show. */
private const val LINES = 7
private const val LINE = 40

private fun JSONObject.text(key: String) = opt(key) as? String
private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)

/** Spells out characters that could hide or reorder part of a command. */
fun plain(text: String) = buildString {
    text.replace("\r\n", "\n").codePoints().forEach {
        val hidden = when (Character.getType(it).toByte()) {
            Character.CONTROL, Character.FORMAT, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR -> it != '\n'.code
            else -> false
        }
        if (hidden) append("\\u{").append(it.toString(16)).append('}') else appendCodePoint(it)
    }
}

fun ask(chat: String, title: String, cwd: String?, request: JSONObject): Ask {
    val tool = request.getString("tool")
    val input = request.optJSONObject("input") ?: JSONObject()
    val path = input.text("file_path") ?: input.text("notebook_path") ?: input.text("path") ?: ""
    val folder = cwd?.trimEnd('\\', '/')?.plus("\\")
    val file = if (folder != null && path.startsWith(folder, ignoreCase = true)) path.drop(folder.length) else path
    val (question, detail) = when (tool) {
        "Bash", "PowerShell" -> "Run this command?" to input.text("command").orEmpty()
        "Write" -> "Write this file?" to file
        "Edit", "NotebookEdit" -> "Edit this file?" to file
        "Read" -> "Read this file?" to file
        "WebFetch" -> "Open this page?" to input.text("url").orEmpty()
        // The request does not hold the plan, only the chat does.
        "ExitPlanMode" -> "Go ahead with this plan?" to ""
        "AskUserQuestion" -> "Claude has a question" to input.optJSONArray("questions")?.objects().orEmpty().mapNotNull { it.text("question") }.joinToString("\n")
        else -> "Use this tool?" to tool.removePrefix("mcp__").replace("__", ": ").replace('_', ' ') + "\n" + input.toString(1).replace("\\/", "/")
    }
    val shown = plain(detail)
    val whole = shown.isNotBlank() && shown.lines().sumOf { it.length / LINE + 1 } <= LINES
    val short = if (whole) shown else shown.lines().take(LINES).joinToString("\n").take(LINES * LINE)
    return Ask(chat, request.getString("id"), title, question, short, whole, open = tool == "AskUserQuestion")
}

/** What the PC's events mean for alerts. The shapes are in src/lib/types.ts. */
class Chats {
    private val metas = HashMap<String, JSONObject>()
    private val runs = LinkedHashMap<String, LinkedHashMap<String, Ask>>()
    private val queued = HashSet<String>()
    private val ended = LinkedHashMap<String, End>()
    private val answered = HashMap<String, Answer>()

    val working get() = runs.size
    val asks get() = runs.values.flatMap { it.values }.map { it.copy(answered = it.id in answered) }
    val ends get() = ended.values.toList()
    val answers get() = answered.values.toList()

    fun answer(answer: Answer) {
        answered[answer.ask] = answer
    }

    fun forgetEnds() = ended.clear()

    fun snapshot(snapshot: JSONObject) {
        val before = runs.keys.toSet()
        metas.clear()
        runs.clear()
        queued.clear()
        snapshot.getJSONArray("chats").objects().forEach(::remember)
        snapshot.getJSONObject("runs").let { all -> all.keys().forEach { begin(it, all.getJSONObject(it)) } }
        snapshot.getJSONObject("queues").let { all -> all.keys().forEach { queue(it, all.getJSONArray(it)) } }
        (before - runs.keys).filter(metas::containsKey).forEach { end(it, How.GONE) }
        dropAnswers()
    }

    fun event(event: JSONObject) {
        when (event.text("type")) {
            "chat" -> remember(event.getJSONObject("meta"))
            "chatDeleted" -> event.getString("id").let {
                metas.remove(it)
                runs.remove(it)
                ended.remove(it)
            }
            "queue" -> queue(event.getString("id"), event.getJSONArray("items"))
            "turnStarted" -> begin(remember(event.getJSONObject("meta")), event.getJSONObject("run"))
            "turnEvents" -> runs[event.getString("id")]?.let { asks ->
                event.getJSONArray("events").objects().forEach { change(event.getString("id"), asks, it) }
            }
            "turnEnded" -> {
                val id = remember(event.getJSONObject("meta"))
                val reply = event.getJSONObject("reply")
                runs.remove(id)
                when {
                    reply.text("error") != null -> end(id, How.FAILED)
                    // A queued message is sent right after this, so the chat carries on.
                    reply.optJSONObject("summary")?.opt("stopped") != true && id !in queued -> end(id, How.FINISHED)
                }
            }
        }
        dropAnswers()
    }

    /** An answer has done its work once the chat no longer asks. */
    private fun dropAnswers() {
        if (answered.isNotEmpty()) answered.keys.retainAll(runs.values.flatMap { it.keys }.toSet())
    }

    private fun remember(meta: JSONObject): String = meta.getString("id").also { metas[it] = meta }

    private fun title(id: String) = metas[id]?.text("title").orEmpty()

    private fun begin(id: String, run: JSONObject) {
        ended.remove(id)
        val asks = LinkedHashMap<String, Ask>()
        runs[id] = asks
        run.getJSONArray("permissions").objects().forEach { request(id, asks, it) }
    }

    private fun change(id: String, asks: MutableMap<String, Ask>, event: JSONObject) {
        when (event.text("type")) {
            "permissionRequest" -> request(id, asks, event)
            "permissionClosed" -> asks.remove(event.getString("id"))
        }
    }

    private fun request(id: String, asks: MutableMap<String, Ask>, request: JSONObject) {
        val ask = ask(id, title(id), metas[id]?.text("cwd"), request)
        asks[ask.id] = ask
    }

    private fun queue(id: String, items: JSONArray) {
        if (items.length() > 0) queued += id else queued -= id
    }

    private fun end(id: String, how: How) {
        ended[id] = End(id, title(id), how)
    }
}
