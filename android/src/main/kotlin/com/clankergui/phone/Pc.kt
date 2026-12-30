package com.clankergui.phone

import java.io.IOException
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject

private val LINK = Regex("(https?)://([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?/?(?:#pair=([A-Za-z0-9_-]{16,128}))?")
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

    fun owns(url: String) = url == origin || url.startsWith("$origin/")

    companion object {
        /** Null unless [isOwn] allows the address. The code is empty if the link has none. */
        fun parse(link: String): Pair<Pc, String>? {
            val (scheme, name, port, code) = LINK.matchEntire(link.trim())?.destructured ?: return null
            val host = name.lowercase()
            val usual = if (scheme == "https") 443 else 80
            val number = if (port.isEmpty()) usual else port.toInt()
            if (!isOwn(host) || number !in 1..65535) return null
            return Pc("$scheme://$host" + if (number == usual) "" else ":$number", host) to code
        }
    }
}

class Pairing(val pc: Pc, val code: String) {
    companion object {
        fun parse(link: String) = Pc.parse(link)?.let { (pc, code) -> if (code.isEmpty()) null else Pairing(pc, code) }
    }
}

/** The token can approve commands on the PC, so this must never become a data class that prints it. */
class Paired(val pc: Pc, val token: String)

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

enum class Reach { OK, OFFLINE, TAILSCALE_OFF, NOT_RUNNING, NO_ANSWER, STRANGER }

/** Asks the PC whether ClankerGUI is there. */
fun reach(http: OkHttpClient, pc: Pc): Reach = try {
    http.newCall(Request.Builder().url("${pc.origin}/health").build()).execute().use {
        val ours = it.isSuccessful && JSONObject(it.peekBody(1000).string()).opt("app") == "clankergui"
        if (ours) Reach.OK else Reach.STRANGER
    }
} catch (_: JSONException) {
    Reach.STRANGER
} catch (e: IOException) {
    val refused = generateSequence<Throwable>(e) { it.cause }.any { "refused" in it.message.orEmpty().lowercase() }
    if (refused) Reach.NOT_RUNNING else Reach.NO_ANSWER
}

/** Trades a pairing code for a token, or null if the PC turns the code down. */
fun pair(http: OkHttpClient, pairing: Pairing, name: String): String? {
    val body = JSONObject().put("code", pairing.code).put("name", name).toString()
    val request = Request.Builder().url("${pairing.pc.origin}/pair").post(body.toRequestBody("application/json".toMediaType())).build()
    return http.newCall(request).execute().use {
        try {
            if (it.isSuccessful) JSONObject(it.peekBody(1000).string()).getString("token") else null
        } catch (_: JSONException) {
            null
        }
    }
}
