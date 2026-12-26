package com.deltos.slate

// Source of truth for the sealed store of passwords for "Places", used by
// SecretVaultPlugin.kt while the app is open and by BackupWorker.kt when it is
// closed. scripts/android-versions.mjs copies it into the generated app module.
//
// Values are sealed with an AES-256-GCM key that lives in the Android Keystore
// and never leaves it. Only the sealed bytes are in the app's private storage.
// The entry's name is bound into them, so a value cannot be moved to another
// name. Nothing here logs a value or puts one into an error message.

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SecretVault(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun put(name: String, value: String) {
        val sealed = try {
            seal(name, value)
        } catch (_: KeyPermanentlyInvalidatedException) {
            // Useless for every value sealed with it, so start over.
            keyStore().deleteEntry(KEY_ALIAS)
            seal(name, value)
        }
        // commit(): "saved" must mean that it reached the storage.
        check(preferences.edit().putString(name, sealed).commit())
    }

    fun get(name: String): String? {
        val sealed = preferences.getString(name, null) ?: return null
        return try {
            open(name, sealed)
        } catch (_: AEADBadTagException) {
            // Sealed on another device or with a lost key: ask for it again.
            preferences.edit().remove(name).commit()
            null
        } catch (_: KeyPermanentlyInvalidatedException) {
            preferences.edit().remove(name).commit()
            null
        }
    }

    fun remove(name: String) = check(preferences.edit().remove(name).commit())

    private fun seal(name: String, value: String): String {
        val iv = ByteArray(IV_BYTES).also { SecureRandom().nextBytes(it) }
        val sealed = cipher(Cipher.ENCRYPT_MODE, name, iv).doFinal(value.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv + sealed, Base64.NO_WRAP)
    }

    private fun open(name: String, sealed: String): String {
        val bytes = Base64.decode(sealed, Base64.NO_WRAP)
        if (bytes.size <= IV_BYTES) throw AEADBadTagException()
        val iv = bytes.copyOfRange(0, IV_BYTES)
        val value = cipher(Cipher.DECRYPT_MODE, name, iv).doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        return String(value, Charsets.UTF_8)
    }

    private fun cipher(mode: Int, name: String, iv: ByteArray): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, key(), GCMParameterSpec(TAG_BITS, iv))
            updateAAD(name.toByteArray(Charsets.UTF_8))
        }

    private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

    private fun key(): SecretKey {
        (keyStore().getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, purposes)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                // The random IV is made above; the Keystore has to accept it.
                .setRandomizedEncryptionRequired(false)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "com.deltos.slate.places.v1"
        const val PREFS = "place_secrets"
        const val TAG_BITS = 128
        const val IV_BYTES = 12
    }
}
