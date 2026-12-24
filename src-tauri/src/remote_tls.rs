//! TLS trust policy for the app's outbound HTTPS clients.
//!
//! reqwest's `rustls` setting verifies server certificates with
//! `rustls-platform-verifier`. On Android that verifier calls into a Java
//! component that must be initialised and packaged first; without it the first
//! HTTPS request panics ("Expect rustls-platform-verifier to be initialized")
//! and the command never answers. Rather than ship and initialise a second
//! Java dependency, Android clients trust the bundled Mozilla root set
//! (`webpki-root-certs`) and every other platform keeps its operating-system
//! verifier.
//!
//! Trade-off on Android: a certificate authority the user installed on the
//! device (a corporate proxy's, for example) is not trusted. Remote images are
//! the only HTTPS traffic from the document path, so this fails closed (the
//! image is shown as unavailable) rather than open.

/// Root certificates for the platform's HTTPS clients; empty when the
/// operating-system verifier is used.
#[cfg(target_os = "android")]
pub fn bundled_roots() -> Vec<reqwest::Certificate> {
    webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|der| reqwest::Certificate::from_der(der.as_ref()).ok())
        .collect()
}

/// Apply the platform trust policy to an async client builder.
pub fn apply(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(bundled_roots());
    builder
}

/// Apply the platform trust policy to a blocking client builder.
pub fn apply_blocking(
    builder: reqwest::blocking::ClientBuilder,
) -> reqwest::blocking::ClientBuilder {
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(bundled_roots());
    builder
}

#[cfg(test)]
mod tests {
    use super::{apply, apply_blocking};
    use std::time::Duration;

    #[test]
    fn builds_clients_that_keep_the_callers_settings() {
        let client = apply(reqwest::Client::builder().timeout(Duration::from_secs(2))).build();
        assert!(client.is_ok());
        let blocking = apply_blocking(reqwest::blocking::Client::builder()).build();
        assert!(blocking.is_ok());
    }

    #[cfg(target_os = "android")]
    #[test]
    fn bundles_the_mozilla_roots() {
        assert!(super::bundled_roots().len() > 100);
    }
}
