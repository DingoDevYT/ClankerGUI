package com.clankergui.phone

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Application
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.net.NetworkInterface
import java.net.SocketException
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val SWEEP_AGAIN = 60_000L

/** Everything that outlives a single screen: the paired PC, the link to it and what it last said. */
class App : Application() {
    private val main = Handler(Looper.getMainLooper())
    private val serial by lazy { Handler(HandlerThread("link").apply { start() }.looper) }
    private val alarm by lazy { Alarm(this, serial) }
    private val awake by lazy {
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "clankergui:link").apply { setReferenceCounted(false) }
    }
    private val link: Link by lazy {
        Link(http, alarm, { serial.post(it) }, SystemClock::elapsedRealtime, ::look, ::changed, ::moved) { from ->
            main.post { if (vault.paired === from) forget(refused = true) }
        }
    }

    private val seekers = Executors.newCachedThreadPool()
    private var sweptAt = -SWEEP_AGAIN

    val http by lazy(::ownClient)
    val vault by lazy { Vault(this) }
    val network: Networks by lazy { Networks(this, serial) { sameNetwork -> link.wake(replace = !sameNetwork) } }

    /** Called on the main thread after [status], the pairing or the alerts change. */
    val watchers = mutableSetOf<() -> Unit>()
    var status = Status()
        private set
    /** The PC no longer knows this phone. */
    var refused = false
        private set
    var onScreen = false
        set(value) {
            field = value
            if (!value) Updates.soon(this)
            refresh()
        }

    val canNotify get() = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    val alerts get() = vault.paired != null && vault.alerts && canNotify

    override fun onCreate() {
        super.onCreate()
        network.watch()
        Updates.schedule(this)
    }

    /** Asks at every address that could work right now, and why not if none does. Not for the main thread. */
    fun find(pcs: List<Pc>, token: String?): Found {
        val obstacles = pcs.associateWith(network::obstacle)
        val open = pcs.filter { obstacles[it] == null }
        if (open.isEmpty()) return Found(null, obstacles.values.filterNotNull().min(), tried = false)
        val found = find(open) { reach(http, it, token) }
        if (found.pc != null) return found
        token?.let { sweep(pcs, it) }?.let { return Found(it, Reach.OK) }
        val reasons = listOf(found.reach) + obstacles.values.filterNotNull()
        val homeOnly = Reach.ONLY_HOME.takeIf { found.reach == Reach.NO_ANSWER && pcs.none { it.needsTailscale } }
        return Found(null, homeOnly ?: reasons.min())
    }

    /** Only at home, only with someone waiting, and only now and then. */
    private fun sweep(pcs: List<Pc>, token: String): Pc? {
        val now = SystemClock.elapsedRealtime()
        val near = pcs.find { pc -> network.own().any(pc::isNear) } ?: return null
        synchronized(this) {
            if (!onScreen || now - sweptAt < SWEEP_AGAIN) return null
            sweptAt = now
        }
        return sweep(http, near, token)
    }

    private fun look(paired: Paired, done: (Found) -> Unit) {
        seekers.execute {
            val found = find(paired.pcs, paired.token)
            serial.post { done(found) }
        }
    }

    private fun moved(paired: Paired, now: List<Pc>) {
        main.post {
            val next = merged(paired.pcs, now)
            if (vault.paired === paired && next.map(Pc::origin) != paired.pcs.map(Pc::origin)) {
                paired.pcs = next
                vault.save()
            }
        }
    }

    fun pairedWith(paired: Paired) {
        vault.paired = paired
        refused = false
        refresh()
    }

    fun forget(refused: Boolean = false) {
        vault.paired = null
        this.refused = refused
        refresh()
    }

    fun answer(answer: Answer) {
        serial.post { link.answer(answer) }
    }

    /** Keeps the link up while it is of use: with the app on screen, or with alerts on. */
    fun refresh() {
        val (paired, screen) = vault.paired.takeIf { onScreen || alerts } to onScreen
        serial.post { link.use(paired, screen) }
        if (alerts && !AlertService.running) {
            try {
                startForegroundService(Intent(this, AlertService::class.java))
            } catch (_: IllegalStateException) {
                // Android refuses this from the background. Opening the app starts it again.
            }
        }
        watchers.toList().forEach { it() }
    }

    /** Android woke the app: a restart of the phone, an update, or [Alarm]. */
    fun nudge() {
        awake.acquire(CONNECT_LIMIT)
        refresh()
        serial.post(alarm::ring)
    }

    private fun changed(status: Status) {
        if (awake.isHeld) awake.release()
        main.post {
            this.status = status
            watchers.toList().forEach { it() }
        }
    }
}

@SuppressLint("UnsafeProtectedBroadcastReceiver") // It is not exported, so only Android and this app can reach it.
class Nudge : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = (context.applicationContext as App).nudge()
}

/** A plain delay stands still while the phone sleeps, so an alarm backs it up. */
class Alarm(context: Context, private val handler: Handler) : Timer {
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val nudge = PendingIntent.getBroadcast(context, 0, Intent(context, Nudge::class.java), PendingIntent.FLAG_IMMUTABLE)
    private val onTime = Runnable(::ring)
    private var action: (() -> Unit)? = null
    private var at = 0L

    override fun set(ms: Long, action: () -> Unit) {
        this.action = action
        at = SystemClock.elapsedRealtime() + ms
        handler.removeCallbacks(onTime)
        handler.postDelayed(onTime, ms)
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, nudge)
    }

    override fun clear() {
        action = null
        handler.removeCallbacks(onTime)
        alarms.cancel(nudge)
    }

    fun ring() {
        val due = action.takeIf { SystemClock.elapsedRealtime() >= at } ?: return
        clear()
        due()
    }
}

private val WAYS = listOf(
    NetworkCapabilities.TRANSPORT_WIFI,
    NetworkCapabilities.TRANSPORT_CELLULAR,
    NetworkCapabilities.TRANSPORT_ETHERNET,
    NetworkCapabilities.TRANSPORT_BLUETOOTH,
    NetworkCapabilities.TRANSPORT_VPN,
)

/** Follows the network this app uses, which is Tailscale's own while Tailscale is on. */
class Networks(context: Context, private val handler: Handler, private val changed: (sameNetwork: Boolean) -> Unit) : ConnectivityManager.NetworkCallback() {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private var network: Network? = null
    /** Such as Wi-Fi, mobile data and VPN. Empty means offline. */
    @Volatile
    private var ways = emptySet<Int>()

    fun watch() {
        ways = waysOf(manager.getNetworkCapabilities(manager.activeNetwork))
        manager.registerDefaultNetworkCallback(this, handler)
    }

    fun obstacle(pc: Pc): Reach? = when {
        ways.isEmpty() -> Reach.OFFLINE
        // Any other network could claim a Tailscale address and be handed the token.
        pc.needsTailscale && NetworkCapabilities.TRANSPORT_VPN !in ways -> Reach.TAILSCALE_OFF
        else -> null
    }

    /** This phone's own addresses. */
    fun own(): List<String> = try {
        NetworkInterface.getNetworkInterfaces().asSequence().flatMap { it.inetAddresses.asSequence() }.mapNotNull { it.hostAddress }.toList()
    } catch (_: SocketException) {
        emptyList()
    }

    private fun waysOf(found: NetworkCapabilities?) = WAYS.filter { found?.hasTransport(it) == true }.toSet()

    override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
        val now = waysOf(networkCapabilities)
        val same = network == this.network
        if (same && now == ways) return
        this.network = network
        ways = now
        changed(same)
    }

    override fun onLost(network: Network) {
        this.network = null
        ways = emptySet()
        changed(false)
    }
}

/** Keeps the pairing, encrypted with a key that never leaves this phone. */
class Vault(context: Context) {
    private val prefs = context.getSharedPreferences("pc", Context.MODE_PRIVATE)

    var alerts: Boolean
        get() = prefs.getBoolean("alerts", true)
        set(value) = prefs.edit().putBoolean("alerts", value).apply()

    var paired: Paired? = prefs.getString("paired", null)?.let(::open)
        set(value) {
            field = value
            save()
        }

    /** After the addresses in [paired] have changed. */
    fun save() = prefs.edit().putString("paired", paired?.let(::seal)).apply()

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("pairing", null) as SecretKey?)?.let { return it }
        val use = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder("pairing", use)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance("AES", "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    private fun seal(paired: Paired): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal("${paired.pcs.joinToString(" ", transform = Pc::origin)}\n${paired.token}".toByteArray()), Base64.NO_WRAP)
    }

    private fun open(sealed: String): Paired? = try {
        val bytes = Base64.decode(sealed, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12)) }
        val (origins, token) = String(cipher.doFinal(bytes, 12, bytes.size - 12)).split('\n')
        origins.split(' ').mapNotNull { Pc.parse(it)?.first }.takeIf { it.isNotEmpty() }?.let { Paired(it, token) }
    } catch (_: Exception) {
        // Android drops the key in rare cases, such as a restore. Pairing again fixes it.
        null
    }
}
