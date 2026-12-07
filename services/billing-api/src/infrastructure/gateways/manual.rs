use crate::domain::models::{GatewayProvider, PaymentTransactionStatus, RefundStatus};
use crate::domain::ports::{
    CheckoutSessionResult, CreateCheckoutRequest, CreateProviderSubscriptionRequest,
    GatewayCredentials, ParsedGatewayWebhook, PaymentGatewayPort, ProviderAuthorizedPayment,
    ProviderPaymentStatus, ProviderRefundResult, ProviderSubscriptionResult,
    ProviderSubscriptionStatus, RefundPaymentRequest,
};
use async_trait::async_trait;
use http::HeaderMap;
use ikeda_core::error::AppError;
use serde_json::json;
use uuid::Uuid;

/// Unified adapter for offline / manual payments (cash, bank transfer, POS terminal)
/// recorded from the tenant or platform dashboard.
#[derive(Debug, Default, Clone)]
pub struct ManualGatewayAdapter;

impl ManualGatewayAdapter {
    #[must_use]
    pub const fn new() -> Self {
        Self
    }
}

#[async_trait]
impl PaymentGatewayPort for ManualGatewayAdapter {
    fn provider(&self) -> GatewayProvider {
        GatewayProvider::Manual
    }

    async fn create_checkout(
        &self,
        _config: &GatewayCredentials,
        req: CreateCheckoutRequest,
    ) -> Result<CheckoutSessionResult, AppError> {
        let external_payment_id = format!("manual_{}", Uuid::new_v4().simple());
        let payment_method = req
            .payment_method_type
            .unwrap_or_else(|| "bank_transfer".to_string());

        Ok(CheckoutSessionResult {
            external_preference_id: None,
            external_payment_id: Some(external_payment_id.clone()),
            checkout_url: None,
            status: PaymentTransactionStatus::Approved,
            payment_method_type: Some(payment_method.clone()),
            raw_payload: json!({
                "provider": "MANUAL",
                "external_payment_id": external_payment_id,
                "invoice_id": req.invoice_id,
                "payment_method_type": payment_method,
                "amount": req.total_amount_minor,
                "currency": req.currency.as_str(),
            }),
        })
    }

    async fn get_payment(
        &self,
        _config: &GatewayCredentials,
        _external_payment_id: &str,
    ) -> Result<ProviderPaymentStatus, AppError> {
        Err(AppError::BadRequest(
            "Manual payments are settled locally and do not support remote polling".to_string(),
        ))
    }

    async fn refund_payment(
        &self,
        _config: &GatewayCredentials,
        req: RefundPaymentRequest,
    ) -> Result<ProviderRefundResult, AppError> {
        let external_refund_id = format!("manual_ref_{}", Uuid::new_v4().simple());
        Ok(ProviderRefundResult {
            external_refund_id: Some(external_refund_id.clone()),
            status: RefundStatus::Approved,
            raw_payload: json!({
                "provider": "MANUAL",
                "external_refund_id": external_refund_id,
                "external_payment_id": req.external_payment_id,
                "amount": req.amount_minor,
                "currency": req.currency.as_str(),
                "reason": req.reason,
            }),
        })
    }

    async fn create_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        req: CreateProviderSubscriptionRequest,
    ) -> Result<ProviderSubscriptionResult, AppError> {
        let external_id = format!("manual_sub_{}", Uuid::new_v4().simple());
        Ok(ProviderSubscriptionResult {
            external_subscription_id: external_id.clone(),
            checkout_url: None,
            raw_payload: json!({
                "provider": "MANUAL",
                "external_subscription_id": external_id,
                "subscription_id": req.subscription_id,
                "amount": req.amount_minor,
                "currency": req.currency.as_str(),
            }),
        })
    }

    async fn cancel_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        _external_subscription_id: &str,
    ) -> Result<(), AppError> {
        Ok(())
    }

    async fn get_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        _external_subscription_id: &str,
    ) -> Result<ProviderSubscriptionStatus, AppError> {
        Err(AppError::BadRequest(
            "MANUAL gateway does not support remote recurring subscription lookup".to_string(),
        ))
    }

    async fn get_authorized_payment(
        &self,
        _config: &GatewayCredentials,
        _authorized_payment_id: &str,
    ) -> Result<ProviderAuthorizedPayment, AppError> {
        Err(AppError::BadRequest(
            "MANUAL gateway does not support remote authorized payment lookup".to_string(),
        ))
    }

    fn verify_and_parse_webhook(
        &self,
        _secret: Option<&str>,
        _headers: &HeaderMap,
        _raw_body: &[u8],
    ) -> Result<ParsedGatewayWebhook, AppError> {
        Err(AppError::BadRequest(
            "MANUAL gateway does not accept external webhooks".to_string(),
        ))
    }
}
