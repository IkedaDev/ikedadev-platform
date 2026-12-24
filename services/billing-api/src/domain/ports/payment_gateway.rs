use crate::domain::models::{
    BillingInterval, GatewayEnvironment, GatewayProvider, PaymentTransactionStatus, RefundStatus,
};
use async_trait::async_trait;
use http::HeaderMap;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

/// Decrypted/runtime credentials passed to a [`PaymentGatewayPort`] adapter.
#[derive(Debug, Clone)]
pub struct GatewayCredentials {
    pub environment: GatewayEnvironment,
    pub access_token: Option<String>,
    pub webhook_secret: Option<String>,
    pub api_base_url: Option<String>,
    pub raw: serde_json::Value,
}

impl GatewayCredentials {
    /// Decrypts a stored `credentials_encrypted` JSONB envelope (`{"_enc": "v1", ...}`)
    /// strictly via `AesGcmSecretCipher`. Fails closed on plaintext or corrupted rows.
    ///
    /// Never reads `api_base_url` from tenant credentials; `default_api_base_url` is always
    /// controlled by server environment variables to prevent SSRF.
    pub fn decrypt_from_config(
        environment: GatewayEnvironment,
        credentials_encrypted: &serde_json::Value,
        cipher: &AesGcmSecretCipher,
        default_api_base_url: Option<String>,
    ) -> Result<Self, AppError> {
        let decrypted = cipher.decrypt_json_envelope(credentials_encrypted)?;
        let access_token = decrypted
            .get("access_token")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        let webhook_secret = decrypted
            .get("webhook_secret")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);

        Ok(Self {
            environment,
            access_token,
            webhook_secret,
            api_base_url: default_api_base_url,
            raw: decrypted,
        })
    }
}

#[derive(Debug, Clone)]
pub struct CheckoutItemInput {
    pub title: String,
    pub quantity: i32,
    pub unit_amount_minor: i64,
}

#[derive(Debug, Clone)]
pub struct CreateCheckoutRequest {
    pub invoice_id: Uuid,
    pub invoice_number: String,
    pub currency: CurrencyCode,
    pub total_amount_minor: i64,
    pub items: Vec<CheckoutItemInput>,
    pub payer_email: Option<String>,
    pub notification_url: Option<String>,
    pub success_url: Option<String>,
    pub failure_url: Option<String>,
    pub pending_url: Option<String>,
    pub payment_method_type: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CheckoutSessionResult {
    pub external_preference_id: Option<String>,
    pub external_payment_id: Option<String>,
    pub checkout_url: Option<String>,
    pub status: PaymentTransactionStatus,
    pub payment_method_type: Option<String>,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct ProviderPaymentStatus {
    pub external_payment_id: String,
    pub external_reference: Option<String>,
    pub status: PaymentTransactionStatus,
    pub amount_minor: i64,
    pub currency: CurrencyCode,
    pub payment_method_type: Option<String>,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct RefundPaymentRequest {
    pub external_payment_id: String,
    pub amount_minor: Option<i64>,
    pub currency: CurrencyCode,
    pub reason: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderRefundResult {
    pub external_refund_id: Option<String>,
    pub status: RefundStatus,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct CreateProviderSubscriptionRequest {
    pub subscription_id: Uuid,
    pub plan_name: String,
    pub payer_email: Option<String>,
    pub billing_interval: BillingInterval,
    pub interval_count: i32,
    pub amount_minor: i64,
    pub currency: CurrencyCode,
    pub back_url: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderSubscriptionResult {
    pub external_subscription_id: String,
    pub checkout_url: Option<String>,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct ProviderSubscriptionStatus {
    pub external_subscription_id: String,
    pub external_reference: Option<String>,
    /// Normalized lowercase status (e.g. `pending`, `authorized`, `paused`, `cancelled`).
    pub status: String,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct ProviderAuthorizedPayment {
    pub external_payment_id: String,
    pub external_subscription_id: Option<String>,
    pub external_reference: Option<String>,
    pub status: PaymentTransactionStatus,
    pub amount_minor: i64,
    pub currency: CurrencyCode,
    pub payment_method_type: Option<String>,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub raw_payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct ParsedGatewayWebhook {
    pub provider_event_id: String,
    pub event_type: String,
    pub external_payment_id: Option<String>,
    pub external_subscription_id: Option<String>,
    pub external_reference_invoice_id: Option<Uuid>,
    pub signature_valid: bool,
    pub payload: serde_json::Value,
}

/// Provider-agnostic port for payment gateways (Mercado Pago, Manual, and future
/// Transbank, Khipu, PayPal, Stripe adapters).
#[async_trait]
pub trait PaymentGatewayPort: Send + Sync {
    fn provider(&self) -> GatewayProvider;

    /// Returns `true` if this adapter supports automated recurring auto-debit subscriptions.
    fn supports_recurring(&self) -> bool {
        false
    }

    async fn create_checkout(
        &self,
        config: &GatewayCredentials,
        req: CreateCheckoutRequest,
    ) -> Result<CheckoutSessionResult, AppError>;

    async fn get_payment(
        &self,
        config: &GatewayCredentials,
        external_payment_id: &str,
    ) -> Result<ProviderPaymentStatus, AppError>;

    async fn refund_payment(
        &self,
        config: &GatewayCredentials,
        req: RefundPaymentRequest,
    ) -> Result<ProviderRefundResult, AppError>;

    async fn create_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        req: CreateProviderSubscriptionRequest,
    ) -> Result<ProviderSubscriptionResult, AppError>;

    async fn cancel_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        external_subscription_id: &str,
    ) -> Result<(), AppError>;

    async fn get_recurring_subscription(
        &self,
        config: &GatewayCredentials,
        external_subscription_id: &str,
    ) -> Result<ProviderSubscriptionStatus, AppError>;

    async fn get_authorized_payment(
        &self,
        config: &GatewayCredentials,
        authorized_payment_id: &str,
    ) -> Result<ProviderAuthorizedPayment, AppError>;

    fn verify_and_parse_webhook(
        &self,
        secret: Option<&str>,
        headers: &HeaderMap,
        raw_body: &[u8],
    ) -> Result<ParsedGatewayWebhook, AppError>;

    /// Optional variant that also receives provider-specific `data.id` from the URL query string
    /// (used by Mercado Pago's `x-signature` HMAC manifest for payments and subscriptions).
    fn verify_and_parse_webhook_with_query(
        &self,
        secret: Option<&str>,
        headers: &HeaderMap,
        raw_body: &[u8],
        _query_data_id: Option<&str>,
    ) -> Result<ParsedGatewayWebhook, AppError> {
        self.verify_and_parse_webhook(secret, headers, raw_body)
    }
}

/// Runtime registry resolving [`PaymentGatewayPort`] adapters by [`GatewayProvider`].
#[derive(Clone, Default)]
pub struct PaymentGatewayRegistry {
    adapters: HashMap<GatewayProvider, Arc<dyn PaymentGatewayPort>>,
}

impl PaymentGatewayRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            adapters: HashMap::new(),
        }
    }

    pub fn register(&mut self, adapter: Arc<dyn PaymentGatewayPort>) {
        self.adapters.insert(adapter.provider(), adapter);
    }

    #[must_use]
    pub fn is_registered(&self, provider: GatewayProvider) -> bool {
        self.adapters.contains_key(&provider)
    }

    #[must_use]
    pub fn supports_recurring(&self, provider: GatewayProvider) -> bool {
        self.adapters
            .get(&provider)
            .is_some_and(|adapter| adapter.supports_recurring())
    }

    #[must_use]
    pub fn registered_providers(&self) -> Vec<GatewayProvider> {
        self.adapters.keys().copied().collect()
    }

    pub fn resolve(
        &self,
        provider: GatewayProvider,
    ) -> Result<Arc<dyn PaymentGatewayPort>, AppError> {
        self.adapters.get(&provider).cloned().ok_or_else(|| {
            AppError::validation(
                format!("Payment gateway provider '{}' is not yet enabled", provider.as_str()),
                [ValidationErrorDetail::new(
                    "provider",
                    format!(
                        "Provider '{}' does not have an active adapter registered in this deployment",
                        provider.as_str()
                    ),
                )
                .with_code("GATEWAY_NOT_IMPLEMENTED")],
            )
        })
    }
}
