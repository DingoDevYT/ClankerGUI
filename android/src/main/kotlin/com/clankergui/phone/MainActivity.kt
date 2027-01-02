package com.clankergui.phone

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import java.io.IOException
import java.util.concurrent.Executors
import org.json.JSONObject

private const val TAILSCALE = "com.tailscale.ipn"
private const val WEBVIEW = "com.google.android.webview"
private const val PHONE = "com.clankergui.phone.PHONE"
/** The page can open the "On this phone" screen by going here. */
private const val PHONE_LINK = "clankergui://phone"
private const val RETRY = 4_000L
/** The browser itself would wait for minutes. */
private const val LOAD_LIMIT = 20_000L
private const val PICK = 1

/** What the person is after: their chats, pairing with a PC, or this phone's own settings. */
private enum class Place { CHATS, PAIR, PHONE }

private enum class Load { NONE, LOADING, DONE }

class MainActivity : Activity() {
    private val app get() = application as App
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val retry = Runnable(::go)
    private val giveUp = Runnable { if (load == Load.LOADING) stumble() }
    private val watcher = ::onChange
    private val root by lazy { findViewById<FrameLayout>(R.id.root) }
    private val screen by lazy { findViewById<View>(R.id.screen) }

    private var place = Place.CHATS
    private var pairing: Pairing? = null
    private var chat: String? = null
    private var busy = false
    private var web: WebView? = null
    /** Where the page came from. */
    private var at: Pc? = null
    private var load = Load.NONE
    private var files: ValueCallback<Array<Uri>>? = null
    /** Whether a newer version of this app is out. Null until somebody has looked. */
    private var newer: Boolean? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.main)
        if (savedInstanceState == null) follow(intent)
        app.watchers += watcher
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        follow(intent)
        if (app.onScreen) go()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // The screens are kept when the phone turns, so the space beside them has to be set again.
        val side = resources.getDimensionPixelSize(R.dimen.side)
        findViewById<View>(R.id.content).run { setPadding(side, paddingTop, side, paddingBottom) }
    }

    private fun follow(intent: Intent) {
        chat = intent.data?.pathSegments?.firstOrNull() ?: chat
        place = if (intent.action == PHONE) Place.PHONE else Place.CHATS
    }

    override fun onStart() {
        super.onStart()
        app.onScreen = true
        web?.run {
            onResume()
            resumeTimers()
        }
        go()
    }

    override fun onStop() {
        main.removeCallbacks(retry)
        web?.run {
            onPause()
            pauseTimers()
        }
        app.onScreen = false
        super.onStop()
    }

    override fun onDestroy() {
        app.watchers -= watcher
        worker.shutdown()
        closePage()
        super.onDestroy()
    }

    @Deprecated("The replacement needs Android 13")
    override fun onBackPressed() {
        when {
            place != Place.CHATS && app.vault.paired != null -> goTo(Place.CHATS)
            screen.visibility != View.VISIBLE && web?.canGoBack() == true -> web?.goBack()
            else -> moveTaskToBack(true)
        }
    }

    private fun onChange() {
        if (app.vault.paired == null && web != null) {
            closePage()
            WebStorage.getInstance().deleteAllData()
            goTo(Place.CHATS)
        } else if (place == Place.CHATS && load == Load.NONE && app.status.online) {
            go()
        } else if (load == Load.DONE) {
            app.status.pc?.let(::move)
        }
    }

    /** The app's own line now runs to another address. The page goes along if its own has stopped working. */
    private fun move(to: Pc) {
        val from = at ?: return
        val paired = app.vault.paired ?: return
        if (busy || from.origin == to.origin) return
        busy = true
        worker.execute {
            val works = app.network.obstacle(from) == null && reach(app.http, from, paired.token) == Reach.OK
            main.post {
                busy = false
                if (isDestroyed || works || at !== from || app.vault.paired !== paired) return@post
                // The page notes the open chat in its address, for this moment.
                chat = chat ?: web?.url?.let(Uri::parse)?.fragment?.takeIf { it.startsWith("at=") }?.drop(3)
                closePage()
                go()
            }
        }
    }

    private fun goTo(place: Place) {
        this.place = place
        newer = null
        pairing = null
        go()
    }

    /** Takes one step from wherever things stand towards where the person wants to be. */
    private fun go() {
        main.removeCallbacks(retry)
        val paired = app.vault.paired
        val pairing = pairing
        when {
            pairing != null -> connect(pairing.pcs, null)
            place == Place.PAIR || paired == null -> showPairing()
            place == Place.PHONE -> showPhone(paired)
            load == Load.DONE -> showPage()
            load == Load.NONE -> connect(paired.pcs, paired.token)
        }
    }

    private fun connect(pcs: List<Pc>, known: String?) {
        if (busy) return
        busy = true
        val code = pairing
        val name = "${Build.MANUFACTURER} ${Build.MODEL}".replaceFirstChar(Char::uppercase)
        worker.execute {
            var found = app.find(pcs, known)
            var token: String? = null
            val pc = found.pc
            if (pc != null && code != null) {
                try {
                    token = pair(app.http, pc, code.code, name)
                } catch (_: IOException) {
                    found = Found(null, Reach.NO_ANSWER)
                }
            }
            main.post {
                busy = false
                if (!isDestroyed) connected(pcs, known, code, found, token)
            }
        }
    }

    private fun connected(pcs: List<Pc>, known: String?, code: Pairing?, found: Found, token: String?) {
        val paired = app.vault.paired
        val pc = found.pc
        when {
            code !== pairing || (code == null && (paired?.token !== known || place != Place.CHATS)) -> go()
            pc == null -> showTrouble(found.reach, pcs.any { it.needsTailscale })
            code == null -> loadPage(paired!!, pc)
            token == null -> {
                pairing = null
                showPairing(getString(R.string.old_code))
            }
            else -> {
                closePage()
                app.pairedWith(Paired(listOf(pc) + pcs.filter { it !== pc }, token))
                goTo(Place.CHATS)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !app.canNotify) {
                    requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 0)
                }
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) = app.refresh()

    // The page

    private fun loadPage(paired: Paired, pc: Pc) {
        if (WebView.getCurrentWebViewPackage() == null || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            return show(R.drawable.clank_worried, R.string.old_webview_title, getString(R.string.old_webview), Choice(R.string.update) { openStore(WEBVIEW) })
        }
        main.removeCallbacks(giveUp)
        main.postDelayed(giveUp, LOAD_LIMIT)
        if (at?.origin != pc.origin) closePage()
        load = Load.LOADING
        at = pc
        val page = web ?: createPage(pc).also {
            web = it
            root.addView(it, 0)
            // Runs in the page before its own code, which looks for the token there.
            val signIn = "if (self === top) localStorage.setItem('token', ${JSONObject.quote(paired.token)})"
            WebViewCompat.addDocumentStartJavaScript(it, signIn, setOf(pc.origin))
        }
        page.loadUrl(address(pc))
    }

    private fun address(pc: Pc) = "${pc.origin}/" + chat?.let { "#chat=${Uri.encode(it)}" }.orEmpty().also { chat = null }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createPage(pc: Pc) = WebView(this).apply {
        setBackgroundColor(getColor(R.color.graphite))
        overScrollMode = View.OVER_SCROLL_NEVER
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.userAgentString += " ClankerGUI"
        webViewClient = Page(pc)
        webChromeClient = Picker()
        setDownloadListener { url, _, disposition, _, _ -> if (pc.owns(url)) keep(Uri.parse(url), disposition) }
        WebView.setWebContentsDebuggingEnabled(false)
        // onStop() pauses every page at once, including ones made later.
        resumeTimers()
    }

    /** Saves a file Claude handed over. Android carries on with it by itself, and says when it is there. */
    private fun keep(url: Uri, disposition: String?) {
        val name = Uri.decode(disposition.orEmpty().substringAfter("UTF-8''", "file")).replace('/', '_')
        val request = DownloadManager.Request(url)
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        getSystemService(DownloadManager::class.java).enqueue(request)
        Toast.makeText(this, getString(R.string.saving, name), Toast.LENGTH_SHORT).show()
    }

    private fun showPage() {
        screen.visibility = View.GONE
        // Only the part after the # differs, so the page stays loaded.
        if (chat != null) at?.let { web?.loadUrl(address(it)) }
    }

    private fun stumble() {
        load = Load.NONE
        app.vault.paired?.let { paired -> if (place == Place.CHATS) showTrouble(Reach.NO_ANSWER, paired.pcs.any { it.needsTailscale }) }
    }

    private fun closePage() {
        load = Load.NONE
        at = null
        web?.let {
            root.removeView(it)
            it.destroy()
        }
        web = null
    }

    private inner class Page(private val pc: Pc) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            when {
                pc.owns(url.toString()) -> return false
                request.isForMainFrame && url.toString() == PHONE_LINK -> goTo(Place.PHONE)
                // Frames hold pages Claude made, which may not open the browser by themselves.
                url.scheme in setOf("http", "https", "mailto") && (request.isForMainFrame || request.hasGesture()) -> openOutside(url)
            }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            // Previews may load libraries over https, as the PC's content security policy allows.
            val allowed = pc.owns(url.toString()) || url.scheme !in setOf("http", "https") || (url.scheme == "https" && !request.isForMainFrame)
            return if (allowed) null else WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), "".byteInputStream())
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            // A page saying that loading failed is drawn as well, after the error below.
            if (load != Load.LOADING) return
            load = Load.DONE
            go()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) stumble()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
            if (request.isForMainFrame) stumble()
        }

        /** Android ends the page's process when memory runs short, and would end the app with it. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            closePage()
            if (app.onScreen) go()
            return true
        }
    }

    private inner class Picker : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            files?.onReceiveValue(null)
            files = callback
            val pick = Intent(Intent.ACTION_GET_CONTENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(params.acceptTypes.firstOrNull { '/' in it } ?: "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            try {
                startActivityForResult(pick, PICK)
            } catch (_: ActivityNotFoundException) {
                files = null
                return false
            }
            return true
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != PICK) return
        val several = data?.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } }
        val picked = (several ?: listOfNotNull(data?.data)).filter { it.scheme == "content" }
        files?.onReceiveValue(picked.toTypedArray().takeIf { resultCode == RESULT_OK })
        files = null
    }

    private fun openOutside(url: Uri): Boolean = try {
        startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

    private fun openStore(app: String) {
        openOutside(Uri.parse("market://details?id=$app")) || openOutside(Uri.parse("https://play.google.com/store/apps/details?id=$app"))
    }

    // Clank's own screens

    private class Choice(val label: Int, val action: () -> Unit)

    private fun show(clank: Int, title: Int, text: String, vararg choices: Choice?, alerts: Boolean = false) {
        screen.visibility = View.VISIBLE
        findViewById<ImageView>(R.id.clank).setImageResource(clank)
        findViewById<TextView>(R.id.title).setText(title)
        findViewById<TextView>(R.id.text).text = text
        findViewById<Switch>(R.id.alerts).visibility = if (alerts) View.VISIBLE else View.GONE
        listOf(R.id.first, R.id.second, R.id.third).forEachIndexed { i, id ->
            val choice = choices.getOrNull(i)
            findViewById<Button>(id).run {
                visibility = if (choice == null) View.GONE else View.VISIBLE
                choice?.let { setText(it.label) }
                setOnClickListener { choice?.action?.invoke() }
            }
        }
    }

    private fun showPairing(problem: String? = null) {
        val title = if (app.refused) R.string.refused_title else R.string.pair_title
        show(
            if (problem == null) R.drawable.clank else R.drawable.clank_worried,
            title,
            problem ?: getString(if (app.refused) R.string.refused else R.string.pair),
            Choice(R.string.scan, ::scan),
            Choice(R.string.paste, ::paste),
        )
    }

    private fun scan() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { use(it.rawValue) }
            .addOnFailureListener { showPairing(getString(R.string.no_scanner)) }
    }

    private fun paste() = use(getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.coerceToText(this)?.toString())

    private fun use(link: String?) {
        pairing = Pairing.parse(link.orEmpty())
        if (pairing == null) return showPairing(getString(R.string.not_a_link))
        show(R.drawable.clank, R.string.pairing_title, getString(R.string.pairing))
        go()
    }

    private fun showTrouble(reach: Reach, tailscaleKnown: Boolean) {
        val installed = packageManager.getLaunchIntentForPackage(TAILSCALE)
        val tailscale = Choice(if (installed == null) R.string.get_tailscale else R.string.open_tailscale) {
            if (installed == null) openStore(TAILSCALE) else startActivity(installed)
        }
        val (clank, title, text) = when (reach) {
            Reach.OFFLINE -> Triple(R.drawable.clank_worried, R.string.offline_title, R.string.offline)
            Reach.TAILSCALE_OFF -> Triple(R.drawable.clank_worried, R.string.tailscale_off_title, R.string.tailscale_off)
            Reach.NOT_RUNNING -> Triple(R.drawable.clank_asleep, R.string.not_running_title, R.string.not_running)
            Reach.STRANGER -> Triple(R.drawable.clank_worried, R.string.stranger_title, R.string.stranger)
            Reach.ONLY_HOME -> Triple(R.drawable.clank_asleep, R.string.only_home_title, R.string.only_home)
            Reach.OUTDATED -> Triple(R.drawable.clank_worried, R.string.outdated_title, R.string.outdated)
            else -> Triple(R.drawable.clank_asleep, R.string.no_answer_title, R.string.no_answer)
        }
        val again = Choice(R.string.pair_again) { goTo(Place.PAIR) }
        when {
            reach == Reach.TAILSCALE_OFF || reach == Reach.ONLY_HOME -> show(clank, title, getString(text), tailscale, null, again)
            reach == Reach.NO_ANSWER && tailscaleKnown -> show(clank, title, getString(text), null, tailscale, again)
            else -> show(clank, title, getString(text), null, null, again)
        }
        if (app.onScreen) main.postDelayed(retry, RETRY)
    }

    private fun lookForNewer() {
        newer = false
        worker.execute {
            val found = try {
                Updater(this).isThere()
            } catch (_: IOException) {
                false
            }
            main.post {
                newer = found
                if (found && !isDestroyed && place == Place.PHONE && app.onScreen) go()
            }
        }
    }

    /** Asked for, so it happens on screen. Android closes the app for it. */
    private fun update() {
        Toast.makeText(this, R.string.updating, Toast.LENGTH_LONG).show()
        worker.execute {
            try {
                Updater(this).install()
            } catch (_: IOException) {
                main.post { if (!isDestroyed) Toast.makeText(this, R.string.update_failed, Toast.LENGTH_LONG).show() }
            }
        }
    }

    @SuppressLint("BatteryLife") // Alerts from a live connection are the very case it is meant for.
    private fun showPhone(paired: Paired) {
        val limited = !getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        val unlimited = Choice(R.string.unlimited) {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        }
        if (newer == null) lookForNewer()
        show(
            R.drawable.clank,
            R.string.phone_title,
            getString(R.string.phone, paired.pcs.joinToString(" and ", transform = Pc::address), packageManager.getPackageInfo(packageName, 0).versionName),
            Choice(R.string.done) { goTo(Place.CHATS) },
            Choice(R.string.update_app, ::update).takeIf { newer == true } ?: unlimited.takeIf { limited && app.alerts },
            Choice(R.string.other_pc) { goTo(Place.PAIR) },
            alerts = true,
        )
        findViewById<Switch>(R.id.alerts).run {
            setOnCheckedChangeListener(null)
            isChecked = app.alerts
            setOnCheckedChangeListener { _, on ->
                app.vault.alerts = on
                app.refresh()
                if (on && !app.canNotify) {
                    startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
                }
                go()
            }
        }
    }
}
