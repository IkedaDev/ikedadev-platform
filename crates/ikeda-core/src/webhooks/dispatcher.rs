use crate::webhooks::ssrf::{build_ssrf_safe_client, validate_webhook_target_url};
use crate::webhooks::types::WebhookDeliveryResult;
use chrono::Utc;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::time::Duration;

type HmacSha256 = Hmac<Sha256>;

/// Default outbound HTTP timeout for Deploy Hook deliveries.
pub const DEFAULT_WEBHOOK_TIMEOUT: Duration = Duration::from_secs(5);

/// Computes the replay-resistant `X-Ikeda-Signature` header value (`t=<ts>,v1=<hex>`)
/// over `{timestamp}.{raw_body}` using HMAC-SHA256.
#[must_use]
pub fn compute_ikeda_webhook_signature(secret: &str, timestamp: i64, raw_body: &[u8]) -> String {
    let mut mac = match HmacSha256::new_from_slice(secret.as_bytes()) {
        Ok(m) => m,
        Err(_) => return String::new(),
    };
    let prefix = format!("{timestamp}.");
    mac.update(prefix.as_bytes());
    mac.update(raw_body);
    let sig_hex = hex::encode(mac.finalize().into_bytes());
    format!("t={timestamp},v1={sig_hex}")
}

/// Delivers a JSON payload to a Deploy Hook URL using strict anti-SSRF validation,
/// DNS pinning, redirect blocking, and controlled timeout.
///
/// Never panics or propagates transport errors; returns `WebhookDeliveryResult`
/// with `status_code = 0` and `ok = false` on network/SSRF failure so callers can
/// reliably record the delivery attempt.
pub async fn deliver_webhook(
    target_url: &str,
    payload: &serde_json::Value,
) -> WebhookDeliveryResult {
    deliver_webhook_with_timeout(target_url, payload, DEFAULT_WEBHOOK_TIMEOUT).await
}

/// Same as [`deliver_webhook`] with a custom timeout.
pub async fn deliver_webhook_with_timeout(
    target_url: &str,
    payload: &serde_json::Value,
    timeout: Duration,
) -> WebhookDeliveryResult {
    deliver_signed_webhook_with_timeout(target_url, payload, None, None, timeout).await
}

/// Delivers a JSON payload with optional HMAC-SHA256 signature (`X-Ikeda-Signature`,
/// `X-Ikeda-Timestamp`, `X-Ikeda-Event`) using strict anti-SSRF validation, DNS pinning,
/// redirect blocking, and default timeout.
pub async fn deliver_signed_webhook(
    target_url: &str,
    payload: &serde_json::Value,
    signing_secret: Option<&str>,
    event_name: Option<&str>,
) -> WebhookDeliveryResult {
    deliver_signed_webhook_with_timeout(
        target_url,
        payload,
        signing_secret,
        event_name,
        DEFAULT_WEBHOOK_TIMEOUT,
    )
    .await
}

/// Same as [`deliver_signed_webhook`] with a custom timeout.
pub async fn deliver_signed_webhook_with_timeout(
    target_url: &str,
    payload: &serde_json::Value,
    signing_secret: Option<&str>,
    event_name: Option<&str>,
    timeout: Duration,
) -> WebhookDeliveryResult {
    let safe_url = match validate_webhook_target_url(target_url) {
        Ok(u) => u,
        Err(err) => {
            return WebhookDeliveryResult {
                status_code: 0,
                ok: false,
                error: Some(err.to_string()),
            };
        }
    };

    let safe_client = match build_ssrf_safe_client(&safe_url, timeout).await {
        Ok(c) => c,
        Err(err) => {
            return WebhookDeliveryResult {
                status_code: 0,
                ok: false,
                error: Some(err.to_string()),
            };
        }
    };

    let raw_body = match serde_json::to_vec(payload) {
        Ok(b) => b,
        Err(err) => {
            return WebhookDeliveryResult {
                status_code: 0,
                ok: false,
                error: Some(format!("Failed to serialize webhook payload: {err}")),
            };
        }
    };

    let timestamp = Utc::now().timestamp();
    let mut req = safe_client
        .post(&safe_url)
        .timeout(timeout)
        .header("User-Agent", "ikeda-deploy-hooks/1.0")
        .header("Content-Type", "application/json")
        .header("X-Ikeda-Timestamp", timestamp.to_string());

    if let Some(ev) = event_name.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header("X-Ikeda-Event", ev);
    }

    if let Some(secret) = signing_secret.map(str::trim).filter(|s| !s.is_empty()) {
        let signature = compute_ikeda_webhook_signature(secret, timestamp, &raw_body);
        if !signature.is_empty() {
            req = req.header("X-Ikeda-Signature", signature);
        }
    }

    match req.body(raw_body).send().await {
        Ok(res) => {
            let code = i16::try_from(res.status().as_u16()).unwrap_or(500);
            let ok = (200..300).contains(&code);
            WebhookDeliveryResult {
                status_code: code,
                ok,
                error: if ok {
                    None
                } else {
                    Some(format!("Webhook responded with HTTP {code}"))
                },
            }
        }
        Err(err) => WebhookDeliveryResult {
            status_code: 0,
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_ikeda_webhook_signature_is_deterministic_and_formatted() {
        let sig = compute_ikeda_webhook_signature(
            "whsec_test_123",
            1_700_000_000,
            br#"{"event":"platform.subscription.suspended"}"#,
        );
        assert!(sig.starts_with("t=1700000000,v1="));
        let v1 = sig.strip_prefix("t=1700000000,v1=").unwrap();
        assert_eq!(v1.len(), 64);
        assert!(v1.chars().all(|c| c.is_ascii_hexdigit()));

        // Different payload yields different signature
        let sig2 = compute_ikeda_webhook_signature(
            "whsec_test_123",
            1_700_000_000,
            br#"{"event":"platform.subscription.reactivated"}"#,
        );
        assert_ne!(sig, sig2);
    }
}
