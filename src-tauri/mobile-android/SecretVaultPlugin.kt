package com.deltos.slate

// Source of truth for what "Places" needs from Android while the app is open:
// the password store (SecretVault.kt), the state of the network and the plan
// for backups in the background (BackupWorker.kt).
// scripts/android-versions.mjs copies this file into the generated app module.
// The Rust half is src-tauri/src/places/vault.rs. It is the only caller: the
// plugin has no permission file, so the webview cannot reach it.

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SecretNameArgs {
    lateinit var name: String
}

@InvokeArg
class PutSecretArgs {
    lateinit var name: String
    lateinit var value: String
}

@InvokeArg
class PlanBackupsArgs {
    var enabled: Boolean = false
    var wifiOnly: Boolean = false
}

private const val LOCAL_NETWORK = "localNetwork"

// Android 17 keeps apps away from the devices at home (a NAS) until allowed.
@TauriPlugin(permissions = [Permission(strings = ["android.permission.ACCESS_LOCAL_NETWORK"], alias = LOCAL_NETWORK)])
class SecretVaultPlugin(private val activity: Activity) : Plugin(activity) {
    private val vault = SecretVault(activity)

    @Command
    fun putSecret(invoke: Invoke) = guarded(invoke) {
        val args = invoke.parseArgs(PutSecretArgs::class.java)
        vault.put(args.name, args.value)
        invoke.resolve()
    }

    @Command
    fun getSecret(invoke: Invoke) = guarded(invoke) {
        val result = JSObject()
        vault.get(invoke.parseArgs(SecretNameArgs::class.java).name)?.let { result.put("value", it) }
        invoke.resolve(result)
    }

    @Command
    fun removeSecret(invoke: Invoke) = guarded(invoke) {
        vault.remove(invoke.parseArgs(SecretNameArgs::class.java).name)
        invoke.resolve()
    }

    /** Whether the system counts the connection as limited, as mobile data is. */
    @Command
    fun networkState(invoke: Invoke) = guarded(invoke) {
        val manager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val result = JSObject()
        result.put("metered", manager.isActiveNetworkMetered)
        invoke.resolve(result)
    }

    /** Asks at most as often as Android itself allows; then only the system settings help. */
    @Command
    fun allowLocalNetwork(invoke: Invoke) = guarded(invoke) {
        if (localNetworkAllowed()) answerLocalNetwork(invoke)
        else requestPermissionForAlias(LOCAL_NETWORK, invoke, "answerLocalNetwork")
    }

    @PermissionCallback
    fun answerLocalNetwork(invoke: Invoke) {
        val result = JSObject()
        result.put("allowed", localNetworkAllowed())
        invoke.resolve(result)
    }

    private fun localNetworkAllowed() =
        Build.VERSION.SDK_INT < 37 || getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED

    @Command
    fun planBackups(invoke: Invoke) = guarded(invoke) {
        val args = invoke.parseArgs(PlanBackupsArgs::class.java)
        Backups.plan(activity, args.enabled, args.wifiOnly)
        invoke.resolve()
    }

    private fun guarded(invoke: Invoke, work: () -> Unit) {
        try {
            work()
        } catch (error: Exception) {
            // Only the kind of error: its message is not ours to vouch for.
            invoke.reject("system call failed: ${error.javaClass.simpleName}")
        }
    }
}
