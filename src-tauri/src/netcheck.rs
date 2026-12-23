//! Public-host check for repo tutor imports (format 2): resolves the URL's host and rejects addresses that would
//! let a crafted link reach the machine, the LAN, the cloud metadata service or a non-unicast range.
//! The check resolves before reqwest's own request, so a name can still re-resolve to another address in between
//! (DNS rebinding TOCTOU); the client's no-redirect, same-origin rules are the other half of the boundary.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};

/// Whether `ip` is not a public unicast destination: loopback, private, link-local, unspecified, CGNAT,
/// unique-local, IPv4-mapped, multicast or broadcast.
pub fn blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => blocked_v4(v4),
        IpAddr::V6(v6) => blocked_v6(v6),
    }
}

fn blocked_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 0 // 0.0.0.0/8 ("this network"; includes the unspecified address)
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10 carrier-grade NAT
}

fn blocked_v6(ip: Ipv6Addr) -> bool {
    let [first, ..] = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.to_ipv4_mapped().is_some() // ::ffff:a.b.c.d, even when the mapped IPv4 is public
        || (first & 0xfe00) == 0xfc00 // fc00::/7 unique local
        || (first & 0xffc0) == 0xfe80 // fe80::/10 link-local
}

/// `Err` when there is nothing to connect to or any resolved address is blocked.
pub fn address_problem(addrs: &[IpAddr]) -> Result<(), String> {
    if addrs.is_empty() {
        return Err("host resolved to no address".into());
    }
    if let Some(ip) = addrs.iter().find(|ip| blocked_ip(**ip)) {
        return Err(format!("host resolves to a non-public address ({ip})"));
    }
    Ok(())
}

/// Resolve `url`'s host on port 443 and reject a non-https URL, an unresolvable host or any non-public address.
#[tauri::command]
pub async fn check_public_host(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("unsupported URL".into());
    }
    let raw = parsed.host_str().ok_or("URL has no host")?;
    let host = raw.trim_start_matches('[').trim_end_matches(']').to_string();
    if host.is_empty() {
        return Err("URL has no host".into());
    }
    let addrs: Vec<IpAddr> = match host.parse::<IpAddr>() {
        Ok(ip) => vec![ip],
        Err(_) => tauri::async_runtime::spawn_blocking(move || -> Result<Vec<IpAddr>, String> {
            let resolved = (host.as_str(), 443u16).to_socket_addrs().map_err(|e| e.to_string())?;
            Ok(resolved.map(|a| a.ip()).collect())
        })
        .await
        .map_err(|e| e.to_string())??,
    };
    address_problem(&addrs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocked(s: &str) -> bool {
        blocked_ip(s.parse().unwrap())
    }

    #[test]
    fn rejects_local_private_and_special_ipv4() {
        for ip in [
            "0.0.0.0", "0.1.2.3", "127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.255.255",
            "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.254", "169.254.169.254",
            "100.64.0.1", "100.127.255.255", "224.0.0.1", "239.255.255.255", "255.255.255.255",
        ] {
            assert!(blocked(ip), "{ip} should be blocked");
        }
    }

    #[test]
    fn allows_public_ipv4_and_the_edges_of_cgnat() {
        for ip in [
            "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0",
            "192.169.0.1", "169.253.255.255", "223.255.255.254", "140.82.112.3",
        ] {
            assert!(!blocked(ip), "{ip} should be allowed");
        }
    }

    #[test]
    fn rejects_local_special_and_mapped_ipv6() {
        for ip in [
            "::1", "::", "fc00::1", "fd12:3456:789a::1", "fe80::1", "febf:ffff::1", "ff02::1",
            "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:100.64.0.1",
            "::ffff:8.8.8.8",
        ] {
            assert!(blocked(ip), "{ip} should be blocked");
        }
    }

    #[test]
    fn allows_public_ipv6() {
        for ip in ["2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2001:4860:4860::8888"] {
            assert!(!blocked(ip), "{ip} should be allowed");
        }
    }

    #[test]
    fn address_list_rejects_empty_and_any_blocked_address() {
        let public: IpAddr = "8.8.8.8".parse().unwrap();
        let private: IpAddr = "192.168.1.5".parse().unwrap();
        assert!(address_problem(&[]).is_err());
        assert!(address_problem(&[public]).is_ok());
        assert!(address_problem(&[public, private]).is_err());
        assert!(address_problem(&[private, public]).is_err());
    }
}
