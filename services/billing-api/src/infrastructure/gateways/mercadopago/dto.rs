use ikeda_core::error::AppError;
use serde::Deserialize;
/// Safely extracts a concise, user-facing rejection reason from a Mercado Pago 4xx/5xx JSON body
/// without ever exposing tokens or sensitive credentials.
pub(super) fn extract_mp_error_detail(raw_value: &serde_json::Value) -> Option<String> {
    let message = raw_value
        .get("message")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let cause_desc = raw_value
        .get("cause")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|item| {
            item.get("description")
                .or_else(|| item.get("message"))
                .and_then(|v| v.as_str())
        })
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let combined = match (message, cause_desc) {
        (Some(m), Some(c)) if !m.eq_ignore_ascii_case(c) => format!("{m} ({c})"),
        (Some(m), _) => m.to_string(),
        (None, Some(c)) => c.to_string(),
        (None, None) => return None,
    };

    const MAX_DETAIL_CHARS: usize = 240;
    if combined.chars().count() > MAX_DETAIL_CHARS {
        let truncated: String = combined.chars().take(MAX_DETAIL_CHARS).collect();
        Some(format!("{truncated}…"))
    } else {
        Some(combined)
    }
}

pub(super) fn format_mp_rejection(
    action: &str,
    status: reqwest::StatusCode,
    raw_value: &serde_json::Value,
) -> AppError {
    let detail = extract_mp_error_detail(raw_value);
    tracing::warn!(
        gateway = "MERCADOPAGO",
        action = action,
        http_status = status.as_u16(),
        detail = detail.as_deref().unwrap_or("no_detail"),
        "Mercado Pago API rejected request"
    );
    match detail {
        Some(d) => AppError::BadRequest(format!(
            "Mercado Pago {action} rejected (HTTP {}): {d}",
            status.as_u16()
        )),
        None => AppError::BadRequest(format!(
            "Mercado Pago {action} rejected (HTTP {})",
            status.as_u16()
        )),
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct MpPreferenceResponse {
    pub(super) id: String,
    pub(super) init_point: Option<String>,
    pub(super) sandbox_init_point: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MpPaymentResponse {
    pub(super) id: serde_json::Value,
    pub(super) status: String,
    #[serde(default)]
    pub(super) status_detail: Option<String>,
    pub(super) transaction_amount: f64,
    pub(super) currency_id: String,
    #[serde(default)]
    pub(super) external_reference: Option<String>,
    #[serde(default)]
    pub(super) payment_type_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MpRefundResponse {
    pub(super) id: serde_json::Value,
    #[serde(default)]
    pub(super) status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MpPreapprovalResponse {
    pub(super) id: String,
    #[serde(default)]
    pub(super) status: Option<String>,
    #[serde(default)]
    pub(super) external_reference: Option<String>,
    #[serde(default)]
    pub(super) init_point: Option<String>,
    #[serde(default)]
    pub(super) sandbox_init_point: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MpAuthorizedPaymentInner {
    #[serde(default)]
    pub(super) id: Option<serde_json::Value>,
    #[serde(default)]
    pub(super) status: Option<String>,
    #[serde(default)]
    pub(super) status_detail: Option<String>,
    #[serde(default)]
    pub(super) payment_type_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MpAuthorizedPaymentResponse {
    pub(super) id: serde_json::Value,
    #[serde(default)]
    pub(super) preapproval_id: Option<String>,
    #[serde(default)]
    pub(super) external_reference: Option<String>,
    #[serde(default)]
    pub(super) status: Option<String>,
    pub(super) transaction_amount: f64,
    pub(super) currency_id: String,
    #[serde(default)]
    pub(super) payment: Option<MpAuthorizedPaymentInner>,
}

pub(super) fn value_to_nonempty_string(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}
