use crate::error::AppError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use jsonwebtoken::{decode, Algorithm, DecodingKey, Validation};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Deserialize)]
struct QStashPublishResponse {
    #[serde(rename = "messageId")]
    message_id: String,
}

#[derive(Debug, Deserialize)]
struct UpstashSignatureClaims {
    iss: String,
    body: String,
}

/// Verifies an `Upstash-Signature` JWT against a single signing key and the raw HTTP body.
pub fn verify_upstash_signature_with_key(
    signing_key: &str,
    signature_header: &str,
    raw_body: &[u8],
) -> Result<(), AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    validation.validate_aud = false;
    validation.leeway = 5;

    let token_data = decode::<UpstashSignatureClaims>(
        signature_header.trim(),
        &DecodingKey::from_secret(signing_key.as_bytes()),
        &validation,
    )
    .map_err(|e| {
        AppError::Unauthorized(format!("Invalid Upstash-Signature JWT ({:?})", e.kind()))
    })?;

    if token_data.claims.iss != "Upstash" {
        return Err(AppError::Unauthorized(
            "Invalid Upstash-Signature issuer".to_string(),
        ));
    }

    let computed = URL_SAFE_NO_PAD.encode(Sha256::digest(raw_body));
    let normalized_expected = token_data
        .claims
        .body
        .trim()
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_");
    if computed != normalized_expected {
        return Err(AppError::Unauthorized(
            "Upstash-Signature body digest mismatch".to_string(),
        ));
    }

    Ok(())
}

/// Verifies an `Upstash-Signature` header against `current_signing_key` and an optional rotated `next_signing_key`.
pub fn verify_upstash_signature(
    signature_header: &str,
    raw_body: &[u8],
    current_signing_key: &str,
    next_signing_key: Option<&str>,
) -> Result<(), AppError> {
    if signature_header.trim().is_empty() {
        return Err(AppError::Unauthorized(
            "Missing Upstash-Signature header".to_string(),
        ));
    }

    let current_err =
        match verify_upstash_signature_with_key(current_signing_key, signature_header, raw_body) {
            Ok(()) => return Ok(()),
            Err(err) => err,
        };

    let mut next_err: Option<AppError> = None;
    if let Some(next_key) = next_signing_key {
        if !next_key.trim().is_empty() {
            match verify_upstash_signature_with_key(next_key, signature_header, raw_body) {
                Ok(()) => return Ok(()),
                Err(err) => next_err = Some(err),
            }
        }
    }

    tracing::warn!(
        current_error = %current_err,
        next_error = ?next_err.as_ref().map(ToString::to_string),
        raw_body_len = raw_body.len(),
        "Upstash-Signature verification failed"
    );

    Err(AppError::Unauthorized(
        "Upstash-Signature verification failed".to_string(),
    ))
}

/// Publishes a delayed JSON message via Upstash QStash (`Upstash-Delay` + `Upstash-Retries`).
pub async fn publish_qstash_delayed<T: Serialize + ?Sized>(
    client: &Client,
    base_url: &str,
    token: &str,
    callback_url: &str,
    delay_seconds: u64,
    retries: u8,
    payload: &T,
) -> Result<String, AppError> {
    let publish_url = format!("{}/{}", base_url.trim_end_matches('/'), callback_url);

    let response = client
        .post(&publish_url)
        .bearer_auth(token)
        .header("Upstash-Delay", format!("{delay_seconds}s"))
        .header("Upstash-Retries", retries.to_string())
        .json(payload)
        .send()
        .await
        .map_err(|e| {
            AppError::InternalServerError(format!("Failed to schedule message via QStash: {e}"))
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown QStash error".to_string());
        return Err(AppError::InternalServerError(format!(
            "QStash rejected delayed message ({status}): {body}"
        )));
    }

    let res: QStashPublishResponse = response.json().await.map_err(|e| {
        AppError::InternalServerError(format!("Failed to parse QStash response: {e}"))
    })?;
    Ok(res.message_id)
}

/// Publishes a raw JSON payload via Upstash QStash with retry configuration and
/// `Upstash-Forward-*` headers (preserving exact bytes for HMAC verification at destination).
#[allow(clippy::too_many_arguments)]
pub async fn publish_qstash_with_headers(
    client: &Client,
    base_url: &str,
    token: &str,
    target_url: &str,
    retries: u8,
    retry_delay: Option<&str>,
    forward_headers: &[(&str, &str)],
    raw_body: Vec<u8>,
) -> Result<String, AppError> {
    let publish_url = format!("{}/{}", base_url.trim_end_matches('/'), target_url);

    let mut req = client
        .post(&publish_url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header("Upstash-Retries", retries.to_string());

    if let Some(delay_expr) = retry_delay.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header("Upstash-Retry-Delay", delay_expr);
    }

    for (name, value) in forward_headers {
        let header_name = format!("Upstash-Forward-{name}");
        req = req.header(header_name, *value);
    }

    let response = req.body(raw_body).send().await.map_err(|e| {
        AppError::InternalServerError(format!("Failed to publish message via QStash: {e}"))
    })?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown QStash error".to_string());
        return Err(AppError::InternalServerError(format!(
            "QStash rejected message ({status}): {body}"
        )));
    }

    let res: QStashPublishResponse = response.json().await.map_err(|e| {
        AppError::InternalServerError(format!("Failed to parse QStash response: {e}"))
    })?;
    Ok(res.message_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{encode, EncodingKey, Header};

    #[derive(Serialize)]
    struct TestClaims {
        iss: String,
        body: String,
        exp: i64,
    }

    fn sign(key: &str, iss: &str, raw_body: &[u8]) -> String {
        let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(raw_body));
        let claims = TestClaims {
            iss: iss.to_string(),
            body: digest,
            exp: chrono::Utc::now().timestamp() + 300,
        };
        encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(key.as_bytes()),
        )
        .unwrap()
    }

    #[test]
    fn verifies_current_and_rotated_next_key() {
        let body = br#"{"tenant_id":"00000000-0000-0000-0000-000000000001","webhook_id":"00000000-0000-0000-0000-000000000002"}"#;
        let sig_current = sign("current-key", "Upstash", body);
        let sig_next = sign("next-key", "Upstash", body);

        assert!(
            verify_upstash_signature(&sig_current, body, "current-key", Some("next-key")).is_ok()
        );
        assert!(verify_upstash_signature(&sig_next, body, "current-key", Some("next-key")).is_ok());
        assert!(verify_upstash_signature(
            &sig_current,
            b"tampered",
            "current-key",
            Some("next-key")
        )
        .is_err());

        let bad_iss = sign("current-key", "NotUpstash", body);
        assert!(verify_upstash_signature(&bad_iss, body, "current-key", None).is_err());
    }

    #[test]
    fn verifies_standard_base64_body_digest_and_optional_aud_claim() {
        use base64::engine::general_purpose::STANDARD;

        #[derive(Serialize)]
        struct ClaimsWithAud {
            iss: String,
            aud: String,
            body: String,
            exp: i64,
        }

        // SHA-256 in standard base64 contains '/' and '=' characters
        let body = br#"{"tenant_id":"57e2f044-68d0-41da-ac4a-af52a337dbbc","webhook_id":"1b3329ef-2eec-4c58-873a-9142f2e1cee2"}"#;
        let std_digest = STANDARD.encode(Sha256::digest(body));
        assert!(std_digest.contains('/'));

        let claims = ClaimsWithAud {
            iss: "Upstash".to_string(),
            aud: "https://platform-bff-qa.ikedadev.com".to_string(),
            body: std_digest,
            exp: chrono::Utc::now().timestamp() + 300,
        };
        let token = encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(b"current-key"),
        )
        .unwrap();

        assert!(verify_upstash_signature(&token, body, "current-key", None).is_ok());
    }
}
