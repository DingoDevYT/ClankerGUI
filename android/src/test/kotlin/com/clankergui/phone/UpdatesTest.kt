package com.clankergui.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatesTest {
    @Test
    fun `only a later version is worth fetching`() {
        assertTrue(isNewer("""{"versionCode":5,"versionName":"1.4"}""", 4))
        for (about in listOf("""{"versionCode":4}""", """{"versionCode":3}""", "{}", "", "<html>Not found</html>")) assertFalse(about, isNewer(about, 4))
    }
}
