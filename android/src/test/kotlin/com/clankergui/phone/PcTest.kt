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
        assertEquals("http://100.101.102.103:7717" to CODE, pairing.pcs.single().origin to pairing.code)
        val both = Pairing.parse("http://My-PC.tail1a2b.ts.net:7717/#pair=$CODE&at=192.168.1.20:7717,evil.com:7717")!!
        assertEquals(CODE to listOf("http://my-pc.tail1a2b.ts.net:7717", "http://192.168.1.20:7717"), both.code to both.pcs.map(Pc::origin))
    }

    private fun pc(host: String) = Pc.parse("http://$host:7717")!!.first

    @Test
    fun `the first address that works wins, and a better one gets a head start`() {
        val (road, home) = pc("100.64.0.1") to pc("192.168.1.20")
        fun found(vararg reaches: Pair<Pc, Reach>) = find(reaches.map { it.first }, 60) { asked -> reaches.first { it.first === asked }.second }
        assertEquals(road, found(road to Reach.OK, home to Reach.OK).pc)
        assertEquals(home, found(road to Reach.NO_ANSWER, home to Reach.OK).pc)
        val slow = find(listOf(road, home), 60) { if (it === road) Reach.OK.also { Thread.sleep(400) } else Reach.OK }
        assertEquals(home, slow.pc)
        val nothing = found(road to Reach.NOT_RUNNING, home to Reach.STRANGER)
        assertEquals(null to Reach.NOT_RUNNING, nothing.pc to nothing.reach)
    }

    @Test
    fun `only the PC that knows the token can prove it, and only for its own address`() {
        // The same line is in the tests of src-tauri/src/remote.rs.
        assertEquals("tDaU0mvlS3tyxfcT_2DIqDac2qJoY47kNSdsT42u1os", proof("secret", "abc", "100.64.0.1:7717"))
        val others = listOf(proof("other", "abc", "100.64.0.1:7717"), proof("secret", "abd", "100.64.0.1:7717"), proof("secret", "abc", "192.168.1.20:7717"))
        assertFalse("tDaU0mvlS3tyxfcT_2DIqDac2qJoY47kNSdsT42u1os" in others)
    }

    @Test
    fun `new addresses take the place of old ones of the same kind`() {
        fun origins(old: List<String>, now: List<String>) = merged(old.map(::pc), now.map(::pc)).map(Pc::address)
        assertEquals(listOf("192.168.1.31:7717"), origins(listOf("192.168.1.20"), listOf("192.168.1.31")))
        // Tailscale is still starting on the PC.
        assertEquals(listOf("192.168.1.31:7717", "100.64.0.1:7717"), origins(listOf("100.64.0.1", "192.168.1.20"), listOf("192.168.1.31")))
        assertEquals(listOf("100.64.0.1:7717", "192.168.1.20:7717"), origins(listOf("192.168.1.20"), listOf("100.64.0.1", "192.168.1.20")))
    }

    @Test
    fun `looks around only on a home network`() {
        val near = pc("192.168.1.20").neighbours()
        assertEquals(253, near.size)
        assertEquals("http://192.168.1.1:7717" to "http://192.168.1.254:7717", near.first().origin to near.last().origin)
        assertEquals(emptyList<Pc>(), pc("100.64.0.1").neighbours())
        assertTrue(pc("192.168.1.20").isNear("192.168.1.77"))
        assertFalse(pc("192.168.1.20").isNear("192.168.2.77") || pc("100.64.0.1").isNear("100.64.0.7"))
    }

    @Test
    fun `needs a code to pair`() {
        for (end in listOf("", "/", "/#pair=", "/#pair=short", "/#pair=$CODE&x=1", "/#pair=$CODE&at=", "/#pair=$CODE&at=http://10.0.0.1", "/#pair=$CODE#", "/#PAIR=$CODE", "/x#pair=$CODE", "/?a#pair=$CODE")) {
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
