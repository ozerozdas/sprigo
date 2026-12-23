//! Public-host check for repo tutor imports (format 2): resolves the URL's host and rejects addresses that would
//! let a crafted link reach the machine, the LAN, the cloud metadata service or a non-unicast range.
//! `repo_http` pins the returned addresses into its reqwest client, so the request cannot re-resolve to another
//! address between the check and the connection (no DNS-rebinding window); redirects are refused there too.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};

/// Prefix of errors that mean the target itself is not allowed (UI: "unsupported").
pub const ERR_UNSUPPORTED: &str = "unsupported:";
/// Prefix of errors that mean the host could not be resolved (UI: "network").
pub const ERR_RESOLVE: &str = "resolve:";
/// Prefix of errors that mean the resolved address is not a public destination (UI: "unsupported").
pub const ERR_BLOCKED: &str = "blocked:";

/// Whether `ip` is not a public unicast destination: loopback, private, link-local, unspecified, CGNAT,
/// unique-local, IPv4-mapped/IPv4-compatible, 6to4/NAT64 embedding a blocked IPv4, multicast, broadcast,
/// documentation, benchmarking, reserved and deprecated site-local ranges.
pub fn blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => blocked_v4(v4),
        IpAddr::V6(v6) => blocked_v6(v6),
    }
}

fn blocked_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, ..] = ip.octets();
    a == 0 // 0.0.0.0/8 ("this network"; includes the unspecified address)
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10 carrier-grade NAT
        || (a == 192 && b == 0 && c == 0) // 192.0.0.0/24 IETF protocol assignments
        || (a == 192 && b == 88 && c == 99) // 192.88.99.0/24 deprecated 6to4 relay anycast
        || (a == 192 && b == 0 && c == 2) // 192.0.2.0/24 documentation
        || (a == 198 && (b == 18 || b == 19)) // 198.18.0.0/15 benchmarking
        || (a == 198 && b == 51 && c == 100) // 198.51.100.0/24 documentation
        || (a == 203 && b == 0 && c == 113) // 203.0.113.0/24 documentation
        || a >= 240 // 240.0.0.0/4 reserved (includes broadcast)
}

fn embedded_v4(hi: u16, lo: u16) -> Ipv4Addr {
    Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8)
}

fn blocked_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    let [first, second, third, .., seventh, eighth] = s;
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.to_ipv4_mapped().is_some() // ::ffff:a.b.c.d, even when the mapped IPv4 is public
        || s[..6].iter().all(|x| *x == 0) // ::/96 IPv4-compatible (includes :: and ::1)
        || (first & 0xfe00) == 0xfc00 // fc00::/7 unique local
        || (first & 0xffc0) == 0xfe80 // fe80::/10 link-local
        || (first & 0xffc0) == 0xfec0 // fec0::/10 deprecated site-local
        || (first == 0x2002 && blocked_v4(embedded_v4(second, third))) // 2002::/16 6to4 (embedded IPv4)
        || (first == 0x0064 && second == 0xff9b && third == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0
            && blocked_v4(embedded_v4(seventh, eighth))) // 64:ff9b::/96 NAT64 (embedded IPv4)
        || (first == 0x0064 && second == 0xff9b && third == 1) // 64:ff9b:1::/48 local-use NAT64
}

/// `Err` when there is nothing to connect to (`resolve:`) or any resolved address is blocked (`blocked:`).
pub fn address_problem(addrs: &[IpAddr]) -> Result<(), String> {
    if addrs.is_empty() {
        return Err(format!("{ERR_RESOLVE}host resolved to no address"));
    }
    if let Some(ip) = addrs.iter().find(|ip| blocked_ip(**ip)) {
        return Err(format!("{ERR_BLOCKED}host resolves to a non-public address ({ip})"));
    }
    Ok(())
}

/// A validated https URL target: the host (for reqwest's pinned DNS override) and its resolved public addresses.
#[derive(Debug)]
pub struct PublicTarget {
    pub host: String,
    pub addrs: Vec<SocketAddr>,
}

/// Validate `url` as an https URL without credentials, resolve its host on its port (443 by default) and reject an
/// unresolvable host (`resolve:`) or any non-public address (`blocked:`), plus unsupported URLs (`unsupported:`).
pub async fn public_target(url: &str) -> Result<PublicTarget, String> {
    let parsed = tauri::Url::parse(url).map_err(|_| format!("{ERR_UNSUPPORTED}invalid URL"))?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(format!("{ERR_UNSUPPORTED}unsupported URL"));
    }
    let port = parsed.port_or_known_default().ok_or_else(|| format!("{ERR_UNSUPPORTED}URL has no port"))?;
    let raw = parsed.host_str().ok_or_else(|| format!("{ERR_UNSUPPORTED}URL has no host"))?;
    let host = raw.trim_start_matches('[').trim_end_matches(']').to_string();
    if host.is_empty() {
        return Err(format!("{ERR_UNSUPPORTED}URL has no host"));
    }
    let addrs: Vec<SocketAddr> = match host.parse::<IpAddr>() {
        Ok(ip) => vec![SocketAddr::new(ip, port)],
        Err(_) => {
            let lookup = host.clone();
            tauri::async_runtime::spawn_blocking(move || -> Result<Vec<SocketAddr>, String> {
                let resolved = (lookup.as_str(), port).to_socket_addrs().map_err(|e| format!("{ERR_RESOLVE}{e}"))?;
                Ok(resolved.collect())
            })
            .await
            .map_err(|e| format!("{ERR_RESOLVE}{e}"))??
        }
    };
    let ips: Vec<IpAddr> = addrs.iter().map(|a| a.ip()).collect();
    address_problem(&ips)?;
    Ok(PublicTarget { host, addrs })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocked(s: &str) -> bool {
        blocked_ip(s.parse().unwrap())
    }

    #[test]
    fn rejects_local_special_and_reserved_ipv4() {
        for ip in [
            "0.0.0.0", "0.1.2.3", "127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.255.255",
            "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.254", "169.254.169.254",
            "100.64.0.1", "100.127.255.255", "224.0.0.1", "239.255.255.255", "255.255.255.255",
            "198.18.0.1", "198.19.255.255", "192.0.0.1", "192.88.99.1", "240.0.0.1", "255.255.255.254",
            "192.0.2.1", "198.51.100.1", "203.0.113.1",
        ] {
            assert!(blocked(ip), "{ip} should be blocked");
        }
    }

    #[test]
    fn allows_public_ipv4_and_range_edges() {
        for ip in [
            "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0",
            "192.169.0.1", "169.253.255.255", "223.255.255.254", "140.82.112.3",
            "198.17.255.255", "198.20.0.0", "192.0.1.1", "192.88.98.255", "192.88.100.0",
        ] {
            assert!(!blocked(ip), "{ip} should be allowed");
        }
        assert!(blocked("192.0.2.0"));
        assert!(blocked("198.51.100.0"));
        assert!(blocked("203.0.113.0"));
        assert!(!blocked("192.0.3.0"));
        assert!(!blocked("198.51.101.0"));
        assert!(!blocked("203.0.114.0"));
    }

    #[test]
    fn rejects_local_special_mapped_and_embedded_ipv6() {
        for ip in [
            "::1", "::", "fc00::1", "fd12:3456:789a::1", "fe80::1", "febf:ffff::1", "fec0::1", "ff02::1",
            "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:100.64.0.1",
            "::ffff:8.8.8.8", "::127.0.0.1", "::8.8.8.8", "::192.168.1.1",
            "2002:7f00:1::", "2002:0a00:0001::", "2002:c0a8:0101::",
            "64:ff9b::127.0.0.1", "64:ff9b::10.0.0.1", "64:ff9b:1::1",
        ] {
            assert!(blocked(ip), "{ip} should be blocked");
        }
    }

    #[test]
    fn allows_public_ipv6_and_public_embedded_ipv4() {
        for ip in [
            "2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2001:4860:4860::8888",
            "2002:0808:0808::1", "64:ff9b::8.8.8.8",
        ] {
            assert!(!blocked(ip), "{ip} should be allowed");
        }
    }

    #[test]
    fn address_list_rejects_empty_and_any_blocked_address_with_prefixes() {
        let public: IpAddr = "8.8.8.8".parse().unwrap();
        let private: IpAddr = "192.168.1.5".parse().unwrap();
        assert!(address_problem(&[]).unwrap_err().starts_with(ERR_RESOLVE));
        assert!(address_problem(&[public]).is_ok());
        assert!(address_problem(&[public, private]).unwrap_err().starts_with(ERR_BLOCKED));
        assert!(address_problem(&[private, public]).unwrap_err().starts_with(ERR_BLOCKED));
    }

    #[test]
    fn public_target_validates_scheme_credentials_and_public_addresses() {
        let target = tauri::async_runtime::block_on(public_target("https://8.8.8.8/x")).unwrap();
        assert_eq!(target.host, "8.8.8.8");
        assert_eq!(target.addrs, vec!["8.8.8.8:443".parse::<SocketAddr>().unwrap()]);
        let err = tauri::async_runtime::block_on(public_target("http://8.8.8.8/x")).unwrap_err();
        assert!(err.starts_with(ERR_UNSUPPORTED));
        let err = tauri::async_runtime::block_on(public_target("https://user:pass@8.8.8.8/x")).unwrap_err();
        assert!(err.starts_with(ERR_UNSUPPORTED));
        let err = tauri::async_runtime::block_on(public_target("https://127.0.0.1/x")).unwrap_err();
        assert!(err.starts_with(ERR_BLOCKED));
    }
}
