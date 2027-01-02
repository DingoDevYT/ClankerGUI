package com.clankergui.phone

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder

private const val LINK = "link"
private const val ASKS = "asks"
private const val ENDS = "ends"
private const val ONGOING = 1
private const val ALERT = 2
private const val OFF = "off"
private const val ANSWER = "answer"
private const val DISMISS = "dismiss"
private const val FIXED = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

/** Keeps the app alive in the background, and turns what the PC says into notifications. */
class AlertService : Service() {
    private val app get() = application as App
    private val manager by lazy { getSystemService(NotificationManager::class.java) }
    private val watcher = ::show
    /** What is up now, by tag, and what was swiped away. */
    private val shown = HashMap<String, Any>()
    private val dismissed = HashSet<String>()
    private var line = ""
    /** True while anyone could read the screen. */
    private var locked = false

    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            locked = when (intent.action) {
                // The lock itself may come a moment later, and go a moment after the phone is unlocked.
                Intent.ACTION_SCREEN_OFF -> true
                Intent.ACTION_USER_PRESENT -> false
                else -> isLocked()
            }
            show()
        }
    }

    private fun isLocked() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    override fun onBind(intent: Intent): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        locked = isLocked()
        for ((id, name, importance) in listOf(
            Triple(LINK, R.string.channel_link, NotificationManager.IMPORTANCE_LOW),
            Triple(ASKS, R.string.channel_asks, NotificationManager.IMPORTANCE_HIGH),
            Triple(ENDS, R.string.channel_ends, NotificationManager.IMPORTANCE_DEFAULT),
        )) {
            manager.createNotificationChannel(NotificationChannel(id, getString(name), importance).apply { setShowBadge(id != LINK) })
        }
        // Left over from before Android closed the app, so they may no longer be true.
        manager.cancelAll()
        registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        })
        app.watchers += watcher
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        line = describe(app.status)
        try {
            startForeground(ONGOING, ongoing(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } catch (_: IllegalStateException) {
            // Android restarted this at a time when it may not run. Opening the app starts it again.
            stopSelf()
            return START_NOT_STICKY
        }
        val about = intent?.data?.pathSegments.orEmpty()
        when (intent?.action) {
            OFF -> app.vault.alerts = false
            DISMISS -> dismissed += about[0]
        }
        app.refresh()
        if (intent?.action == ANSWER) app.answer(Answer(about[0], about[1], about[2]))
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        app.watchers -= watcher
        unregisterReceiver(screen)
        manager.cancelAll()
        super.onDestroy()
    }

    private fun show() {
        if (!app.alerts) return stopSelf()
        val status = app.status
        if (line != describe(status)) {
            line = describe(status)
            manager.notify(ONGOING, ongoing())
        }
        val wanted = if (app.onScreen) emptyMap() else status.asks.associateBy { "ask ${it.id}" } + status.ends.associateBy { "end ${it.chat}" }
        for (tag in shown.keys - wanted.keys) {
            manager.cancel(tag, ALERT)
            shown -= tag
        }
        dismissed.retainAll(wanted.keys)
        for ((tag, alert) in wanted - dismissed) {
            if (shown.put(tag, alert to locked) == alert to locked) continue
            manager.notify(tag, ALERT, if (alert is Ask) asking(tag, alert) else ended(tag, alert as End))
        }
    }

    private fun describe(status: Status) = when {
        status.online -> when (status.working) {
            0 -> getString(R.string.link_quiet)
            else -> resources.getQuantityString(R.plurals.link_working, status.working, status.working)
        }
        status.blocked == Reach.TAILSCALE_OFF -> getString(R.string.link_tailscale_off)
        status.blocked == Reach.ONLY_HOME -> getString(R.string.link_only_home)
        status.blocked == Reach.OUTDATED -> getString(R.string.link_outdated)
        status.blocked != null -> getString(R.string.link_offline)
        else -> getString(R.string.link_searching)
    }

    private fun ongoing() = Notification.Builder(this, LINK)
        .setSmallIcon(R.drawable.ic_face)
        .setColor(getColor(R.color.clank))
        .setContentTitle(line)
        .setContentIntent(open(null))
        .setOngoing(true)
        .setShowWhen(false)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .addAction(button(R.string.alerts_off, toSelf(OFF)).build())
        .build()

    /** All that a locked phone shows. */
    private fun discreet(channel: String, title: Int, chat: String, tag: String) = Notification.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_face)
        .setColor(getColor(R.color.clank))
        .setContentTitle(getString(title))
        .setContentIntent(open(chat))
        .setDeleteIntent(toSelf(DISMISS, tag))
        .setAutoCancel(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(true)

    private fun asking(tag: String, ask: Ask): Notification {
        val public = discreet(ASKS, R.string.needs_you, ask.chat, tag).build()
        // Many phones show private notifications in full on the lock screen, so the details are left out until it is gone.
        if (locked) return public
        val text = when {
            ask.answered -> getString(R.string.sending)
            ask.detail.isBlank() -> getString(R.string.see_chat)
            ask.open -> ask.detail + "\n" + getString(R.string.to_answer)
            ask.whole -> ask.detail
            else -> ask.detail + "…\n" + getString(R.string.see_rest)
        }
        val notification = discreet(ASKS, R.string.needs_you, ask.chat, tag)
            .setPublicVersion(public)
            .setContentTitle(ask.question)
            .setSubText(ask.title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
        if (ask.answered || ask.open) return notification.build()
        // Nothing is allowed from here unless all of it can be read here.
        if (ask.whole) notification.addAction(allow(ask))
        return notification.addAction(button(R.string.say_no, toSelf(ANSWER, ask.chat, ask.id, "deny")).build()).build()
    }

    private fun allow(ask: Ask): Notification.Action =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            button(R.string.allow_once, toSelf(ANSWER, ask.chat, ask.id, "allow")).setAuthenticationRequired(true).build()
        } else {
            button(R.string.allow_once, open(ask.chat)).build()
        }

    private fun ended(tag: String, end: End): Notification {
        val public = discreet(ENDS, R.string.chat_ended, end.chat, tag).build()
        if (locked) return public
        val how = when (end.how) {
            How.FINISHED -> R.string.finished
            How.FAILED -> R.string.failed
            How.GONE -> R.string.gone
        }
        return discreet(ENDS, R.string.chat_ended, end.chat, tag)
            .setPublicVersion(public)
            .setContentTitle(end.title)
            .setContentText(getString(how))
            .build()
    }

    private fun button(label: Int, intent: PendingIntent) = Notification.Action.Builder(null, getString(label), intent)

    private fun open(chat: String?): PendingIntent =
        PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).setData(chat?.let { path(it) }), FIXED)

    private fun toSelf(action: String, vararg about: String): PendingIntent =
        PendingIntent.getForegroundService(this, 0, Intent(this, AlertService::class.java).setAction(action).setData(path(*about)), FIXED)

    /** Intents only count as different if their address differs, so everything goes in there. */
    private fun path(vararg parts: String): Uri = parts.fold(Uri.Builder().scheme("clank")) { uri, part -> uri.appendPath(part) }.build()

    companion object {
        var running = false
            private set
    }
}
