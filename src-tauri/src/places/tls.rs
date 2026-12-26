//! ./src-tauri/src/places/tls.rs
//! Certificate checks for places.
//!
//! Certificates are verified exactly like everywhere else in the app (the
//! system's verifier; Mozilla's roots on Android, see `remote_tls.rs`). The one
//! addition: many NAS devices have a certificate no authority signed. When the
//! check fails, its fingerprint is remembered so it can be shown, and a server
//! presenting exactly the certificate the user accepted passes. There is no way
//! to switch the check off.

use super::{IdentityKind, PlaceError, Result, Untrusted};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, SignatureScheme};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, PoisonError};

/// The certificate that was refused, if one was.
#[derive(Debug, Clone, Default)]
pub(crate) struct Refused(Arc<Mutex<Option<String>>>);

impl Refused {
    fn set(&self, fingerprint: Option<String>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = fingerprint;
    }

    /// The error to show instead of `other` when the certificate was the reason.
    pub(crate) fn explain(&self, trusted: Option<&String>, other: PlaceError) -> PlaceError {
        let refused = self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
        match refused {
            Some(fingerprint) => PlaceError::Untrusted(Box::new(Untrusted {
                kind: IdentityKind::Certificate,
                fingerprint,
                previous: trusted.cloned(),
            })),
            None => other,
        }
    }
}

#[derive(Debug)]
struct PinningVerifier {
    system: Arc<dyn ServerCertVerifier>,
    provider: Arc<CryptoProvider>,
    trusted: Option<String>,
    refused: Refused,
}

/// `AB:CD:…`, the way browsers and NAS consoles show it.
pub(crate) fn fingerprint(certificate: &[u8]) -> String {
    Sha256::digest(certificate)
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

impl ServerCertVerifier for PinningVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        self.refused.set(None);
        let error = match self.system.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        ) {
            Ok(verified) => return Ok(verified),
            Err(error) => error,
        };
        // Withdrawn by its issuer: that is not a home-made certificate.
        if matches!(
            error,
            rustls::Error::InvalidCertificate(CertificateError::Revoked)
        ) {
            return Err(error);
        }
        let presented = fingerprint(end_entity);
        if self.trusted.as_deref() == Some(presented.as_str()) {
            return Ok(ServerCertVerified::assertion());
        }
        self.refused.set(Some(presented));
        Err(error)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[cfg(not(target_os = "android"))]
fn system_verifier(provider: &Arc<CryptoProvider>) -> Result<Arc<dyn ServerCertVerifier>> {
    rustls_platform_verifier::Verifier::new(Arc::clone(provider))
        .map(|verifier| Arc::new(verifier) as Arc<dyn ServerCertVerifier>)
        .map_err(unavailable)
}

#[cfg(target_os = "android")]
fn system_verifier(provider: &Arc<CryptoProvider>) -> Result<Arc<dyn ServerCertVerifier>> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().cloned());
    rustls::client::WebPkiServerVerifier::builder_with_provider(
        Arc::new(roots),
        Arc::clone(provider),
    )
    .build()
    .map(|verifier| verifier as Arc<dyn ServerCertVerifier>)
    .map_err(unavailable)
}

fn unavailable(error: impl std::fmt::Display) -> PlaceError {
    PlaceError::Local(format!(
        "Secure connections are not available on this device: {error}"
    ))
}

pub(crate) fn client_config(trusted: Option<&String>) -> Result<(ClientConfig, Refused)> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let refused = Refused::default();
    let verifier = PinningVerifier {
        system: system_verifier(&provider)?,
        provider: Arc::clone(&provider),
        trusted: trusted.cloned(),
        refused: refused.clone(),
    };
    // "Dangerous" is rustls' word for any verifier of our own.
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(unavailable)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    Ok((config, refused))
}
