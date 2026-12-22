use crate::domain::models::{GatewayProvider, PaymentTransactionStatus, RefundStatus};
use crate::domain::ports::{
    CheckoutSessionResult, CreateCheckoutRequest, CreateProviderSubscriptionRequest,
    GatewayCredentials, ParsedGatewayWebhook, PaymentGatewayPort, ProviderAuthorizedPayment,
    ProviderPaymentStatus, ProviderRefundResult, ProviderSubscriptionResult,
    ProviderSubscriptionStatus, RefundPaymentRequest,
};
use async_trait::async_trait;
use hmac::{Hmac, Mac};
use http::HeaderMap;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use std::str::FromStr;
use std::time::Duration;
use uuid::Uuid;

pub const DEFAULT_MERCADOPAGO_API_BASE_URL: &str = "https://api.mercadopago.com";
const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 15;

type HmacSha256 = Hmac<Sha256>;

/// Official Mercado Pago REST API v1 / Checkout Pro / Preapproval adapter.
#[derive(Clone)]
pub struct MercadoPagoGateway {
    client: reqwest::Client,
    default_base_url: String,
}

impl MercadoPagoGateway {
    pub fn new(default_base_url: Option<String>) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .build()
            .map_err(|e| {
                AppError::InternalServerError(format!("Failed to build HTTP client: {e}"))
            })?;

        let base = default_base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MERCADOPAGO_API_BASE_URL.to_string());

        Ok(Self {
            client,
            default_base_url: base.trim_end_matches('/').to_string(),
        })
    }

    fn resolve_base_url(&self, config: &GatewayCredentials) -> String {
        config
            .api_base_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim_end_matches('/').to_string())
            .unwrap_or_else(|| self.default_base_url.clone())
    }

    fn require_access_token<'a>(
        &self,
        config: &'a GatewayCredentials,
    ) -> Result<&'a str, AppError> {
        config
            .access_token
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                AppError::BadRequest(
                    "Mercado Pago access_token is missing in gateway configuration".to_string(),
                )
            })
    }
}

/// Safely extracts a concise, user-facing rejection reason from a Mercado Pago 4xx/5xx JSON body
/// without ever exposing tokens or sensitive credentials.
fn extract_mp_error_detail(raw_value: &serde_json::Value) -> Option<String> {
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

fn format_mp_rejection(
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
struct MpPreferenceResponse {
    id: String,
    init_point: Option<String>,
    sandbox_init_point: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MpPaymentResponse {
    id: serde_json::Value,
    status: String,
    #[serde(default)]
    status_detail: Option<String>,
    transaction_amount: f64,
    currency_id: String,
    #[serde(default)]
    external_reference: Option<String>,
    #[serde(default)]
    payment_type_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MpRefundResponse {
    id: serde_json::Value,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MpPreapprovalResponse {
    id: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    external_reference: Option<String>,
    #[serde(default)]
    init_point: Option<String>,
    #[serde(default)]
    sandbox_init_point: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MpAuthorizedPaymentInner {
    #[serde(default)]
    id: Option<serde_json::Value>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    status_detail: Option<String>,
    #[serde(default)]
    payment_type_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MpAuthorizedPaymentResponse {
    id: serde_json::Value,
    #[serde(default)]
    preapproval_id: Option<String>,
    #[serde(default)]
    external_reference: Option<String>,
    #[serde(default)]
    status: Option<String>,
    transaction_amount: f64,
    currency_id: String,
    #[serde(default)]
    payment: Option<MpAuthorizedPaymentInner>,
}

#[async_trait]
impl PaymentGatewayPort for MercadoPagoGateway {
    fn provider(&self) -> GatewayProvider {
        GatewayProvider::MercadoPago
    }

    fn supports_recurring(&self) -> bool {
        true
    }

    async fn create_checkout(
        &self,
        config: &GatewayCredentials,
        req: CreateCheckoutRequest,
    ) -> Result<CheckoutSessionResult, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/checkout/preferences");

        let mp_items: Vec<serde_json::Value> = req
            .items
            .iter()
            .map(|item| {
                json!({
                    "title": item.title,
                    "quantity": item.quantity,
                    "currency_id": req.currency.as_str(),
                    "unit_price": req.currency.to_gateway_major_amount(item.unit_amount_minor),
                })
            })
            .collect();

        let mut payload = json!({
            "items": mp_items,
            "external_reference": req.invoice_id.to_string(),
            "metadata": {
                "invoice_id": req.invoice_id.to_string(),
                "invoice_number": req.invoice_number,
            }
        });

        if let Some(email) = req.payer_email.as_deref().filter(|s| !s.trim().is_empty()) {
            payload["payer"] = json!({ "email": email });
        }
        if let Some(notification_url) = req
            .notification_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            payload["notification_url"] = json!(notification_url);
        }

        let mut back_urls = serde_json::Map::new();
        if let Some(s) = req.success_url.as_deref().filter(|s| !s.trim().is_empty()) {
            back_urls.insert("success".to_string(), json!(s));
        }
        if let Some(f) = req.failure_url.as_deref().filter(|s| !s.trim().is_empty()) {
            back_urls.insert("failure".to_string(), json!(f));
        }
        if let Some(p) = req.pending_url.as_deref().filter(|s| !s.trim().is_empty()) {
            back_urls.insert("pending".to_string(), json!(p));
        }
        if !back_urls.is_empty() {
            payload["back_urls"] = serde_json::Value::Object(back_urls);
            payload["auto_return"] = json!("approved");
        }

        let mut request = self.client.post(&url).bearer_auth(token).json(&payload);
        if let Some(idem) = req.idempotency_key.as_deref() {
            request = request.header("X-Idempotency-Key", idem);
        }

        let resp = request.send().await.map_err(|e| {
            AppError::InternalServerError(format!("Mercado Pago checkout request failed: {e}"))
        })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!("Invalid Mercado Pago response JSON: {e}"))
        })?;

        if !status.is_success() {
            return Err(format_mp_rejection(
                "checkout preference",
                status,
                &raw_value,
            ));
        }

        let parsed: MpPreferenceResponse =
            serde_json::from_value(raw_value.clone()).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to parse Mercado Pago preference: {e}"
                ))
            })?;

        // Mercado Pago Checkout Pro recommends `init_point` for both production and test
        // credentials (`sandbox_init_point` is deprecated and can trigger checkout errors).
        let checkout_url = parsed.init_point.or(parsed.sandbox_init_point);

        Ok(CheckoutSessionResult {
            external_preference_id: Some(parsed.id),
            external_payment_id: None,
            checkout_url,
            status: PaymentTransactionStatus::Pending,
            payment_method_type: None,
            raw_payload: raw_value,
        })
    }

    async fn get_payment(
        &self,
        config: &GatewayCredentials,
        external_payment_id: &str,
    ) -> Result<ProviderPaymentStatus, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/v1/payments/{external_payment_id}");

        let resp = self
            .client
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| {
                AppError::InternalServerError(format!("Mercado Pago get_payment failed: {e}"))
            })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!("Invalid Mercado Pago payment JSON: {e}"))
        })?;

        if !status.is_success() {
            return Err(AppError::BadRequest(format!(
                "Mercado Pago payment lookup failed (HTTP {})",
                status.as_u16()
            )));
        }

        let parsed: MpPaymentResponse = serde_json::from_value(raw_value.clone()).map_err(|e| {
            AppError::InternalServerError(format!("Failed to decode Mercado Pago payment: {e}"))
        })?;

        let currency = CurrencyCode::parse(&parsed.currency_id)?;
        let amount_minor = currency.from_gateway_major_amount(parsed.transaction_amount)?;
        let tx_status = PaymentTransactionStatus::from_str(&parsed.status)?;
        let ext_id = match parsed.id {
            serde_json::Value::String(s) => s,
            other => other.to_string(),
        };

        let (failure_code, failure_message) = if tx_status == PaymentTransactionStatus::Rejected {
            (parsed.status_detail.clone(), parsed.status_detail)
        } else {
            (None, None)
        };

        Ok(ProviderPaymentStatus {
            external_payment_id: ext_id,
            external_reference: parsed.external_reference,
            status: tx_status,
            amount_minor,
            currency,
            payment_method_type: parsed.payment_type_id,
            failure_code,
            failure_message,
            raw_payload: raw_value,
        })
    }

    async fn refund_payment(
        &self,
        config: &GatewayCredentials,
        req: RefundPaymentRequest,
    ) -> Result<ProviderRefundResult, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/v1/payments/{}/refunds", req.external_payment_id);

        let body = match req.amount_minor {
            Some(minor) => json!({
                "amount": req.currency.to_gateway_major_amount(minor),
            }),
            None => json!({}),
        };

        let mut request = self.client.post(&url).bearer_auth(token).json(&body);
        if let Some(idem) = req.idempotency_key.as_deref() {
            request = request.header("X-Idempotency-Key", idem);
        }

        let resp = request.send().await.map_err(|e| {
            AppError::InternalServerError(format!("Mercado Pago refund request failed: {e}"))
        })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!("Invalid Mercado Pago refund JSON: {e}"))
        })?;

        if !status.is_success() {
            return Err(format_mp_rejection("refund", status, &raw_value));
        }

        let parsed: MpRefundResponse = serde_json::from_value(raw_value.clone()).map_err(|e| {
            AppError::InternalServerError(format!("Failed to decode Mercado Pago refund: {e}"))
        })?;

        let refund_id = match parsed.id {
            serde_json::Value::String(s) => s,
            other => other.to_string(),
        };
        let refund_status = match parsed
            .status
            .as_deref()
            .unwrap_or("approved")
            .to_ascii_lowercase()
            .as_str()
        {
            "approved" => RefundStatus::Approved,
            "rejected" => RefundStatus::Rejected,
            _ => RefundStatus::Pending,
        };

        Ok(ProviderRefundResult {
            external_refund_id: Some(refund_id),
            status: refund_status,
            raw_payload: raw_value,
        })
    }

    async fn create_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        req: CreateProviderSubscriptionRequest,
    ) -> Result<ProviderSubscriptionResult, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/preapproval");

        let back_url = req
            .back_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::validation(
                    "Mercado Pago recurring subscriptions require a valid back_url",
                    [ValidationErrorDetail::new(
                        "back_url",
                        "back_url is required by Mercado Pago preapproval",
                    )
                    .with_code("BACK_URL_REQUIRED")],
                )
            })?;

        let (frequency, frequency_type) = req
            .billing_interval
            .to_mercadopago_frequency(req.interval_count);

        let mut payload = json!({
            "reason": req.plan_name,
            "external_reference": req.subscription_id.to_string(),
            "back_url": back_url,
            "auto_recurring": {
                "frequency": frequency,
                "frequency_type": frequency_type,
                "transaction_amount": req.currency.to_gateway_major_amount(req.amount_minor),
                "currency_id": req.currency.as_str(),
            },
            "status": "pending",
        });

        if let Some(email) = req.payer_email.as_deref().filter(|s| !s.trim().is_empty()) {
            payload["payer_email"] = json!(email);
        }

        let mut request = self.client.post(&url).bearer_auth(token).json(&payload);
        if let Some(idem) = req.idempotency_key.as_deref() {
            request = request.header("X-Idempotency-Key", idem);
        }

        let resp = request.send().await.map_err(|e| {
            AppError::InternalServerError(format!("Mercado Pago preapproval request failed: {e}"))
        })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!("Invalid Mercado Pago preapproval JSON: {e}"))
        })?;

        if !status.is_success() {
            return Err(format_mp_rejection("preapproval", status, &raw_value));
        }

        let parsed: MpPreapprovalResponse =
            serde_json::from_value(raw_value.clone()).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to decode Mercado Pago preapproval: {e}"
                ))
            })?;

        // Mercado Pago Checkout Pro recommends `init_point` for both production and test
        // credentials (`sandbox_init_point` is deprecated and can trigger checkout errors).
        let checkout_url = parsed.init_point.or(parsed.sandbox_init_point);

        Ok(ProviderSubscriptionResult {
            external_subscription_id: parsed.id,
            checkout_url,
            raw_payload: raw_value,
        })
    }

    async fn cancel_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        external_subscription_id: &str,
    ) -> Result<(), AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/preapproval/{external_subscription_id}");

        let resp = self
            .client
            .put(&url)
            .bearer_auth(token)
            .json(&json!({ "status": "cancelled" }))
            .send()
            .await
            .map_err(|e| {
                AppError::InternalServerError(format!(
                    "Mercado Pago cancel preapproval failed: {e}"
                ))
            })?;

        if !resp.status().is_success() {
            return Err(AppError::BadRequest(format!(
                "Mercado Pago rejected preapproval cancellation (HTTP {})",
                resp.status().as_u16()
            )));
        }

        Ok(())
    }

    async fn get_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        external_subscription_id: &str,
    ) -> Result<ProviderSubscriptionStatus, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/preapproval/{external_subscription_id}");

        let resp = self
            .client
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| {
                AppError::InternalServerError(format!(
                    "Mercado Pago get_recurring_subscription failed: {e}"
                ))
            })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!("Invalid Mercado Pago preapproval JSON: {e}"))
        })?;

        if !status.is_success() {
            return Err(AppError::BadRequest(format!(
                "Mercado Pago preapproval lookup failed (HTTP {})",
                status.as_u16()
            )));
        }

        let parsed: MpPreapprovalResponse =
            serde_json::from_value(raw_value.clone()).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to decode Mercado Pago preapproval: {e}"
                ))
            })?;

        Ok(ProviderSubscriptionStatus {
            external_subscription_id: parsed.id,
            external_reference: parsed.external_reference,
            status: parsed
                .status
                .unwrap_or_else(|| "pending".to_string())
                .trim()
                .to_ascii_lowercase(),
            raw_payload: raw_value,
        })
    }

    async fn get_authorized_payment(
        &self,
        config: &GatewayCredentials,
        authorized_payment_id: &str,
    ) -> Result<ProviderAuthorizedPayment, AppError> {
        let token = self.require_access_token(config)?;
        let base_url = self.resolve_base_url(config);
        let url = format!("{base_url}/authorized_payments/{authorized_payment_id}");

        let resp = self
            .client
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| {
                AppError::InternalServerError(format!(
                    "Mercado Pago get_authorized_payment failed: {e}"
                ))
            })?;

        let status = resp.status();
        let raw_value: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::InternalServerError(format!(
                "Invalid Mercado Pago authorized_payment JSON: {e}"
            ))
        })?;

        if !status.is_success() {
            return Err(AppError::BadRequest(format!(
                "Mercado Pago authorized_payment lookup failed (HTTP {})",
                status.as_u16()
            )));
        }

        let parsed: MpAuthorizedPaymentResponse = serde_json::from_value(raw_value.clone())
            .map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to decode Mercado Pago authorized_payment: {e}"
                ))
            })?;

        let currency = CurrencyCode::parse(&parsed.currency_id)?;
        let amount_minor = currency.from_gateway_major_amount(parsed.transaction_amount)?;
        let inner = parsed.payment.as_ref();

        let raw_status = inner
            .and_then(|p| p.status.as_deref())
            .or(parsed.status.as_deref())
            .unwrap_or("pending");
        let tx_status = match raw_status.trim().to_ascii_lowercase().as_str() {
            "processed" | "approved" => PaymentTransactionStatus::Approved,
            "recycling" | "waiting_for_gateway" | "scheduled" | "pending" | "in_process" => {
                PaymentTransactionStatus::Pending
            }
            "rejected" => PaymentTransactionStatus::Rejected,
            "cancelled" | "canceled" => PaymentTransactionStatus::Canceled,
            other => PaymentTransactionStatus::from_str(other)?,
        };

        let ext_payment_id = inner
            .and_then(|p| p.id.as_ref())
            .map(|v| match v {
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .unwrap_or_else(|| match parsed.id {
                serde_json::Value::String(s) => s,
                other => other.to_string(),
            });

        let detail = inner.and_then(|p| p.status_detail.clone());
        let (failure_code, failure_message) = if tx_status == PaymentTransactionStatus::Rejected {
            (detail.clone(), detail)
        } else {
            (None, None)
        };

        Ok(ProviderAuthorizedPayment {
            external_payment_id: ext_payment_id,
            external_subscription_id: parsed.preapproval_id,
            external_reference: parsed.external_reference,
            status: tx_status,
            amount_minor,
            currency,
            payment_method_type: inner.and_then(|p| p.payment_type_id.clone()),
            failure_code,
            failure_message,
            raw_payload: raw_value,
        })
    }

    fn verify_and_parse_webhook(
        &self,
        secret: Option<&str>,
        headers: &HeaderMap,
        raw_body: &[u8],
    ) -> Result<ParsedGatewayWebhook, AppError> {
        self.verify_and_parse_webhook_with_query(secret, headers, raw_body, None)
    }

    fn verify_and_parse_webhook_with_query(
        &self,
        secret: Option<&str>,
        headers: &HeaderMap,
        raw_body: &[u8],
        query_data_id: Option<&str>,
    ) -> Result<ParsedGatewayWebhook, AppError> {
        let payload: serde_json::Value = serde_json::from_slice(raw_body)
            .map_err(|e| AppError::BadRequest(format!("Invalid webhook JSON payload: {e}")))?;

        let event_type = payload
            .get("type")
            .or_else(|| payload.get("topic"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string();

        let query_id = query_data_id.map(str::trim).filter(|s| !s.is_empty());
        let body_data_id = payload
            .get("data")
            .and_then(|d| d.get("id"))
            .and_then(value_to_nonempty_string)
            .or_else(|| payload.get("resource").and_then(value_to_nonempty_string));
        let data_id = body_data_id
            .clone()
            .or_else(|| query_id.map(ToString::to_string));

        let provider_event_id = payload
            .get("id")
            .and_then(value_to_nonempty_string)
            .or_else(|| data_id.as_deref().map(|id| format!("{event_type}:{id}")))
            .ok_or_else(|| {
                AppError::BadRequest("Webhook payload missing event identifier".to_string())
            })?;

        let signature_valid = match secret.filter(|s| !s.trim().is_empty()) {
            Some(sec) => {
                let sec = sec.trim();
                let x_sig = headers
                    .get("x-signature")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| {
                        AppError::Unauthorized("Missing x-signature header".to_string())
                    })?;
                let x_req_id = headers
                    .get("x-request-id")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| {
                        AppError::Unauthorized("Missing x-request-id header".to_string())
                    })?;

                // Official Mercado Pago webhook manifest uses `data.id` from the URL query string
                // (lowercased when alphanumeric, e.g. subscription_preapproval IDs), and omits
                // the `id:...;` segment if `data.id` is not present in the URL.
                let mut valid = false;
                if let Some(qid) = query_id {
                    valid = verify_mercadopago_signature(sec, x_sig, x_req_id, qid)?;
                }
                if !valid {
                    if let Some(bid) = body_data_id.as_deref() {
                        if query_id != Some(bid) {
                            valid = verify_mercadopago_signature(sec, x_sig, x_req_id, bid)?;
                        }
                    }
                }
                if !valid && query_id.is_none() {
                    valid = verify_mercadopago_signature_without_id(sec, x_sig, x_req_id)?;
                }
                if !valid {
                    return Err(AppError::Unauthorized(
                        "Invalid Mercado Pago webhook x-signature".to_string(),
                    ));
                }
                true
            }
            None => false,
        };

        let (external_payment_id, external_subscription_id) = match event_type.as_str() {
            "payment"
            | "payment.created"
            | "payment.updated"
            | "subscription_authorized_payment" => (data_id.clone(), None),
            "subscription_preapproval" | "preapproval" => (None, data_id.clone()),
            _ => (data_id.clone(), None),
        };

        let external_reference_invoice_id = payload
            .get("external_reference")
            .or_else(|| {
                payload
                    .get("data")
                    .and_then(|d| d.get("external_reference"))
            })
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok());

        Ok(ParsedGatewayWebhook {
            provider_event_id,
            event_type,
            external_payment_id,
            external_subscription_id,
            external_reference_invoice_id,
            signature_valid,
            payload,
        })
    }
}

fn value_to_nonempty_string(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use http::HeaderValue;

    #[test]
    fn mercadopago_hmac_signature_valid_and_tampered() {
        let secret = "mp_webhook_secret_test_123";
        let data_id = "987654321";
        let req_id = "req-abc-123";
        let ts = "1733500000";

        let valid_v1 = compute_mercadopago_signature(secret, data_id, req_id, ts).unwrap();
        let header = format!("ts={ts},v1={valid_v1}");

        assert!(verify_mercadopago_signature(secret, &header, req_id, data_id).unwrap());

        // Tampered data_id must fail
        assert!(!verify_mercadopago_signature(secret, &header, req_id, "987654322").unwrap());
        // Tampered secret must fail
        assert!(!verify_mercadopago_signature("wrong-secret", &header, req_id, data_id).unwrap());
        // Malformed header must fail
        assert!(!verify_mercadopago_signature(secret, "ts=123", req_id, data_id).unwrap());

        // Full verify_and_parse_webhook check
        let gw = MercadoPagoGateway::new(None).unwrap();
        let body = serde_json::to_vec(&json!({
            "id": "evt-001",
            "type": "payment",
            "data": { "id": data_id }
        }))
        .unwrap();

        let mut headers = HeaderMap::new();
        headers.insert("x-signature", HeaderValue::from_str(&header).unwrap());
        headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

        let parsed = gw
            .verify_and_parse_webhook(Some(secret), &headers, &body)
            .unwrap();
        assert!(parsed.signature_valid);
        assert_eq!(parsed.provider_event_id, "evt-001");
        assert_eq!(parsed.external_payment_id.as_deref(), Some(data_id));

        // Tampered signature must return Unauthorized
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(
            "x-signature",
            HeaderValue::from_static("ts=1733500000,v1=deadbeef"),
        );
        bad_headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());
        assert!(gw
            .verify_and_parse_webhook(Some(secret), &bad_headers, &body)
            .is_err());
    }

    #[test]
    fn mercadopago_preapproval_query_data_id_and_omitted_id_signatures() {
        let secret = "mp_sandbox_secret_xyz";
        let gw = MercadoPagoGateway::new(None).unwrap();
        let req_id = "req-sub-001";
        let ts = "1733600000";

        // 1. Alphanumeric preapproval ID passed via `?data.id=...` query param
        let preapproval_id = "2c93808490A1B2C30190D4E5F6";
        let v1_query = compute_mercadopago_signature(secret, preapproval_id, req_id, ts).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-signature",
            HeaderValue::from_str(&format!("ts={ts},v1={v1_query}")).unwrap(),
        );
        headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

        let body = serde_json::to_vec(&json!({
            "id": "evt-preapproval-1",
            "type": "subscription_preapproval",
            "data": { "id": preapproval_id }
        }))
        .unwrap();

        let parsed = gw
            .verify_and_parse_webhook_with_query(
                Some(secret),
                &headers,
                &body,
                Some(preapproval_id),
            )
            .unwrap();
        assert!(parsed.signature_valid);
        assert_eq!(
            parsed.external_subscription_id.as_deref(),
            Some(preapproval_id)
        );

        // 2. Omitted `data.id` in query string (manifest `request-id:<id>;ts:<ts>;`)
        let manifest_no_id = format!("request-id:{req_id};ts:{ts};");
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(manifest_no_id.as_bytes());
        let v1_no_id = hex::encode(mac.finalize().into_bytes());
        let mut no_id_headers = HeaderMap::new();
        no_id_headers.insert(
            "x-signature",
            HeaderValue::from_str(&format!("ts={ts},v1={v1_no_id}")).unwrap(),
        );
        no_id_headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

        let parsed_no_id = gw
            .verify_and_parse_webhook_with_query(Some(secret), &no_id_headers, &body, None)
            .unwrap();
        assert!(parsed_no_id.signature_valid);
    }

    #[test]
    fn extract_mp_error_detail_formats_message_and_cause() {
        let with_cause = json!({
            "message": "Invalid transaction_amount",
            "cause": [{ "code": 2001, "description": "transaction_amount must be >= 500 CLP" }]
        });
        assert_eq!(
            extract_mp_error_detail(&with_cause).as_deref(),
            Some("Invalid transaction_amount (transaction_amount must be >= 500 CLP)")
        );

        let msg_only = json!({ "message": "back_url is required" });
        assert_eq!(
            extract_mp_error_detail(&msg_only).as_deref(),
            Some("back_url is required")
        );

        let empty = json!({});
        assert!(extract_mp_error_detail(&empty).is_none());
    }

    #[tokio::test]
    async fn mercadopago_preapproval_requires_back_url_fail_fast() {
        let gw = MercadoPagoGateway::new(None).unwrap();
        let creds = GatewayCredentials {
            environment: crate::domain::models::GatewayEnvironment::Sandbox,
            access_token: Some("TEST-token".to_string()),
            webhook_secret: None,
            api_base_url: Some("https://api.mercadopago.test".to_string()),
            raw: json!({}),
        };
        let err = gw
            .create_recurring_subscription(
                &creds,
                CreateProviderSubscriptionRequest {
                    subscription_id: Uuid::new_v4(),
                    plan_name: "Plan Pro".to_string(),
                    payer_email: Some("buyer@example.com".to_string()),
                    billing_interval: crate::domain::models::BillingInterval::Month,
                    interval_count: 1,
                    amount_minor: 15_000,
                    currency: CurrencyCode::parse("CLP").unwrap(),
                    back_url: None,
                    idempotency_key: None,
                },
            )
            .await;
        assert!(matches!(err, Err(AppError::UnprocessableEntity { .. })));
    }
}
