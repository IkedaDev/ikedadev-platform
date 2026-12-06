use crate::webhooks::ssrf::{build_ssrf_safe_client, validate_webhook_target_url};
use crate::webhooks::types::WebhookDeliveryResult;
use std::time::Duration;

/// Default outbound HTTP timeout for Deploy Hook deliveries.
pub const DEFAULT_WEBHOOK_TIMEOUT: Duration = Duration::from_secs(5);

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

    match safe_client
        .post(&safe_url)
        .timeout(timeout)
        .header("User-Agent", "ikeda-deploy-hooks/1.0")
        .json(payload)
        .send()
        .await
    {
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
