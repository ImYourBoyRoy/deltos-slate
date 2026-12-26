package com.deltos.slate

// Source of truth for backups while the app is closed.
// scripts/android-versions.mjs copies this file into the generated app module.
//
// Android starts BackupWorker about once an hour, and a little after the person
// leaves the app, when there is a network and enough battery. No window, no
// webview and no Tauri: the Rust library is called directly (BackupNative,
// src-tauri/src/places/background.rs). Android allows ten minutes; what was
// copied by then stays copied and the next run goes on from there, so no
// lasting notification ("foreground service") is needed.

import android.content.Context
import android.net.ConnectivityManager
import android.util.Log
import androidx.annotation.Keep
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import java.util.concurrent.TimeUnit

@Keep
object BackupNative {
    init {
        System.loadLibrary("markdown_native_lib")
    }

    /** `[{id, hasSecret, google, wifiOnly}]`: the places that should run now. */
    @JvmStatic external fun due(dataDir: String): String

    /** Runs one place to its end. `false`: worth trying again soon. */
    @JvmStatic external fun run(dataDir: String, id: String, secret: String?, token: String?): Boolean

    @JvmStatic external fun stop(id: String)
}

object Backups {
    private const val HOURLY = "backups-hourly"
    private const val SOON = "backups-soon"
    private const val PREFS = "backups"
    private const val ENABLED = "enabled"
    private const val WIFI_ONLY = "wifiOnly"

    private fun preferences(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun constraints(wifiOnly: Boolean) = Constraints.Builder()
        .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
        .setRequiresBatteryNotLow(true)
        .build()

    /** `wifiOnly` when that goes for every place; each place is checked again before it runs. */
    fun plan(context: Context, enabled: Boolean, wifiOnly: Boolean) {
        preferences(context).edit().putBoolean(ENABLED, enabled).putBoolean(WIFI_ONLY, wifiOnly).apply()
        val manager = WorkManager.getInstance(context)
        if (!enabled) {
            manager.cancelUniqueWork(HOURLY)
            manager.cancelUniqueWork(SOON)
            return
        }
        val work = PeriodicWorkRequestBuilder<BackupWorker>(1, TimeUnit.HOURS)
            .setConstraints(constraints(wifiOnly))
            .setInitialDelay(1, TimeUnit.HOURS)
            .build()
        manager.enqueueUniquePeriodicWork(HOURLY, ExistingPeriodicWorkPolicy.UPDATE, work)
    }

    /** `wait` for the plan to be written down, because the process is about to end. */
    fun soon(context: Context, wait: Boolean) {
        val preferences = preferences(context)
        if (!preferences.getBoolean(ENABLED, false)) return
        try {
            val work = OneTimeWorkRequestBuilder<BackupWorker>()
                .setConstraints(constraints(preferences.getBoolean(WIFI_ONLY, false)))
                // Short trips to another app should not start one each time.
                .setInitialDelay(1, TimeUnit.MINUTES)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
                .build()
            val planned = WorkManager.getInstance(context).enqueueUniqueWork(SOON, ExistingWorkPolicy.REPLACE, work)
            if (wait) planned.result.get(1, TimeUnit.SECONDS)
        } catch (error: Exception) {
            Log.w("Backups", "not planned: ${error.javaClass.simpleName}")
        }
    }
}

class BackupWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    @Volatile private var running: String? = null

    override fun doWork(): Result {
        val data = applicationContext.applicationInfo.dataDir
        var again = false
        try {
            val places = JSONArray(BackupNative.due(data))
            for (index in 0 until places.length()) {
                if (isStopped) break
                val place = places.getJSONObject(index)
                if (place.getBoolean("wifiOnly") && isMetered()) continue
                val id = place.getString("id")
                val secret = if (place.getBoolean("hasSecret")) SecretVault(applicationContext).get(id) else null
                val token = if (place.isNull("google")) null else try {
                    GoogleAccess.token(applicationContext, place.getString("google"), fresh = true)
                } catch (error: GoogleAccess.Refused) {
                    if (error.word != GoogleAccess.CONSENT) {
                        again = true
                        continue
                    }
                    // Run it anyway: that writes down that the person has to sign in.
                    null
                }
                running = id
                // Checked again: a stop that came just before found nothing to stop.
                if (isStopped) break
                if (!BackupNative.run(data, id, secret, token)) again = true
                running = null
            }
        } catch (error: Exception) {
            Log.w("Backups", "failed: ${error.javaClass.simpleName}")
            again = true
        }
        // The hourly run comes back by itself.
        return if (again && runAttemptCount < 3) Result.retry() else Result.success()
    }

    override fun onStopped() {
        running?.let(BackupNative::stop)
    }

    private fun isMetered() =
        (applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).isActiveNetworkMetered
}
