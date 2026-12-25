use hmac::{Hmac, Mac};
use ikeda_core::error::AppError;
use sha2::Sha256;

pub(super) type HmacSha256 = Hmac<Sha256>;
/// Computes the official Mercado Pago HMAC-SHA256 `v1` signature hex digest for
/// manifest `id:<data_id>;request-id:<x_request_id>;ts:<ts>;`.
pub fn compute_mercadopago_signature(
    secret: &str,
    data_id: &str,
    request_id: &str,
    ts: &str,
) -> Result<String, AppError> {
    let manifest = format!(
        "id:{};request-id:{};ts:{};",
        data_id.to_ascii_lowercase(),
        request_id,
        ts
    );
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| {
        AppError::InternalServerError(format!("Failed to initialize HMAC-SHA256: {e}"))
    })?;
    mac.update(manifest.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

/// Verifies the official Mercado Pago `x-signature` header (`ts=<ts>,v1=<hex>`) in constant time.
pub fn verify_mercadopago_signature(
    secret: &str,
    x_signature: &str,
    x_request_id: &str,
    data_id: &str,
) -> Result<bool, AppError> {
    let mut ts: Option<&str> = None;
    let mut v1: Option<&str> = None;

    for part in x_signature.split(',') {
        if let Some((k, v)) = part.trim().split_once('=') {
            match k.trim() {
                "ts" => ts = Some(v.trim()),
                "v1" => v1 = Some(v.trim()),
                _ => {}
            }
        }
    }

    let (Some(ts_val), Some(v1_hex)) = (ts, v1) else {
        return Ok(false);
    };

    let Ok(provided_bytes) = hex::decode(v1_hex) else {
        return Ok(false);
    };

    let manifest = format!(
        "id:{};request-id:{};ts:{};",
        data_id.to_ascii_lowercase(),
        x_request_id,
        ts_val
    );

    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| {
        AppError::InternalServerError(format!("Failed to initialize HMAC-SHA256: {e}"))
    })?;
    mac.update(manifest.as_bytes());
    Ok(mac.verify_slice(&provided_bytes).is_ok())
}

/// Verifies a Mercado Pago `x-signature` when `data.id` is omitted from the URL query string
/// (manifest: `request-id:<x_request_id>;ts:<ts>;`).
pub fn verify_mercadopago_signature_without_id(
    secret: &str,
    x_signature: &str,
    x_request_id: &str,
) -> Result<bool, AppError> {
    let mut ts: Option<&str> = None;
    let mut v1: Option<&str> = None;

    for part in x_signature.split(',') {
        if let Some((k, v)) = part.trim().split_once('=') {
            match k.trim() {
                "ts" => ts = Some(v.trim()),
                "v1" => v1 = Some(v.trim()),
                _ => {}
            }
        }
    }

    let (Some(ts_val), Some(v1_hex)) = (ts, v1) else {
        return Ok(false);
    };

    let Ok(provided_bytes) = hex::decode(v1_hex) else {
        return Ok(false);
    };

    let manifest = format!("request-id:{x_request_id};ts:{ts_val};");

    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| {
        AppError::InternalServerError(format!("Failed to initialize HMAC-SHA256: {e}"))
    })?;
    mac.update(manifest.as_bytes());
    Ok(mac.verify_slice(&provided_bytes).is_ok())
}
