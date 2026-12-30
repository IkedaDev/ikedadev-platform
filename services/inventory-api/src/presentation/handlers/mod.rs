pub mod movement_handlers;
pub mod reservation_handlers;
pub mod stock_handlers;
pub mod warehouse_handlers;

use axum::http::HeaderMap;
use ikeda_core::error::AppError;

/// Extracts the mandatory `Idempotency-Key` HTTP header for mutating inventory endpoints.
pub fn extract_idempotency_key(headers: &HeaderMap) -> Result<String, AppError> {
    let Some(raw) = headers.get("idempotency-key") else {
        return Err(AppError::BadRequest(
            "Missing required header: 'Idempotency-Key'".to_string(),
        ));
    };
    let s = raw.to_str().map_err(|_| {
        AppError::BadRequest("Header 'Idempotency-Key' contains invalid characters".to_string())
    })?;
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "Header 'Idempotency-Key' cannot be empty".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}
