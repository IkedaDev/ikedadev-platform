use crate::domain::models::{
    GatewayEnvironment, GatewayProvider, Invoice, PaymentSource, PaymentTransaction,
    PlatformSubscription,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct CreateCheckoutCommand {
    /// Optional provider override (defaults to the tenant's default gateway).
    #[serde(default)]
    pub provider: Option<GatewayProvider>,
    #[serde(default)]
    pub environment: Option<GatewayEnvironment>,
    /// Optional partial payment amount in integer minor units (defaults to remaining `amount_due`).
    #[serde(default)]
    pub amount: Option<i64>,
    /// Optional agnostic payment origin (`GATEWAY` for external gateways; `MANUAL`/`VOUCHER`/`GIFTCARD`/`CREDIT` for manual).
    #[serde(default)]
    pub payment_source: Option<PaymentSource>,
    /// Optional payment reference (e.g. bank transfer voucher, POS auth code, receipt note; max 120 chars).
    #[serde(default)]
    pub reference: Option<String>,
    #[serde(default)]
    pub payer_email: Option<String>,
    #[serde(default)]
    pub notification_url: Option<String>,
    #[serde(default)]
    pub success_url: Option<String>,
    #[serde(default)]
    pub failure_url: Option<String>,
    #[serde(default)]
    pub pending_url: Option<String>,
    /// Used by `MANUAL` gateway (e.g. `TRANSFER`, `CASH`, `CARD_POS`, `OTHER`).
    #[serde(default)]
    pub payment_method_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RefundPaymentCommand {
    /// Optional partial refund amount in minor units. Omit for a full refund of the remaining amount.
    #[serde(default)]
    pub amount: Option<i64>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WebhookAckResponse {
    pub status: String,
    pub deduplicated: bool,
    pub provider_event_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformCheckoutGatewayOption {
    pub provider: GatewayProvider,
    pub display_name: String,
    pub environment: Option<GatewayEnvironment>,
    pub supported_currencies: Vec<String>,
    pub is_default: bool,
    pub requires_checkout_url: bool,
    pub supports_auto_recurring: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct CreatePlatformSubscriptionCheckoutCommand {
    /// Target tenant UUID owning the `platform_subscription` (defaults to caller's `tenant_id`).
    #[serde(default)]
    pub target_tenant_id: Option<Uuid>,
    /// Dynamic gateway provider override (e.g. `MERCADOPAGO`, `MANUAL`, or future registered providers).
    #[serde(default)]
    pub provider: Option<GatewayProvider>,
    #[serde(default)]
    pub environment: Option<GatewayEnvironment>,
    #[serde(default)]
    pub payer_email: Option<String>,
    #[serde(default)]
    pub notification_url: Option<String>,
    #[serde(default)]
    pub success_url: Option<String>,
    #[serde(default)]
    pub failure_url: Option<String>,
    #[serde(default)]
    pub pending_url: Option<String>,
    /// Used by `MANUAL` gateway (e.g. `bank_transfer`, `cash`, `agreement`).
    #[serde(default)]
    pub payment_method_type: Option<String>,
    /// Optional immutable discount snapshot in minor units (defaults to 0; ready for future offers-api).
    #[serde(default)]
    pub discount_amount_snapshot: i64,
    /// Optional offer UUID applied to this billing period (nullable; ready for future offers-api).
    #[serde(default)]
    pub applied_offer_id: Option<Uuid>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SelfServicePlatformCheckoutCommand {
    /// Optional external gateway provider override (never allows `MANUAL`).
    #[serde(default)]
    pub provider: Option<GatewayProvider>,
    #[serde(default)]
    pub environment: Option<GatewayEnvironment>,
    #[serde(default)]
    pub payer_email: Option<String>,
    #[serde(default)]
    pub success_url: Option<String>,
    #[serde(default)]
    pub failure_url: Option<String>,
    #[serde(default)]
    pub pending_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformSubscriptionCheckoutResult {
    pub subscription: PlatformSubscription,
    pub invoice: Invoice,
    pub transaction: PaymentTransaction,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SetupPlatformRecurringCommand {
    #[serde(default)]
    pub target_tenant_id: Option<Uuid>,
    #[serde(default)]
    pub provider: Option<GatewayProvider>,
    #[serde(default)]
    pub environment: Option<GatewayEnvironment>,
    #[serde(default)]
    pub payer_email: Option<String>,
    #[serde(default)]
    pub back_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SelfServicePlatformRecurringCommand {
    #[serde(default)]
    pub provider: Option<GatewayProvider>,
    #[serde(default)]
    pub environment: Option<GatewayEnvironment>,
    #[serde(default)]
    pub payer_email: Option<String>,
    #[serde(default)]
    pub back_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PlatformRecurringSetupResult {
    pub subscription: PlatformSubscription,
    pub gateway_provider: GatewayProvider,
    pub external_subscription_id: String,
    pub checkout_url: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct OutboundWebhookConfig {
    pub url: Option<String>,
    pub secret: Option<String>,
    pub allow_insecure_http: bool,
    pub qstash_token: Option<String>,
    pub qstash_base_url: Option<String>,
}
