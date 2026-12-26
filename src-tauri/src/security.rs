use anyhow::{Context, Result, anyhow};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use url::{Host, Url};

pub fn canonical_existing(path: &str) -> Result<PathBuf> {
    let candidate = PathBuf::from(path);
    let canonical = candidate
        .canonicalize()
        .with_context(|| format!("cannot resolve path: {path}"))?;
    if !canonical.is_file() {
        return Err(anyhow!("path is not a file"));
    }
    Ok(canonical)
}

pub fn canonical_workspace(path: &str) -> Result<PathBuf> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .with_context(|| format!("cannot resolve workspace: {path}"))?;
    if !canonical.is_dir() {
        return Err(anyhow!("workspace is not a directory"));
    }
    Ok(canonical)
}

pub fn is_markdown(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("md" | "markdown" | "mdown" | "mkdown")
    )
}

/// Anything the app opens as a document: a Markdown file or a TextPack bundle.
pub fn is_document(path: &Path) -> bool {
    is_markdown(path) || crate::textpack::is_pack(path)
}

pub fn safe_child(root: &Path, relative: &str) -> Result<PathBuf> {
    let canonical_root = root
        .canonicalize()
        .with_context(|| format!("cannot resolve workspace root: {}", root.display()))?;
    let target = root.join(relative.replace('\\', "/"));
    let canonical = target
        .canonicalize()
        .with_context(|| format!("cannot resolve asset: {relative}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err(anyhow!("asset escapes the authorized workspace"));
    }
    Ok(canonical)
}

/// A validated remote HTTP(S) target. When the host is a domain name, the
/// single DNS answer used for validation is returned so the caller can pin it
/// with reqwest's `resolve()` and no second lookup can rebind the host to a
/// private address.
#[derive(Debug, Clone)]
pub struct RemoteTarget {
    pub url: Url,
    /// Domain name and the validated address to pin it to. `None` for IP
    /// literals, which need no resolution.
    pub pinned: Option<(String, SocketAddr)>,
}

/// Validate scheme and host, resolve a domain exactly once, and fail closed if
/// any returned address is not publicly routable.
pub fn resolve_remote_target(raw: &str) -> Result<RemoteTarget> {
    let parsed = Url::parse(raw).context("invalid remote URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(anyhow!("only HTTP and HTTPS resources are allowed"));
    }
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| anyhow!("URL has no port"))?;
    let host = parsed
        .host()
        .ok_or_else(|| anyhow!("remote URL has no host"))?;
    let pinned = match host {
        Host::Ipv4(ip) => {
            ensure_public_ip(IpAddr::V4(ip))?;
            None
        }
        Host::Ipv6(ip) => {
            ensure_public_ip(IpAddr::V6(ip))?;
            None
        }
        Host::Domain(domain) => {
            if is_local_domain(domain) {
                return Err(anyhow!("local network targets are blocked"));
            }
            let addresses = (domain, port)
                .to_socket_addrs()
                .map_err(|error| anyhow!("remote hostname could not be resolved: {error}"))?
                .collect::<Vec<_>>();
            let address = select_public_address(&addresses)?;
            Some((domain.to_owned(), address))
        }
    };
    Ok(RemoteTarget {
        url: parsed,
        pinned,
    })
}

/// Validate a remote URL (scheme, host, resolution) and return it.
#[cfg(test)]
pub fn validate_remote_url(raw: &str) -> Result<Url> {
    resolve_remote_target(raw).map(|target| target.url)
}

fn ensure_public_ip(ip: IpAddr) -> Result<()> {
    if is_non_public_ip(ip) {
        Err(anyhow!("private and loopback targets are blocked"))
    } else {
        Ok(())
    }
}

/// Pick the address to pin: every resolved address must be public.
fn select_public_address(addresses: &[SocketAddr]) -> Result<SocketAddr> {
    let first = addresses
        .first()
        .copied()
        .ok_or_else(|| anyhow!("remote hostname has no addresses"))?;
    if addresses
        .iter()
        .any(|address| is_non_public_ip(address.ip()))
    {
        return Err(anyhow!("remote hostname resolves to a private target"));
    }
    Ok(first)
}

fn is_local_domain(domain: &str) -> bool {
    let domain = domain.trim_end_matches('.').to_ascii_lowercase();
    domain == "localhost"
        || domain == "local"
        || domain.ends_with(".localhost")
        || domain.ends_with(".local")
        || domain.ends_with(".internal")
        || domain.ends_with(".localdomain")
        || domain.ends_with(".home.arpa")
}

/// Returns true for any address that is not a globally routable unicast
/// address: private, loopback, link-local, multicast, reserved, documentation,
/// benchmarking, carrier-grade NAT, and transition ranges whose embedded IPv4
/// address is itself non-public.
pub fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_non_public_ipv4(ip),
        IpAddr::V6(ip) => is_non_public_ipv6(ip),
    }
}

fn is_non_public_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || a == 0
        // 100.64.0.0/10 carrier-grade NAT
        || (a == 100 && (64..=127).contains(&b))
        // 192.0.0.0/24 IETF protocol assignments
        || (a == 192 && b == 0 && c == 0)
        // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 documentation
        || (a == 192 && b == 0 && c == 2)
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        // 192.88.99.0/24 deprecated 6to4 relay anycast
        || (a == 192 && b == 88 && c == 99)
        // 198.18.0.0/15 benchmarking
        || (a == 198 && (b == 18 || b == 19))
        // 240.0.0.0/4 reserved
        || a >= 240
}

fn is_non_public_ipv6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    if ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_unique_local()
        || ip.is_multicast()
        || (segments[0] & 0xffc0) == 0xfe80
    {
        return true;
    }
    // ::a.b.c.d (deprecated IPv4-compatible) and ::ffff:a.b.c.d (IPv4-mapped).
    if segments[..5] == [0; 5] && matches!(segments[5], 0 | 0xffff) {
        return is_non_public_ipv4(embedded_ipv4(segments[6], segments[7]));
    }
    // 64:ff9b::/96 NAT64: judge the embedded IPv4 destination.
    if segments[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return is_non_public_ipv4(embedded_ipv4(segments[6], segments[7]));
    }
    // 64:ff9b:1::/48 local-use NAT64.
    if segments[..3] == [0x64, 0xff9b, 1] {
        return true;
    }
    // 2002::/16 6to4: the IPv4 address sits in bits 16..48.
    if segments[0] == 0x2002 {
        return is_non_public_ipv4(embedded_ipv4(segments[1], segments[2]));
    }
    // 2001::/32 Teredo, 2001:db8::/32 documentation, 100::/64 discard-only.
    (segments[0] == 0x2001 && (segments[1] == 0 || segments[1] == 0x0db8))
        || segments[..4] == [0x100, 0, 0, 0]
}

fn embedded_ipv4(high: u16, low: u16) -> Ipv4Addr {
    Ipv4Addr::new((high >> 8) as u8, high as u8, (low >> 8) as u8, low as u8)
}

/// Returns whether an address is an explicitly local backend target. This is
/// deliberately narrower than the image URL policy: Ollama may run on
/// loopback or a private LAN, but link-local, multicast, unspecified, and
/// public addresses are not accepted by the local-backend policy.
pub fn is_allowed_local_backend_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private(),
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn blocks_unsafe_remote_schemes_and_private_hosts() {
        assert!(validate_remote_url("javascript:alert(1)").is_err());
        assert!(validate_remote_url("http://127.0.0.1/image.png").is_err());
        assert!(validate_remote_url("http://10.0.0.4/image.png").is_err());
        assert!(validate_remote_url("http://[::ffff:127.0.0.1]/image.png").is_err());
        assert!(validate_remote_url("http://[fe80::1]/image.png").is_err());
        assert!(validate_remote_url("http://100.64.0.1/image.png").is_err());
        assert!(validate_remote_url("https://example.com/image.png").is_ok());
    }

    #[test]
    fn ip_literals_are_matched_as_hosts_including_bracketed_ipv6() {
        for blocked in [
            "http://[::1]/x.png",
            "http://[::]/x.png",
            "http://[fc00::1]/x.png",
            "http://[64:ff9b::7f00:1]/x.png",
            "http://[64:ff9b::a00:1]/x.png",
            "http://[64:ff9b:1::1]/x.png",
            "http://[2002:7f00:1::]/x.png",
            "http://[2002:c0a8:101::1]/x.png",
            "http://[2001:db8::1]/x.png",
            "http://[::ffff:10.0.0.1]/x.png",
            "http://localhost./x.png",
            "http://printer.local./x.png",
            "http://nas.internal/x.png",
            "http://0x7f.1/x.png",
        ] {
            assert!(resolve_remote_target(blocked).is_err(), "{blocked}");
        }
        // Public IPv6 literals and NAT64/6to4 wrappers of public IPv4 pass.
        for allowed in [
            "http://[2606:4700:4700::1111]/x.png",
            "http://[64:ff9b::808:808]/x.png",
            "http://[2002:808:808::1]/x.png",
        ] {
            let target = resolve_remote_target(allowed).expect(allowed);
            assert!(target.pinned.is_none(), "IP literals are not pinned");
        }
    }

    #[test]
    fn reserved_ipv4_ranges_are_not_public() {
        for blocked in [
            "192.0.0.1",
            "192.0.0.170",
            "192.0.2.5",
            "198.18.0.1",
            "198.19.255.254",
            "198.51.100.7",
            "203.0.113.9",
            "240.0.0.1",
            "255.255.255.254",
            "255.255.255.255",
            "100.127.255.255",
            "0.1.2.3",
            "224.0.0.1",
            "169.254.169.254",
            "192.88.99.1",
        ] {
            assert!(is_non_public_ip(blocked.parse().unwrap()), "{blocked}");
        }
        for allowed in [
            "8.8.8.8",
            "1.1.1.1",
            "198.20.0.1",
            "100.128.0.1",
            "223.255.255.255",
        ] {
            assert!(!is_non_public_ip(allowed.parse().unwrap()), "{allowed}");
        }
    }

    #[test]
    fn a_mixed_dns_answer_is_rejected_and_the_first_public_address_is_pinned() {
        let public: SocketAddr = "93.184.216.34:443".parse().unwrap();
        let private: SocketAddr = "10.0.0.5:443".parse().unwrap();
        assert!(select_public_address(&[public, private]).is_err());
        assert!(select_public_address(&[]).is_err());
        assert_eq!(select_public_address(&[public]).unwrap(), public);
    }

    #[test]
    fn local_backend_policy_allows_loopback_and_private_lan_only() {
        assert!(is_allowed_local_backend_ip("127.0.0.1".parse().unwrap()));
        assert!(is_allowed_local_backend_ip("192.168.1.21".parse().unwrap()));
        assert!(is_allowed_local_backend_ip("fd00::21".parse().unwrap()));
        assert!(!is_allowed_local_backend_ip("169.254.1.1".parse().unwrap()));
        assert!(!is_allowed_local_backend_ip("100.64.0.1".parse().unwrap()));
        assert!(!is_allowed_local_backend_ip("8.8.8.8".parse().unwrap()));
    }

    #[test]
    fn safe_child_rejects_traversal_and_external_symlink_targets() {
        let workspace = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(workspace.path().join("inside.png"), b"ok").unwrap();
        fs::write(outside.path().join("secret.png"), b"secret").unwrap();

        assert!(safe_child(workspace.path(), "../secret.png").is_err());
        assert_eq!(
            safe_child(workspace.path(), "inside.png").unwrap(),
            workspace.path().join("inside.png").canonicalize().unwrap()
        );

        let link = workspace.path().join("outside");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(outside.path(), &link);
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(outside.path(), &link);
        if linked.is_ok() {
            assert!(safe_child(workspace.path(), "outside/secret.png").is_err());
        }
    }
}
