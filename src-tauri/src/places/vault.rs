//! ./src-tauri/src/places/vault.rs
//! Passwords and private keys of places.
//!
//! They are kept in the system's password store: Credential Manager, Keychain
//! or the Secret Service on a computer, and values sealed with an Android
//! Keystore key on a phone (`src-tauri/mobile-android/SecretVaultPlugin.kt`).
//! They are never returned to the webview, logged, or written to the database.

use super::{PlaceError, Result};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop};

const MAX_PASSWORD_BYTES: usize = 1024;
const MAX_KEY_BYTES: usize = 16 * 1024;

/// Wiped from memory when dropped. `Debug` shows nothing of it.
#[derive(Clone, Default, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub struct Secret {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    passphrase: Option<String>,
    /// A lasting permission from Google, instead of a password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh: Option<String>,
    /// A short-lived one. Never stored.
    #[serde(skip)]
    access: Option<String>,
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Secret(…)")
    }
}

impl Secret {
    #[cfg(test)]
    pub(crate) fn with_password(password: &str) -> Self {
        let mut secret = Self::default();
        secret.password = Some(password.into());
        secret
    }

    #[cfg(test)]
    pub(crate) fn with_key(key: &str, passphrase: Option<&str>) -> Self {
        let mut secret = Self::default();
        secret.private_key = Some(key.into());
        secret.passphrase = passphrase.map(Into::into);
        secret
    }

    #[cfg(desktop)]
    pub(crate) fn with_refresh(token: String) -> Self {
        let mut secret = Self::default();
        secret.refresh = Some(token);
        secret
    }

    #[cfg(target_os = "android")]
    pub(crate) fn with_access(token: String) -> Self {
        let mut secret = Self::default();
        secret.access = Some(token);
        secret
    }

    pub(crate) fn refresh(&self) -> Option<&str> {
        self.refresh.as_deref()
    }

    pub(crate) fn access(&self) -> Option<&str> {
        self.access.as_deref()
    }

    pub(crate) fn set_key(&mut self, key: String) {
        self.private_key = Some(key);
    }

    pub(crate) fn password(&self) -> &str {
        self.password.as_deref().unwrap_or_default()
    }

    pub(crate) fn private_key(&self) -> Option<&str> {
        self.private_key.as_deref().filter(|key| !key.is_empty())
    }

    pub(crate) fn passphrase(&self) -> Option<&str> {
        self.passphrase.as_deref().filter(|text| !text.is_empty())
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.password().is_empty() && self.private_key().is_none() && self.refresh.is_none()
    }

    /// Line breaks in a password would become commands of some protocols.
    pub(crate) fn check(&self) -> Result<()> {
        let bad =
            |text: &str| text.len() > MAX_PASSWORD_BYTES || text.chars().any(char::is_control);
        if bad(self.password()) || self.passphrase().is_some_and(bad) {
            return Err(PlaceError::Invalid("This password can't be used.".into()));
        }
        if self
            .private_key()
            .is_some_and(|key| key.len() > MAX_KEY_BYTES)
        {
            return Err(PlaceError::Invalid("This key is too large.".into()));
        }
        Ok(())
    }
}

/// Where secrets are kept.
pub(crate) trait SecretStore: Send + Sync {
    fn put(&self, id: &str, secret: &Secret) -> Result<()>;
    fn get(&self, id: &str) -> Result<Option<Secret>>;
    fn remove(&self, id: &str) -> Result<()>;
}

fn store_failed(reason: impl std::fmt::Display) -> PlaceError {
    // The reason comes from the system and never holds the secret.
    tauri_plugin_log::log::warn!("password store: {reason}");
    PlaceError::Local(if cfg!(target_os = "linux") {
        "The password could not be stored safely. This computer needs a password store such as GNOME Keyring or KWallet, and it must be unlocked.".into()
    } else {
        "The password could not be stored safely on this device.".into()
    })
}

fn encode(secret: &Secret) -> Result<zeroize::Zeroizing<Vec<u8>>> {
    serde_json::to_vec(secret)
        .map(Into::into)
        .map_err(|_| store_failed("could not be written"))
}

pub(super) fn decode(bytes: &[u8]) -> Option<Secret> {
    serde_json::from_slice(bytes).ok()
}

pub(crate) fn system(app: &tauri::AppHandle) -> Box<dyn SecretStore> {
    #[cfg(desktop)]
    {
        let _ = app;
        Box::new(desktop::Keyring)
    }
    #[cfg(target_os = "android")]
    {
        Box::new(android::Vault(app.clone()))
    }
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        Box::new(ios::Keychain)
    }
}

#[cfg(desktop)]
mod desktop {
    use super::*;
    use keyring::{Entry, Error};

    const SERVICE: &str = "com.deltos.slate.places";
    /// Windows takes at most 2560 bytes per entry; a private key needs more.
    const CHUNK: usize = 2000;
    const MAX_CHUNKS: usize = 24;

    pub(super) struct Keyring;

    fn entry(id: &str, part: usize) -> Result<Entry> {
        Entry::new(SERVICE, &format!("{id}.{part}")).map_err(store_failed)
    }

    fn read(id: &str, part: usize) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>> {
        match entry(id, part)?.get_secret() {
            Ok(bytes) => Ok(Some(bytes.into())),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(store_failed(error)),
        }
    }

    impl SecretStore for Keyring {
        fn put(&self, id: &str, secret: &Secret) -> Result<()> {
            self.remove(id)?;
            let bytes = encode(secret)?;
            let chunks: Vec<&[u8]> = bytes.chunks(CHUNK).collect();
            if chunks.len() > MAX_CHUNKS {
                return Err(PlaceError::Invalid("This key is too large.".into()));
            }
            // The first part names the number of parts, so it is written last:
            // an interrupted write leaves nothing that looks complete.
            for (index, chunk) in chunks.iter().enumerate().rev() {
                let mut part = zeroize::Zeroizing::new(Vec::with_capacity(chunk.len() + 1));
                part.push(u8::try_from(chunks.len()).unwrap_or(0));
                part.extend_from_slice(chunk);
                entry(id, index)?.set_secret(&part).map_err(store_failed)?;
            }
            Ok(())
        }

        fn get(&self, id: &str) -> Result<Option<Secret>> {
            let mut bytes = zeroize::Zeroizing::new(Vec::new());
            let mut parts = 1;
            let mut index = 0;
            while index < parts {
                let Some(part) = read(id, index)? else {
                    return Ok(None);
                };
                let Some((&count, chunk)) = part.split_first() else {
                    return Ok(None);
                };
                parts = usize::from(count).min(MAX_CHUNKS);
                bytes.extend_from_slice(chunk);
                index += 1;
            }
            Ok(decode(&bytes))
        }

        fn remove(&self, id: &str) -> Result<()> {
            for index in 0..MAX_CHUNKS {
                match entry(id, index)?.delete_credential() {
                    Ok(()) => {}
                    Err(Error::NoEntry) => break,
                    Err(error) => return Err(store_failed(error)),
                }
            }
            Ok(())
        }
    }

    /// Writes to and cleans up the real password store of the person running it:
    /// `cargo test places_real_password_store -- --ignored`
    #[test]
    #[ignore = "uses the system's password store"]
    fn places_real_password_store_round_trip() {
        let id = format!("test-{}", uuid::Uuid::new_v4());
        let key = "k".repeat(9000);
        let secret = Secret::with_key(&key, Some("pässword"));
        Keyring.put(&id, &secret).unwrap();
        let read = Keyring.get(&id).unwrap().unwrap();
        assert_eq!(read.private_key(), Some(key.as_str()));
        assert_eq!(read.passphrase(), Some("pässword"));
        Keyring.put(&id, &Secret::with_password("short")).unwrap();
        assert_eq!(Keyring.get(&id).unwrap().unwrap().password(), "short");
        Keyring.remove(&id).unwrap();
        assert!(Keyring.get(&id).unwrap().is_none());
        for part in 0..MAX_CHUNKS {
            assert!(super::desktop::read(&id, part).unwrap().is_none());
        }
    }
}

/// The Keychain of an iPhone or iPad. Type-checked only: no iPhone build has
/// been made yet (docs/STORE-RELEASE.md).
#[cfg(target_os = "ios")]
mod ios {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.deltos.slate.places";
    /// `errSecItemNotFound`
    const MISSING: i32 = -25300;

    pub(super) struct Keychain;

    impl SecretStore for Keychain {
        fn put(&self, id: &str, secret: &Secret) -> Result<()> {
            set_generic_password(SERVICE, id, &encode(secret)?).map_err(store_failed)
        }

        fn get(&self, id: &str) -> Result<Option<Secret>> {
            match get_generic_password(SERVICE, id) {
                Ok(bytes) => Ok(decode(&zeroize::Zeroizing::new(bytes))),
                Err(error) if error.code() == MISSING => Ok(None),
                Err(error) => Err(store_failed(error)),
            }
        }

        fn remove(&self, id: &str) -> Result<()> {
            match delete_generic_password(SERVICE, id) {
                Err(error) if error.code() != MISSING => Err(store_failed(error)),
                _ => Ok(()),
            }
        }
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use tauri::{
        AppHandle, Manager,
        plugin::{Builder, PluginHandle, TauriPlugin},
    };

    /// Kotlin class in the package of the generated `MainActivity`.
    const PLUGIN_CLASS: &str = "SecretVaultPlugin";
    const GOOGLE_CLASS: &str = "GoogleAccessPlugin";

    struct VaultHandle(PluginHandle<tauri::Wry>);
    struct GoogleHandle(PluginHandle<tauri::Wry>);

    /// No permission file belongs to this plugin, so the webview cannot call it.
    pub(crate) fn init() -> TauriPlugin<tauri::Wry> {
        Builder::new("secret-vault")
            .setup(|app, api| {
                let handle = api.register_android_plugin(&app.config().identifier, PLUGIN_CLASS)?;
                app.manage(VaultHandle(handle));
                Ok(())
            })
            .build()
    }

    /// A plugin of its own: Tauri keeps one Kotlin class per plugin name.
    pub(crate) fn init_google() -> TauriPlugin<tauri::Wry> {
        Builder::new("google-access")
            .setup(|app, api| {
                let handle = api.register_android_plugin(&app.config().identifier, GOOGLE_CLASS)?;
                app.manage(GoogleHandle(handle));
                Ok(())
            })
            .build()
    }

    pub(super) struct Vault(pub(super) AppHandle);

    #[derive(Deserialize, ZeroizeOnDrop)]
    struct Stored {
        value: Option<String>,
    }

    #[derive(Deserialize)]
    struct Metered {
        metered: bool,
    }

    fn call<T: serde::de::DeserializeOwned>(
        app: &AppHandle,
        command: &str,
        arguments: serde_json::Value,
    ) -> Result<T> {
        app.try_state::<VaultHandle>()
            .ok_or_else(|| store_failed("not ready"))?
            .0
            .run_mobile_plugin(command, arguments)
            .map_err(store_failed)
    }

    impl SecretStore for Vault {
        fn put(&self, id: &str, secret: &Secret) -> Result<()> {
            let value = STANDARD.encode(&*encode(secret)?);
            call::<()>(
                &self.0,
                "putSecret",
                serde_json::json!({ "name": id, "value": value }),
            )
        }

        fn get(&self, id: &str) -> Result<Option<Secret>> {
            let stored: Stored = call(&self.0, "getSecret", serde_json::json!({ "name": id }))?;
            Ok(stored
                .value
                .as_deref()
                .and_then(|value| STANDARD.decode(value).ok())
                .map(zeroize::Zeroizing::new)
                .and_then(|bytes| decode(&bytes)))
        }

        fn remove(&self, id: &str) -> Result<()> {
            call::<()>(&self.0, "removeSecret", serde_json::json!({ "name": id }))
        }
    }

    #[derive(Deserialize)]
    struct Token {
        token: String,
    }

    /// Google Play services say why in one of our words.
    fn google_token(
        app: &AppHandle,
        command: &str,
        arguments: serde_json::Value,
    ) -> Result<String> {
        let failed = |error: String| {
            let has = |word: &str| error.contains(word);
            if has("cancelled") {
                PlaceError::Cancelled
            } else if has("offline") {
                PlaceError::Unreachable(
                    "Google could not be reached. Is this device online?".into(),
                )
            } else if has("unavailable") {
                PlaceError::Invalid("Signing in to Google is not available on this phone. It needs Google Play services.".into())
            } else {
                tauri_plugin_log::log::warn!("google sign-in: {error}");
                PlaceError::SignIn
            }
        };
        app.try_state::<GoogleHandle>()
            .ok_or_else(|| store_failed("not ready"))?
            .0
            .run_mobile_plugin::<Token>(command, arguments)
            .map(|answer| answer.token)
            .map_err(|error| failed(error.to_string()))
    }

    /// Show Google's window to choose an account and agree.
    pub(crate) fn ask_google(app: &AppHandle) -> Result<String> {
        google_token(app, "signIn", serde_json::json!({}))
    }

    pub(crate) fn use_google(app: &AppHandle) {
        let app = app.clone();
        super::super::google::use_system(Box::new(move |account, fresh| {
            google_token(
                &app,
                "token",
                serde_json::json!({ "account": account, "fresh": fresh }),
            )
        }));
    }

    /// Have the phone wake the app for backups (BackupWorker.kt), or stop that.
    pub(crate) fn plan_background(app: &AppHandle, enabled: bool, wifi_only: bool) {
        let arguments = serde_json::json!({ "enabled": enabled, "wifiOnly": wifi_only });
        if let Err(error) = call::<()>(app, "planBackups", arguments) {
            tauri_plugin_log::log::warn!("backups in the background were not planned: {error}");
        }
    }

    #[derive(Deserialize)]
    struct Allowed {
        allowed: bool,
    }

    /// Android 17 asks the person before an app may reach a server at home.
    pub(crate) fn allow_local_network(app: &AppHandle) -> Result<()> {
        let answer: Allowed = call(app, "allowLocalNetwork", serde_json::json!({}))?;
        if answer.allowed {
            return Ok(());
        }
        Err(PlaceError::Invalid(
            "Android does not let the app reach your local network. Allow \u{201c}Nearby devices\u{201d} for Deltos Slate in the system settings and try again."
                .into(),
        ))
    }

    /// Whether the connection costs money or is limited, as the system sees it.
    pub(crate) fn is_metered(app: &AppHandle) -> bool {
        call::<Metered>(app, "networkState", serde_json::json!({})).is_ok_and(|state| state.metered)
    }
}

#[cfg(target_os = "android")]
pub(crate) use android::{
    allow_local_network, ask_google, init, init_google, is_metered, plan_background, use_google,
};

/// Only phones have a connection worth sparing.
#[cfg(not(target_os = "android"))]
pub(crate) fn is_metered(_: &tauri::AppHandle) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_never_shows_itself() {
        let secret = Secret::with_password("hunter2");
        assert!(!format!("{secret:?}").contains("hunter2"));
        assert!(Secret::with_password("a\r\nDELE x").check().is_err());
        assert!(Secret::with_password("pässword ok").check().is_ok());
        let read = decode(&encode(&secret).unwrap()).unwrap();
        assert_eq!(read.password(), "hunter2");
    }
}
