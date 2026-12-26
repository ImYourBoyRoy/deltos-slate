//! ./src-tauri/src/places/google.rs
//! Signing in to Google, for Google Drive.
//!
//! On a computer: the person's own browser, the "loopback" way Google
//! prescribes for desktop programs, with PKCE. The app never sees a password.
//! The long-lived token goes to the system's password store. On Android, Google
//! Play services keeps the sign-in and hands out short-lived tokens
//! (`src-tauri/mobile-android/GoogleAccessPlugin.kt`); nothing is stored here.
//!
//! The app has to be registered with Google first (docs/GOOGLE-DRIVE.md). A
//! build without that registration does not offer Google Drive at all.

use super::gdrive::broken;
use super::vault::Secret;
use super::{PlaceError, Result};
use reqwest::blocking::Client;
use serde::Deserialize;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// Only files that this app made, and nothing else in the person's Drive.
#[cfg(desktop)]
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
/// Google says that this "secret" of an installed program is not one.
const DESKTOP_ID: Option<&str> = option_env!("SLATE_GOOGLE_DESKTOP_ID");
const DESKTOP_SECRET: Option<&str> = option_env!("SLATE_GOOGLE_DESKTOP_SECRET");
const ANDROID: Option<&str> = option_env!("SLATE_GOOGLE_ANDROID");
/// Android's tokens last an hour; ask Play services again well before that.
const SYSTEM_TOKEN: Duration = Duration::from_secs(20 * 60);

pub(crate) fn is_available() -> bool {
    if cfg!(target_os = "android") {
        ANDROID.is_some_and(|value| !value.is_empty())
    } else if cfg!(desktop) {
        [DESKTOP_ID, DESKTOP_SECRET]
            .iter()
            .all(|value| value.is_some_and(|value| !value.is_empty()))
    } else {
        false
    }
}

/// Asks the system for a token of an account; `true` for a new one.
type SystemTokens = Box<dyn Fn(&str, bool) -> Result<String> + Send + Sync>;
static SYSTEM: OnceLock<SystemTokens> = OnceLock::new();

#[cfg(target_os = "android")]
pub(crate) fn use_system(tokens: SystemTokens) {
    let _ = SYSTEM.set(tokens);
}

/// How a run gets its short-lived tokens.
pub(crate) enum Access {
    /// The person's lasting permission, from the password store.
    Lasting(Arc<Secret>),
    /// Google Play services, for this account.
    System(String),
    /// One token for one run in the background.
    Once(String),
}

impl Access {
    pub(crate) fn of(user: &str, secret: &Arc<Secret>) -> Self {
        if secret.refresh().is_some() {
            Self::Lasting(Arc::clone(secret))
        } else if let Some(token) = secret.access() {
            Self::Once(token.to_owned())
        } else {
            Self::System(user.to_owned())
        }
    }

    /// A token, and how long it may be used.
    pub(crate) fn token(&self, client: &Client, fresh: bool) -> Result<(String, Duration)> {
        match self {
            Self::Once(_) if fresh => Err(PlaceError::SignIn),
            Self::Once(token) => Ok((token.clone(), SYSTEM_TOKEN)),
            Self::System(account) => {
                let tokens = SYSTEM.get().ok_or(PlaceError::SignIn)?;
                Ok((tokens(account, fresh)?, SYSTEM_TOKEN))
            }
            Self::Lasting(secret) => {
                let answer = exchange(
                    client,
                    TOKEN,
                    &[
                        ("grant_type", "refresh_token"),
                        ("refresh_token", secret.refresh().unwrap_or_default()),
                    ],
                )?;
                Ok((answer.access_token, usable(answer.expires_in)))
            }
        }
    }
}

fn usable(expires_in: u64) -> Duration {
    Duration::from_secs(expires_in.saturating_sub(120))
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    #[serde(default)]
    expires_in: u64,
    #[cfg_attr(mobile, allow(dead_code))]
    refresh_token: Option<String>,
    #[serde(default)]
    #[cfg_attr(mobile, allow(dead_code))]
    scope: String,
}

fn exchange(client: &Client, endpoint: &str, fields: &[(&str, &str)]) -> Result<Tokens> {
    let mut form = url::form_urlencoded::Serializer::new(String::new());
    form.extend_pairs(fields);
    form.append_pair("client_id", DESKTOP_ID.unwrap_or_default());
    form.append_pair("client_secret", DESKTOP_SECRET.unwrap_or_default());
    let response = client
        .post(endpoint)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(form.finish())
        .send()
        .map_err(|error| broken(&error))?;
    match response.status().as_u16() {
        200 => response
            .json()
            .map_err(|_| PlaceError::Unreachable("Google's answer could not be read.".into())),
        // "invalid_grant": taken back by the person, or not used for months.
        400 | 401 => Err(PlaceError::SignIn),
        code => Err(PlaceError::Unreachable(format!(
            "Google had a problem (error {code})."
        ))),
    }
}

#[cfg(desktop)]
pub(crate) use browser::sign_in;

#[cfg(desktop)]
mod browser {
    use super::super::gdrive::http;
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;
    use url::Url;

    const PAGE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
    const PATIENCE: Duration = Duration::from_secs(5 * 60);

    /// 244 random bits from the system.
    fn random() -> String {
        format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        )
    }

    fn page(redirect: &str, verifier: &str, state: &str) -> Result<Url> {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        Url::parse_with_params(
            PAGE,
            [
                ("client_id", DESKTOP_ID.unwrap_or_default()),
                ("redirect_uri", redirect),
                ("response_type", "code"),
                ("scope", SCOPE),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
                ("state", state),
                // Without this, Google sends no lasting token the second time.
                ("access_type", "offline"),
                ("prompt", "consent select_account"),
            ],
        )
        .map_err(|_| PlaceError::Local("The sign-in page could not be opened.".into()))
    }

    /// What the browser brought back. `None`: not our visitor.
    fn answer(target: &str, state: &str) -> Option<Result<String>> {
        let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
        let find = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        if url.path() != "/" || find("state").as_deref() != Some(state) {
            return None;
        }
        Some(match find("code") {
            Some(code) => Ok(code),
            None => Err(PlaceError::Invalid(
                "Google Drive was not connected, because access was not allowed.".into(),
            )),
        })
    }

    fn visit(mut stream: TcpStream, state: &str) -> Option<Result<String>> {
        // Not every system hands down the listener's settings.
        stream.set_nonblocking(false).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut line = String::new();
        BufReader::new((&stream).take(8 * 1024))
            .read_line(&mut line)
            .ok()?;
        let target = line.strip_prefix("GET ")?.split(' ').next()?;
        let found = answer(target, state);
        let (status, text) = match &found {
            Some(Ok(_)) => (
                "200 OK",
                "You are signed in. You can close this page and go back to Deltos Slate.",
            ),
            Some(Err(_)) => (
                "200 OK",
                "Google Drive was not connected. You can close this page and go back to Deltos Slate.",
            ),
            None => ("404 Not Found", "There is nothing here."),
        };
        let page = format!(
            "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Deltos Slate</title><style>body{{font:1.1rem/1.6 system-ui;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}}</style><h1>Deltos Slate</h1><p>{text}</p></html>"
        );
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{page}",
            page.len()
        );
        found
    }

    fn wait(listener: &TcpListener, state: &str, cancel: &AtomicBool) -> Result<String> {
        let lost = |_| PlaceError::Local("The sign-in could not be received.".into());
        listener.set_nonblocking(true).map_err(lost)?;
        let end = Instant::now() + PATIENCE;
        while Instant::now() < end {
            if cancel.load(Ordering::Relaxed) {
                return Err(PlaceError::Cancelled);
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    if let Some(found) = visit(stream, state) {
                        return found;
                    }
                }
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        Err(PlaceError::Invalid(
            "The sign-in took too long. Try again.".into(),
        ))
    }

    /// Show Google's page and wait for the person to agree.
    pub(crate) fn sign_in(
        open: impl FnOnce(&str) -> Result<()>,
        cancel: &AtomicBool,
    ) -> Result<Secret> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|_| PlaceError::Local("The sign-in could not be started.".into()))?;
        let port = listener.local_addr().map_err(super::super::local)?.port();
        let redirect = format!("http://127.0.0.1:{port}");
        let (verifier, state) = (random(), random());
        open(page(&redirect, &verifier, &state)?.as_str())?;
        let code = wait(&listener, &state, cancel)?;
        let tokens = exchange(
            &http()?,
            TOKEN,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("code_verifier", &verifier),
                ("redirect_uri", &redirect),
            ],
        )?;
        // Google lets people untick what an app asked for.
        if !tokens.scope.split(' ').any(|scope| scope == SCOPE) {
            return Err(PlaceError::Invalid(
                "Google Drive was not connected, because access to its files was not ticked. Try again and tick it."
                    .into(),
            ));
        }
        tokens
            .refresh_token
            .map(Secret::with_refresh)
            .ok_or(PlaceError::SignIn)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn get(port: u16, target: &str) -> String {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut text = String::new();
            stream.read_to_string(&mut text).unwrap();
            text
        }

        #[test]
        fn only_the_answer_to_our_question_counts() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let browser = std::thread::spawn(move || {
                assert!(get(port, "/favicon.ico").contains("404"));
                assert!(get(port, "/?state=other&code=stolen").contains("404"));
                assert!(get(port, "/?state=mine&code=4%2Fabc").contains("signed in"));
            });
            let code = wait(&listener, "mine", &AtomicBool::new(false)).unwrap();
            assert_eq!(code, "4/abc");
            browser.join().unwrap();
        }

        #[test]
        fn saying_no_and_giving_up_are_told_apart() {
            assert!(matches!(
                answer("/?state=s&error=access_denied", "s"),
                Some(Err(PlaceError::Invalid(_)))
            ));
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            assert_eq!(
                wait(&listener, "s", &AtomicBool::new(true)),
                Err(PlaceError::Cancelled)
            );
        }

        #[test]
        fn the_page_asks_for_our_own_files_only() {
            let url = page("http://127.0.0.1:5", "verifier", "state").unwrap();
            let pairs: std::collections::HashMap<_, _> = url.query_pairs().collect();
            assert_eq!(pairs["scope"], SCOPE);
            assert_eq!(pairs["code_challenge_method"], "S256");
            assert!(!url.as_str().contains("=verifier"));
            assert_eq!(random().len(), 64);
        }
    }
}
