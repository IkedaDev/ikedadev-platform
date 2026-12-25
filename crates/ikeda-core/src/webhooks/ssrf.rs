use crate::error::AppError;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use url::Url;

/// Checks if an IPv4 address is private, loopback, link-local, metadata, or otherwise non-public.
#[must_use]
fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_loopback() // 127.0.0.0/8
        || ip.is_private() // 10/8, 172.16/12, 192.168/16
        || ip.is_link_local() // 169.254.0.0/16 (includes 169.254.169.254 GCP/AWS metadata)
        || ip.is_unspecified() // 0.0.0.0
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || (octets[0] == 100 && (octets[1] & 0b1100_0000) == 64) // 100.64.0.0/10 CGNAT
        || (octets[0] == 198 && (octets[1] & 0xfe) == 18) // 198.18.0.0/15 Benchmarking
        || octets[0] >= 240 // 240.0.0.0/4 Reserved Class E
        || octets[0] == 0 // 0.0.0.0/8
}

/// Checks if an IPv6 address is loopback, unique-local, link-local, NAT64, or mapped to a blocked IPv4.
#[must_use]
fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    let segs = ip.segments();
    // NAT64 Well-Known Prefix 64:ff9b::/96 (RFC 6052)
    if segs[0] == 0x0064
        && segs[1] == 0xff9b
        && segs[2] == 0
        && segs[3] == 0
        && segs[4] == 0
        && segs[5] == 0
    {
        let embedded_v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_blocked_ipv4(embedded_v4);
    }
    // Deprecated IPv4-compatible IPv6 (::/96)
    if segs[0] == 0 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 && segs[4] == 0 && segs[5] == 0
    {
        return true;
    }
    let seg0 = segs[0];
    ip.is_loopback() // ::1
        || ip.is_unspecified() // ::
        || ip.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00 // fc00::/7 Unique Local (ULA)
        || (seg0 & 0xffc0) == 0xfe80 // fe80::/10 Link-Local
        || (seg0 & 0xffc0) == 0xfec0 // fec0::/10 Deprecated Site-Local
        || (seg0 == 0x2001 && segs[1] == 0x0db8) // 2001:db8::/32 Documentation
}

/// Checks if an IP address is blocked by SSRF policy.
#[must_use]
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

/// Strict Anti-SSRF validation for SSG Deploy Hook target URLs.
/// Requires `https://`, rejects credentials in URL, blocks `localhost`, `.local`, `.internal`,
/// metadata hostnames, and private/loopback/link-local IPv4 and IPv6 addresses.
pub fn validate_webhook_target_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err(AppError::BadRequest(
            "target_url must be a valid HTTPS URL up to 2048 characters".to_string(),
        ));
    }

    let parsed = Url::parse(trimmed)
        .map_err(|_| AppError::BadRequest("target_url is not a valid URL".to_string()))?;

    if parsed.scheme() != "https" {
        return Err(AppError::BadRequest(
            "Deploy Hook target_url must use https://".to_string(),
        ));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::BadRequest(
            "Deploy Hook target_url must not contain embedded credentials".to_string(),
        ));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::BadRequest("target_url must include a host".to_string()))?;

    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata.google.internal"
        || host_lower == "metadata"
    {
        return Err(AppError::BadRequest(format!(
            "SSRF protection blocked disallowed host: '{host}'"
        )));
    }

    // Strip brackets from IPv6 literals if present
    let host_unbracketed = host_lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&host_lower);

    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(AppError::BadRequest(format!(
                "SSRF protection blocked non-public IP address: '{ip}'"
            )));
        }
    }

    Ok(trimmed.to_string())
}

/// Validates and deduplicates webhook event names against a service-specific `allowed` whitelist.
pub fn validate_webhook_events(
    events: &[String],
    allowed: &[&str],
) -> Result<Vec<String>, AppError> {
    if events.is_empty() {
        return Err(AppError::BadRequest(
            "At least one webhook event must be specified".to_string(),
        ));
    }
    let mut normalized = Vec::with_capacity(events.len());
    for event in events {
        let e = event.trim();
        if !allowed.contains(&e) {
            return Err(AppError::BadRequest(format!(
                "Unsupported webhook event: '{e}'"
            )));
        }
        if !normalized.iter().any(|existing: &String| existing == e) {
            normalized.push(e.to_string());
        }
    }
    Ok(normalized)
}

/// Resolves a hostname (or IP literal) via DNS and rejects any private, loopback, link-local,
/// metadata, or otherwise non-public IP address.
///
/// Useful for validating outbound TCP targets (e.g. SMTP hosts) against SSRF.
pub async fn validate_host_dns_not_blocked(
    host: &str,
    port: u16,
) -> Result<Vec<SocketAddr>, AppError> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest("Host cannot be empty".to_string()));
    }

    let host_lower = trimmed.trim_end_matches('.').to_ascii_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata.google.internal"
        || host_lower == "metadata"
    {
        return Err(AppError::BadRequest(format!(
            "SSRF protection blocked disallowed host: '{trimmed}'"
        )));
    }

    let unbracketed = host_lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&host_lower);

    if let Ok(ip) = unbracketed.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(AppError::BadRequest(format!(
                "SSRF protection blocked non-public IP address: '{ip}'"
            )));
        }
        return Ok(vec![SocketAddr::new(ip, port)]);
    }

    let resolved: Vec<SocketAddr> = tokio::net::lookup_host((unbracketed, port))
        .await
        .map_err(|e| AppError::BadRequest(format!("Failed to resolve host '{trimmed}': {e}")))?
        .collect();

    if resolved.is_empty() {
        return Err(AppError::BadRequest(format!(
            "Host '{trimmed}' did not resolve to any IP address"
        )));
    }

    for addr in &resolved {
        if is_blocked_ip(addr.ip()) {
            return Err(AppError::BadRequest(format!(
                "SSRF protection blocked resolved non-public IP '{}' for host '{trimmed}'",
                addr.ip()
            )));
        }
    }

    Ok(resolved)
}

/// Resolves DNS for a validated webhook URL, rejects any non-public IP address,
/// and returns a redirect-disabled `reqwest::Client` pinned to the verified IP
/// to prevent both DNS-based SSRF and DNS rebinding.
pub async fn build_ssrf_safe_client(
    safe_url: &str,
    timeout: Duration,
) -> Result<reqwest::Client, AppError> {
    let parsed = Url::parse(safe_url)
        .map_err(|_| AppError::BadRequest("target_url is not a valid URL".to_string()))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::BadRequest("target_url must include a host".to_string()))?;
    let port = parsed.port_or_known_default().unwrap_or(443);

    let resolved = validate_host_dns_not_blocked(host, port).await?;
    let pinned = resolved[0];

    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);

    // Pin DNS resolution for domain hosts; IP literals connect directly without `.resolve()`.
    if matches!(parsed.host(), Some(url::Host::Domain(_))) {
        builder = builder.resolve(host, pinned);
    }

    builder.build().map_err(|e| {
        AppError::InternalServerError(format!("Failed to build webhook HTTP client: {e}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_targets() {
        let blocked = [
            "http://api.cloudflare.com/hook",
            "https://localhost/hook",
            "https://foo.localhost/hook",
            "https://service.internal/hook",
            "https://metadata.google.internal/computeMetadata/v1/",
            "https://127.0.0.1/hook",
            "https://169.254.169.254/latest/meta-data/",
            "https://10.0.0.1/hook",
            "https://192.168.1.1/hook",
            "https://[::1]/hook",
            "https://user:pass@api.cloudflare.com/hook",
        ];
        for url in blocked {
            assert!(
                validate_webhook_target_url(url).is_err(),
                "Expected SSRF block for {url}"
            );
        }
    }

    #[test]
    fn allows_valid_public_https_url() {
        let ok = validate_webhook_target_url(
            "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc123",
        );
        assert!(ok.is_ok());
    }
}
