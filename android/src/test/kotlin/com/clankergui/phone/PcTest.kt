package com.clankergui.phone

import java.io.IOException
import java.net.UnknownHostException
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val CODE = "k3VbR0x9-_aZ41LmQpTn2w"

class PcTest {
    private fun origin(link: String) = Pc.parse(link)?.first?.origin

    @Test
    fun `reads the link in the code`() {
        val pairing = Pairing.parse(" http://100.101.102.103:7717/#pair=$CODE\n")!!
        assertEquals("http://100.101.102.103:7717" to CODE, pairing.pc.origin to pairing.code)
        assertEquals("http://my-pc.tail1a2b.ts.net:7717", Pairing.parse("http://My-PC.tail1a2b.ts.net:7717/#pair=$CODE")!!.pc.origin)
    }

    @Test
    fun `needs a code to pair`() {
        for (end in listOf("", "/", "/#pair=", "/#pair=short", "/#pair=$CODE&x=1", "/#pair=$CODE#", "/#PAIR=$CODE", "/x#pair=$CODE", "/?a#pair=$CODE")) {
            assertNull(end, Pairing.parse("http://100.101.102.103:7717$end"))
        }
    }

    @Test
    fun `allows private, Tailscale and ts net addresses only`() {
        for (host in listOf("10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.20", "100.64.0.0", "100.127.255.255", "pc.tail1a2b.ts.net")) {
            assertEquals("http://$host:7717", origin("http://$host:7717"))
            assertEquals("https://$host", origin("https://$host/"))
        }
        val strangers = listOf(
            "8.8.8.8", "100.63.255.255", "100.128.0.0", "172.15.0.1", "172.32.0.1", "192.169.1.1", "127.0.0.1", "0.0.0.0", "169.254.1.1",
            "localhost", "evil.com", "pc", "",
        )
        for (host in strangers) assertNull(host, origin("http://$host:7717"))
    }

    @Test
    fun `is not fooled by addresses that look right`() {
        val tricks = listOf(
            "http://100.64.0.1@evil.com", "http://100.64.0.1:7717@evil.com/", "http://user@100.64.0.1", "http://evil.com#100.64.0.1", "http://evil.com/100.64.0.1",
            "http://100.64.0.1.evil.com", "http://100.64.0.1\\.evil.com", "http://100.64.0.1%2eevil.com", "http://evil.com\\@100.64.0.1", "http:/\\100.64.0.1",
            "http://100.64.1", "http://0x64.64.0.1", "http://0144.64.0.1", "http://100.064.0.1", "http://1681915905", "http://100.64.0.1.", "http://100.64.0.256",
            "http://+10.0.0.1", "http://１０.0.0.1", "http://10.0.0.1:0", "http://10.0.0.1:65536", "http://10.0.0.1:", "http://10.0.0.1:77 17",
            "http://[::1]:7717", "http://[::ffff:100.64.0.1]:7717", "http://[::ffff:8.8.8.8]", "http://[fd7a:115c:a1e0::1]:7717", "http://[fd00::1%25eth0]",
            "http://ts.net", "http://tail1a2b.ts.net", "http://pc.tail1a2b.ts.net.evil.com", "http://evilts.net", "http://pc.evil-ts.net", "http://pc.tail.ts.network",
            "http://pc.tail1a2b.ts.net.", "http://pc..ts.net", "http://-pc.tail1a2b.ts.net", "http://pc.tail1a2b.tѕ.net", "http://pc_1.tail.ts.net",
            "ftp://100.64.0.1", "javascript://100.64.0.1/%0aalert(1)", "file:///100.64.0.1", "//100.64.0.1", "100.64.0.1:7717", "intent://100.64.0.1",
            "http://100.64.0.1\nhttp://evil.com", "x http://100.64.0.1",
        )
        for (link in tricks) assertNull(link, Pc.parse(link))
    }

    @Test
    fun `knows its own pages`() {
        val pc = Pc.parse("http://100.64.0.1:7717")!!.first
        for (url in listOf("http://100.64.0.1:7717", "http://100.64.0.1:7717/", "http://100.64.0.1:7717/preview/x#a")) assertTrue(url, pc.owns(url))
        for (url in listOf("http://100.64.0.1:77170/", "http://100.64.0.1/", "https://100.64.0.1:7717/", "http://100.64.0.1:7717@evil.com/", "http://100.64.0.1:7717.evil.com/")) {
            assertFalse(url, pc.owns(url))
        }
        assertEquals("http://10.0.0.1", origin("http://10.0.0.1:80/"))
    }

    @Test
    fun `knows what needs Tailscale`() {
        val needs = listOf("100.64.0.1", "pc.tail1a2b.ts.net", "192.168.1.20", "10.1.1.1").map { Pc.parse("http://$it")!!.first.needsTailscale }
        assertEquals(listOf(true, true, false, false), needs)
    }

    @Test
    fun `sends no request anywhere else`() {
        for (url in listOf("http://evil.com/", "http://127.0.0.1:9/", "http://[fd7a:115c:a1e0::1]/")) {
            val error = assertThrows(IOException::class.java) { ownClient().newCall(Request.Builder().url(url).build()).execute() }
            assertEquals("Not an address of your PC", error.message)
        }
    }

    @Test
    fun `a name that leads outside Tailscale leads nowhere`() {
        assertThrows(UnknownHostException::class.java) { ownClient().dns.lookup("localhost") }
    }
}
