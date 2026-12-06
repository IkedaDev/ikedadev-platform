use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::fmt;
use utoipa::ToSchema;
use uuid::Uuid;

/// Minimum allowed debounce cooldown window in seconds (30 seconds).
pub const MIN_COOLDOWN_SECONDS: i32 = 30;
/// Maximum allowed debounce cooldown window in seconds (1 hour).
pub const MAX_COOLDOWN_SECONDS: i32 = 3600;
/// Default debounce cooldown window in seconds (5 minutes).
pub const DEFAULT_COOLDOWN_SECONDS: i32 = 300;

/// Delivery mode for an SSG Deploy Hook.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WebhookTriggerMode {
    /// Fires immediately on every subscribed mutation.
    Immediate,
    /// Coalesces mutations into a single delayed trigger after `cooldown_seconds`.
    #[default]
    Debounced,
    /// Records pending changes without auto-triggering; admin triggers manually via flush.
    Manual,
}

impl WebhookTriggerMode {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Immediate => "IMMEDIATE",
            Self::Debounced => "DEBOUNCED",
            Self::Manual => "MANUAL",
        }
    }
}

impl fmt::Display for WebhookTriggerMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl TryFrom<&str> for WebhookTriggerMode {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value.trim().to_ascii_uppercase().as_str() {
            "IMMEDIATE" => Ok(Self::Immediate),
            "DEBOUNCED" => Ok(Self::Debounced),
            "MANUAL" => Ok(Self::Manual),
            other => Err(AppError::BadRequest(format!(
                "Invalid webhook trigger_mode: '{other}'. Expected IMMEDIATE, DEBOUNCED, or MANUAL"
            ))),
        }
    }
}

/// Validates that `cooldown_seconds` is within `MIN_COOLDOWN_SECONDS..=MAX_COOLDOWN_SECONDS`.
pub fn validate_cooldown_seconds(seconds: i32) -> Result<i32, AppError> {
    if !(MIN_COOLDOWN_SECONDS..=MAX_COOLDOWN_SECONDS).contains(&seconds) {
        return Err(AppError::BadRequest(format!(
            "cooldown_seconds must be between {MIN_COOLDOWN_SECONDS} and {MAX_COOLDOWN_SECONDS} seconds"
        )));
    }
    Ok(seconds)
}

/// Outcome of an outbound Deploy Hook HTTP delivery attempt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookDeliveryResult {
    pub status_code: i16,
    pub ok: bool,
    pub error: Option<String>,
}

/// Result returned when testing a Deploy Hook on demand.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WebhookTestResult {
    pub webhook_id: Uuid,
    pub status_code: i16,
    pub ok: bool,
}

/// Payload enqueued in QStash (or local in-memory timer) for a delayed Deploy Hook flush.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WebhookFlushPayload {
    pub tenant_id: Uuid,
    pub webhook_id: Uuid,
}

/// Delivery outcome for a single webhook during a manual or scheduled flush.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WebhookFlushItemResult {
    pub webhook_id: Uuid,
    pub status_code: i16,
    pub ok: bool,
    pub flushed_changes: i32,
}

/// Aggregate result returned by manual flush endpoints (`POST /v1/webhooks/flush`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WebhookFlushSummary {
    pub flushed_count: usize,
    pub results: Vec<WebhookFlushItemResult>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigger_mode_roundtrip() {
        assert_eq!(
            WebhookTriggerMode::try_from("IMMEDIATE").ok(),
            Some(WebhookTriggerMode::Immediate)
        );
        assert_eq!(
            WebhookTriggerMode::try_from("debounced").ok(),
            Some(WebhookTriggerMode::Debounced)
        );
        assert_eq!(
            WebhookTriggerMode::try_from("MANUAL").ok(),
            Some(WebhookTriggerMode::Manual)
        );
        assert!(WebhookTriggerMode::try_from("INVALID").is_err());
    }

    #[test]
    fn cooldown_bounds_enforced() {
        assert!(validate_cooldown_seconds(29).is_err());
        assert_eq!(validate_cooldown_seconds(30).ok(), Some(30));
        assert_eq!(validate_cooldown_seconds(300).ok(), Some(300));
        assert_eq!(validate_cooldown_seconds(3600).ok(), Some(3600));
        assert!(validate_cooldown_seconds(3601).is_err());
    }
}
