use super::dto::{
    format_mp_rejection, value_to_nonempty_string, MpAuthorizedPaymentResponse, MpPaymentResponse,
    MpPreapprovalResponse, MpPreferenceResponse, MpRefundResponse,
};
use super::signature::{verify_mercadopago_signature, verify_mercadopago_signature_without_id};
use super::MercadoPagoGateway;
use crate::domain::models::{GatewayProvider, PaymentTransactionStatus, RefundStatus};
use crate::domain::ports::{
    CheckoutSessionResult, CreateCheckoutRequest, CreateProviderSubscriptionRequest,
    GatewayCredentials, ParsedGatewayWebhook, PaymentGatewayPort, ProviderAuthorizedPayment,
    ProviderPaymentStatus, ProviderRefundResult, ProviderSubscriptionResult,
    ProviderSubscriptionStatus, RefundPaymentRequest,
};
use async_trait::async_trait;
use http::HeaderMap;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use serde_json::json;
use std::str::FromStr;
use uuid::Uuid;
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
