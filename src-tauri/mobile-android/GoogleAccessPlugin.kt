package com.deltos.slate

// Source of truth for signing in to Google Drive on Android.
// scripts/android-versions.mjs copies this file into the generated app module.
// The Rust half is src-tauri/src/places/vault.rs, called by places/google.rs.
//
// Google Play services shows the window, keeps the sign-in and hands out tokens
// that last an hour. The app is recognised by its package name and signing key,
// which the developer registers with Google (docs/GOOGLE-DRIVE.md); there is no
// key or secret in the app, and no password ever passes through it.

import android.accounts.Account
import android.app.Activity
import android.content.Context
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import com.google.android.gms.tasks.Tasks
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

object GoogleAccess {
    /** Files this app made, and nothing else in the person's Drive. */
    private const val DRIVE_FILE = "https://www.googleapis.com/auth/drive.file"
    const val CONSENT = "consent"

    /** `word` is one that vault.rs knows. */
    class Refused(val word: String) : Exception(word)

    fun request(account: String?): AuthorizationRequest =
        AuthorizationRequest.builder()
            .setRequestedScopes(listOf(Scope(DRIVE_FILE)))
            .apply {
                if (account != null) setAccount(Account(account, "com.google"))
                else setPrompt(AuthorizationRequest.Prompt.SELECT_ACCOUNT)
            }
            .build()

    fun word(error: Throwable?): String = when (val cause = (error as? ExecutionException)?.cause ?: error) {
        is ApiException -> when (cause.statusCode) {
            CommonStatusCodes.CANCELED -> "cancelled"
            CommonStatusCodes.NETWORK_ERROR, CommonStatusCodes.TIMEOUT, CommonStatusCodes.INTERNAL_ERROR -> "offline"
            CommonStatusCodes.API_NOT_CONNECTED, CommonStatusCodes.SERVICE_VERSION_UPDATE_REQUIRED -> "unavailable"
            CommonStatusCodes.SIGN_IN_REQUIRED, CommonStatusCodes.RESOLUTION_REQUIRED -> CONSENT
            // 10 means that this build is not registered with Google.
            else -> "refused with code ${cause.statusCode}"
        }
        else -> "offline"
    }

    private fun ask(context: Context, account: String): String {
        val result = Tasks.await(
            Identity.getAuthorizationClient(context).authorize(request(account)), 30, TimeUnit.SECONDS,
        )
        if (result.hasResolution()) throw Refused(CONSENT)
        return result.accessToken ?: throw Refused(CONSENT)
    }

    /** Without any window; not on the main thread. `fresh`: one that lasts the whole hour. */
    fun token(context: Context, account: String, fresh: Boolean): String = try {
        val token = ask(context, account)
        if (fresh) {
            val old = ClearTokenRequest.builder().setToken(token).build()
            Tasks.await(Identity.getAuthorizationClient(context).clearToken(old), 30, TimeUnit.SECONDS)
            ask(context, account)
        } else {
            token
        }
    } catch (error: Refused) {
        throw error
    } catch (error: Exception) {
        throw Refused(word(error))
    }
}

@InvokeArg
class GoogleTokenArgs {
    lateinit var account: String
    var fresh: Boolean = false
}

@TauriPlugin
class GoogleAccessPlugin(private val activity: Activity) : Plugin(activity) {
    private val client get() = Identity.getAuthorizationClient(activity)

    /** Google's own window: choose an account, then allow or not. */
    @Command
    fun signIn(invoke: Invoke) {
        client.authorize(GoogleAccess.request(null))
            .addOnSuccessListener { result ->
                val window = result.pendingIntent
                if (result.hasResolution() && window != null) {
                    startIntentSenderForResult(invoke, IntentSenderRequest.Builder(window.intentSender).build(), "signedIn")
                } else {
                    answer(invoke, result)
                }
            }
            .addOnFailureListener { invoke.reject(GoogleAccess.word(it)) }
    }

    @ActivityCallback
    fun signedIn(invoke: Invoke, result: ActivityResult) {
        try {
            answer(invoke, client.getAuthorizationResultFromIntent(result.data))
        } catch (error: ApiException) {
            invoke.reject(if (result.resultCode == Activity.RESULT_OK) GoogleAccess.word(error) else "cancelled")
        }
    }

    @Command
    fun token(invoke: Invoke) {
        val args = invoke.parseArgs(GoogleTokenArgs::class.java)
        thread(name = "google-token") {
            try {
                resolve(invoke, GoogleAccess.token(activity, args.account, args.fresh))
            } catch (error: GoogleAccess.Refused) {
                invoke.reject(error.word)
            }
        }
    }

    private fun answer(invoke: Invoke, result: AuthorizationResult) {
        val token = result.accessToken
        if (token == null) invoke.reject(GoogleAccess.CONSENT) else resolve(invoke, token)
    }

    private fun resolve(invoke: Invoke, token: String) {
        val answer = JSObject()
        answer.put("token", token)
        invoke.resolve(answer)
    }
}
