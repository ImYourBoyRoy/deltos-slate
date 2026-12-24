//! System chrome on Android: window/status/navigation bars follow the theme.
//!
//! The webview reports the colour its page paints under the system bars
//! (`set_system_chrome`, called after first paint and whenever the theme
//! changes). The Kotlin half (`src-tauri/mobile-android/SystemChromePlugin.kt`)
//! uses it for the window and webview background, the bar icon contrast, the
//! persisted cold-start colour and the splash theme. The first call also
//! releases the splash screen. Other platforms accept the call and do nothing,
//! so the frontend needs no platform branch beyond "am I on a phone".
//!
//! The only data crossing the boundary is one validated `#RRGGBB` colour, plus
//! (`set_immersive`) one boolean: hide or show the system bars for the phone
//! full-screen reader.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use crate::store::CommandError;

/// Accept exactly `#RRGGBB` (what the frontend sends after normalising the
/// computed colour) and return it upper-cased.
pub(crate) fn parse_background(raw: &str) -> Option<String> {
    let digits = raw.strip_prefix('#')?;
    if digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(format!("#{}", digits.to_ascii_uppercase()))
    } else {
        None
    }
}

#[cfg(target_os = "android")]
mod platform {
    use super::*;
    use tauri::{
        AppHandle, Manager,
        plugin::{Builder, PluginHandle, TauriPlugin},
    };

    /// Kotlin class registered through `register_android_plugin` (same package
    /// as the generated `MainActivity`).
    const PLUGIN_CLASS: &str = "SystemChromePlugin";

    struct ChromeHandle(PluginHandle<tauri::Wry>);

    #[derive(serde::Serialize)]
    struct ChromeArgs {
        background: String,
    }

    #[derive(serde::Serialize)]
    struct ImmersiveArgs {
        enabled: bool,
    }

    pub(crate) fn init() -> TauriPlugin<tauri::Wry> {
        Builder::new("system-chrome")
            .setup(|app, api| {
                let handle = api.register_android_plugin(&app.config().identifier, PLUGIN_CLASS)?;
                app.manage(ChromeHandle(handle));
                Ok(())
            })
            .build()
    }

    pub(crate) fn apply(app: &AppHandle, background: String) -> Result<(), CommandError> {
        let handle = app
            .try_state::<ChromeHandle>()
            .ok_or_else(|| CommandError::Unavailable("system chrome is not ready".into()))?;
        handle
            .0
            .run_mobile_plugin::<()>("setChrome", ChromeArgs { background })
            .map_err(|error| CommandError::Message(error.to_string()))
    }

    pub(crate) fn immersive(app: &AppHandle, enabled: bool) -> Result<(), CommandError> {
        let handle = app
            .try_state::<ChromeHandle>()
            .ok_or_else(|| CommandError::Unavailable("system chrome is not ready".into()))?;
        handle
            .0
            .run_mobile_plugin::<()>("setImmersive", ImmersiveArgs { enabled })
            .map_err(|error| CommandError::Message(error.to_string()))
    }
}

#[cfg(target_os = "android")]
pub(crate) use platform::init;

/// Report the page colour under the system bars. Invalid colours are refused;
/// non-Android builds accept and ignore the call.
#[tauri::command]
pub async fn set_system_chrome(
    app: tauri::AppHandle,
    background: String,
) -> Result<(), CommandError> {
    let background = parse_background(&background)
        .ok_or_else(|| CommandError::Invalid("background must be #RRGGBB".into()))?;
    #[cfg(target_os = "android")]
    {
        // The plugin call blocks until the Android UI thread answers.
        tauri::async_runtime::spawn_blocking(move || platform::apply(&app, background))
            .await
            .map_err(|error| CommandError::Message(error.to_string()))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, background);
        Ok(())
    }
}

/// Hide or show the Android status and navigation bars (the phone full-screen
/// reader). Narrowly scoped: one boolean, no other window control. Non-Android
/// builds accept and ignore the call.
#[tauri::command]
pub async fn set_immersive(app: tauri::AppHandle, enabled: bool) -> Result<(), CommandError> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || platform::immersive(&app, enabled))
            .await
            .map_err(|error| CommandError::Message(error.to_string()))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, enabled);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::parse_background;

    #[test]
    fn accepts_only_six_digit_hex_colours() {
        assert_eq!(parse_background("#f2efe8").as_deref(), Some("#F2EFE8"));
        assert_eq!(parse_background("#000000").as_deref(), Some("#000000"));
        for bad in [
            "",
            "f2efe8",
            "#fff",
            "#12345",
            "#1234567",
            "#GGGGGG",
            "rgb(0,0,0)",
            "#12 456",
            "#ff0000ff",
        ] {
            assert_eq!(parse_background(bad), None, "{bad}");
        }
    }
}
