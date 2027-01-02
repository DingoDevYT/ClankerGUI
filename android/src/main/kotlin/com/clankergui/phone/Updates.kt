package com.clankergui.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.SystemClock
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONException
import org.json.JSONObject

private const val SOURCE = "https://github.com/DingoDevYT/ClankerGUI/releases/latest/download"
private const val JOB = 1
private const val SOON = 2
private const val EVERY = 12 * 60 * 60_000L
/** Long enough to tell that the app was put away, and not just left for a moment. */
private const val PAUSE = 60_000L
private const val LOOK_AGAIN = 60 * 60_000L
private const val CHANNEL = "updates"
private const val READY = 3

/** Whether the newest release has a later app than this one. What it says there is written by scripts/release.mjs. */
fun isNewer(about: String, own: Long): Boolean = try {
    JSONObject(about).getLong("versionCode") > own
} catch (_: JSONException) {
    false
}

/**
 * Finds newer versions of the app and installs them. Android only takes an app signed with the same key, so
 * nobody else's can come this way. Not for the main thread.
 */
class Updater(private val context: Context) {
    /** Not the app's own, which only talks to the PC. */
    private val http by lazy { OkHttpClient.Builder().followSslRedirects(false).callTimeout(2, TimeUnit.MINUTES).build() }
    private val own = context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode

    fun isThere() = isNewer(get("phone.json") { it.string() }.orEmpty(), own)

    /** Android ends the app to put the new one in its place, unless [stillWanted] says no once it is here. */
    fun install(stillWanted: () -> Boolean = { true }) {
        val apk = File(context.cacheDir, "update.apk")
        get("ClankerGUI.apk") { body -> apk.outputStream().use { body.byteStream().copyTo(it) } } ?: throw IOException("It is not there.")
        // A release that says more than it holds would otherwise come again and again.
        if ((context.packageManager.getPackageArchiveInfo(apk.path, 0)?.longVersionCode ?: 0) > own && stillWanted()) hand(apk)
        apk.delete()
    }

    /** Null if it is not there, as with releases from before phones looked for it. */
    private fun <T> get(name: String, read: (okhttp3.ResponseBody) -> T): T? =
        http.newCall(Request.Builder().url("$SOURCE/$name").build()).execute().use { if (it.isSuccessful) it.body?.let(read) else null }

    private fun hand(apk: File) {
        val installer = context.packageManager.packageInstaller
        installer.mySessions.forEach { installer.abandonSession(it.sessionId) }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val changeable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val answer = PendingIntent.getBroadcast(context, 0, Intent(context, Installed::class.java), PendingIntent.FLAG_UPDATE_CURRENT or changeable)
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite("app", 0, apk.length()).use { to ->
                apk.inputStream().use { it.copyTo(to) }
                session.fsync(to)
            }
            session.commit(answer.intentSender)
        }
    }
}

/** Keeps the app up to date by itself: twice a day, and shortly after it was used, but never while it is on screen. */
class Updates : JobService() {
    private val app get() = application as App
    private val worker = Executors.newSingleThreadExecutor()

    override fun onStartJob(job: JobParameters): Boolean {
        worker.execute {
            val again = try {
                update()
            } catch (_: IOException) {
                true
            }
            jobFinished(job, again)
        }
        return true
    }

    override fun onStopJob(job: JobParameters) = true

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }

    /** True if it is worth another try soon. */
    private fun update(): Boolean {
        val updater = Updater(this)
        if (!updater.isThere()) return false
        // The new one takes this one's place at once.
        if (app.onScreen) return true
        updater.install { !app.onScreen }
        return false
    }

    companion object {
        private var lookedAt = -LOOK_AGAIN

        private fun job(context: Context, id: Int) =
            JobInfo.Builder(id, ComponentName(context, Updates::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)

        fun schedule(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (jobs.getPendingJob(JOB) == null) jobs.schedule(job(context, JOB).setPeriodic(EVERY).setPersisted(true).build())
        }

        /** The app was put away, which is a good moment to look. */
        fun soon(context: Context) {
            if (SystemClock.elapsedRealtime() - lookedAt < LOOK_AGAIN) return
            lookedAt = SystemClock.elapsedRealtime()
            context.getSystemService(JobScheduler::class.java).schedule(job(context, SOON).setMinimumLatency(PAUSE).build())
        }
    }
}

/** Hears how installing went. Where Android wants a yes, mostly the first time, it asks at once or by way of a notification. */
class Installed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, 0) != PackageInstaller.STATUS_PENDING_USER_ACTION) return
        @Suppress("DEPRECATION") // The replacement needs Android 13, and is broken there.
        val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
        if ((context.applicationContext as App).onScreen) return context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(context, READY, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val ready = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_face)
            .setColor(context.getColor(R.color.clank))
            .setContentTitle(context.getString(R.string.update_ready))
            .setContentText(context.getString(R.string.update_tap))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
        manager.notify(READY, ready.build())
    }
}
