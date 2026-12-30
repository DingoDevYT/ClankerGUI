package com.clankergui.phone

import java.io.IOException
import java.net.Proxy
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject

private val LINK = Regex("(https?)://([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?/?(?:#pair=([A-Za-z0-9_-]{16,128})(?:&at=([A-Za-z0-9.:,-]{1,400}))?)?")
private val TAILSCALE_NAME = Regex("([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.){2}ts\\.net")
private val TAILSCALE_V6 = listOf(0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0)

/** Only the usual way to write an address, as others are read differently by different programs. */
private fun ipv4(host: String): List<Int>? =
    host.split('.').map { part -> part.toIntOrNull()?.takeIf { it in 0..255 && "$it" == part } ?: return null }.takeIf { it.size == 4 }

private fun isTailscale(ip: List<Int>) = if (ip.size == 4) ip[0] == 100 && ip[1] in 64..127 else ip.take(6) == TAILSCALE_V6

private fun isPrivate(ip: List<Int>) = ip[0] == 10 || (ip[0] == 172 && ip[1] in 16..31) || (ip[0] == 192 && ip[1] == 168)

/** The app talks to nothing else: private and Tailscale addresses, and names on ts.net. */
fun isOwn(host: String) = ipv4(host)?.let { isTailscale(it) || isPrivate(it) } ?: TAILSCALE_NAME.matches(host)

/** Where the PC is, such as http://100.101.102.103:7717. */
class Pc private constructor(val origin: String, private val host: String) {
    val needsTailscale get() = ipv4(host)?.let(::isTailscale) ?: true

    /** As it stands in a request, such as 100.101.102.103:7717. */
    val address get() = origin.substringAfter("://")

    /** Every other address the same home router could have given the PC since. Only the usual size of a home network is covered. */
    fun neighbours(): List<Pc> {
        val ip = ipv4(host)?.takeUnless { needsTailscale } ?: return emptyList()
        return (1..254).filter { it != ip[3] }.map { last ->
            val other = "${ip[0]}.${ip[1]}.${ip[2]}.$last"
            Pc(origin.replace(host, other), other)
        }
    }

    /** Whether a device with this address is on the same home network. */
    fun isNear(other: String) = !needsTailscale && ipv4(other)?.take(3) == ipv4(host)?.take(3)

    fun owns(url: String) = url == origin || url.startsWith("$origin/")

    companion object {
        /** Null unless [isOwn] allows the address. The code is empty if the link has none. */
        fun parse(link: String): Pair<Pc, String>? {
            val (scheme, name, port, code, _) = LINK.matchEntire(link.trim())?.destructured ?: return null
            val host = name.lowercase()
            val usual = if (scheme == "https") 443 else 80
            val number = if (port.isEmpty()) usual else port.toInt()
            if (!isOwn(host) || number !in 1..65535) return null
            return Pc("$scheme://$host" + if (number == usual) "" else ":$number", host) to code
        }
    }
}

/** Where the PC can be found, best first, and the code that lets a phone in once. */
class Pairing(val pcs: List<Pc>, val code: String) {
    companion object {
        fun parse(link: String): Pairing? {
            val (pc, code) = Pc.parse(link) ?: return null
            val others = LINK.matchEntire(link.trim())!!.groupValues[5].split(',').filter { it.isNotEmpty() }
            return if (code.isEmpty()) null else Pairing(listOf(pc) + others.mapNotNull { Pc.parse("http://$it")?.first }, code)
        }
    }
}

/**
 * The token can approve commands on the PC, so this must never become a data class that prints it.
 * [pcs] are the PC's addresses, the one that worked last first.
 */
class Paired(@Volatile var pcs: List<Pc>, val token: String)

/** What the PC says now. A kind of address it leaves out is kept: Tailscale may only be starting there. */
fun merged(old: List<Pc>, now: List<Pc>) =
    (now + old.filter { known -> now.none { it.needsTailscale == known.needsTailscale } }).distinctBy { it.origin }

/** What a PC that knows this token answers to a challenge at this address. The same as `proof` in src-tauri/src/remote.rs. */
fun proof(token: String, challenge: String, address: String): String {
    fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    val asked = sha("$challenge\n$address".toByteArray())
    return Base64.getUrlEncoder().withoutPadding().encodeToString(sha(sha(token.toByteArray()) + asked))
}

fun ownClient(): OkHttpClient = OkHttpClient.Builder()
    .proxy(Proxy.NO_PROXY)
    .followRedirects(false)
    .connectTimeout(6, TimeUnit.SECONDS)
    // Without Tailscale, any network could answer for a ts.net name with an address of its own.
    .dns(object : Dns {
        override fun lookup(hostname: String) = Dns.SYSTEM.lookup(hostname)
            .filter { ip -> isTailscale(ip.address.map { it.toInt() and 255 }) }
            .ifEmpty { throw UnknownHostException(hostname) }
    })
    .addInterceptor { chain ->
        if (!isOwn(chain.request().url.host)) throw IOException("Not an address of your PC")
        chain.proceed(chain.request())
    }
    .build()

/** How a PC can be reached, or why not. When several addresses fail, the first of these that applies is the one worth telling. */
enum class Reach { OK, OUTDATED, TAILSCALE_OFF, NOT_RUNNING, ONLY_HOME, OFFLINE, NO_ANSWER, STRANGER }

/**
 * Asks whether ClankerGUI is there, and with a token whether it is the PC that gave it: at home, and
 * wherever addresses look alike, something else could answer and be handed the token.
 */
fun reach(http: OkHttpClient, pc: Pc, token: String? = null): Reach = try {
    val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(16).also(SecureRandom()::nextBytes))
    val url = "${pc.origin}/health" + if (token == null) "" else "?proof=$challenge"
    http.newCall(Request.Builder().url(url).build()).execute().use {
        val answer = if (it.isSuccessful) JSONObject(it.peekBody(20_000).string()) else JSONObject()
        val proofs = answer.optJSONArray("proofs")
        when {
            answer.opt("app") != "clankergui" -> Reach.STRANGER
            token == null -> Reach.OK
            proofs == null -> Reach.OUTDATED
            (0 until proofs.length()).any { i -> proofs.opt(i) == proof(token, challenge, pc.address) } -> Reach.OK
            else -> Reach.STRANGER
        }
    }
} catch (_: JSONException) {
    Reach.STRANGER
} catch (e: IOException) {
    val refused = generateSequence<Throwable>(e) { it.cause }.any { "refused" in it.message.orEmpty().lowercase() }
    if (refused) Reach.NOT_RUNNING else Reach.NO_ANSWER
}

/** Where the PC answered. Without that, [reach] is why, and [tried] says whether there was any address to ask. */
class Found(val pc: Pc?, val reach: Reach, val tried: Boolean = true)

private const val HEAD_START = 400L

/** Asks at every address at once. Earlier ones get a head start, so that the better one wins when several work. */
fun find(pcs: List<Pc>, headStart: Long = HEAD_START, ask: (Pc) -> Reach): Found {
    val pool = Executors.newCachedThreadPool()
    val answers = ExecutorCompletionService<Found>(pool)
    pcs.forEachIndexed { i, pc ->
        answers.submit {
            Thread.sleep(i * headStart)
            ask(pc).let { Found(pc.takeIf { _ -> it == Reach.OK }, it) }
        }
    }
    try {
        var reason = Reach.STRANGER
        repeat(pcs.size) {
            val found = answers.take().get()
            if (found.pc != null) return found
            reason = minOf(reason, found.reach)
        }
        return Found(null, reason)
    } finally {
        pool.shutdownNow()
    }
}

private const val AT_ONCE = 64

/** Looks through a home network for the PC, for when its router gave it another address. */
fun sweep(http: OkHttpClient, near: Pc, token: String): Pc? {
    val quick = http.newBuilder().connectTimeout(1, TimeUnit.SECONDS).callTimeout(3, TimeUnit.SECONDS).build()
    val pool = Executors.newFixedThreadPool(AT_ONCE)
    val answers = ExecutorCompletionService<Pc?>(pool)
    val all = near.neighbours()
    all.forEach { pc -> answers.submit { pc.takeIf { reach(quick, it, token) == Reach.OK } } }
    try {
        repeat(all.size) { answers.take().get()?.let { return it } }
        return null
    } finally {
        pool.shutdownNow()
    }
}

/** Trades a pairing code for a token, or null if the PC turns the code down. */
fun pair(http: OkHttpClient, pc: Pc, code: String, name: String): String? {
    val body = JSONObject().put("code", code).put("name", name).toString()
    val request = Request.Builder().url("${pc.origin}/pair").post(body.toRequestBody("application/json".toMediaType())).build()
    return http.newCall(request).execute().use {
        try {
            if (it.isSuccessful) JSONObject(it.peekBody(1000).string()).getString("token") else null
        } catch (_: JSONException) {
            null
        }
    }
}
