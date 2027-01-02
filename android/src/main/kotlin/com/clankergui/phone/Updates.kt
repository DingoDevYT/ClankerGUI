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
private const val EVERY = 12 * 60 * 60_000L
private const val CHANNEL = "updates"
private const val READY = 3

/** Whether the newest release has a later app than this one. What it says there is written by scripts/release.mjs. */
fun isNewer(about: String, own: Long): Boolean = try {
    JSONObject(about).getLong("versionCode") > own
} catch (_: JSONException) {
    false
}

/**
 * Keeps the app up to date, twice a day and never while it is on screen. Android only takes an app signed
 * with the same key, so nobody else's can come this way.
 */
class Updates : JobService() {
    private val app get() = application as App
    private val worker = Executors.newSingleThreadExecutor()
    /** Not the app's own, which only talks to the PC. */
    private val http by lazy { OkHttpClient.Builder().followSslRedirects(false).callTimeout(2, TimeUnit.MINUTES).build() }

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
        val own = packageManager.getPackageInfo(packageName, 0).longVersionCode
        if (!isNewer(get("phone.json") { it.string() } ?: return false, own)) return false
        // The new one takes this one's place at once.
        if (app.onScreen) return true
        val apk = File(cacheDir, "update.apk")
        get("ClankerGUI.apk") { body -> apk.outputStream().use { body.byteStream().copyTo(it) } } ?: return true
        // A release that says more than it holds would otherwise come again and again.
        if ((packageManager.getPackageArchiveInfo(apk.path, 0)?.longVersionCode ?: 0) > own && !app.onScreen) install(apk)
        apk.delete()
        return false
    }

    /** Null if it is not there, as with releases from before phones looked for it. */
    private fun <T> get(name: String, read: (okhttp3.ResponseBody) -> T): T? =
        http.newCall(Request.Builder().url("$SOURCE/$name").build()).execute().use { if (it.isSuccessful) it.body?.let(read) else null }

    private fun install(apk: File) {
        val installer = packageManager.packageInstaller
        installer.mySessions.forEach { installer.abandonSession(it.sessionId) }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(packageName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val changeable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val answer = PendingIntent.getBroadcast(this, 0, Intent(this, Installed::class.java), PendingIntent.FLAG_UPDATE_CURRENT or changeable)
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite("app", 0, apk.length()).use { to ->
                apk.inputStream().use { it.copyTo(to) }
                session.fsync(to)
            }
            session.commit(answer.intentSender)
        }
    }

    companion object {
        fun schedule(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (jobs.getPendingJob(JOB) != null) return
            val job = JobInfo.Builder(JOB, ComponentName(context, Updates::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(EVERY)
                .setPersisted(true)
            jobs.schedule(job.build())
        }
    }
}

/** Hears how installing went. Where Android wants a yes, mostly the first time, a notification asks for it. */
class Installed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, 0) != PackageInstaller.STATUS_PENDING_USER_ACTION) return
        @Suppress("DEPRECATION") // The replacement needs Android 13, and is broken there.
        val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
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
