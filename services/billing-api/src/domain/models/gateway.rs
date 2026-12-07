use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

/// Supported payment gateway providers (multi-gateway architecture).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GatewayProvider {
    #[serde(rename = "MERCADOPAGO")]
    MercadoPago,
    #[serde(rename = "TRANSBANK")]
    Transbank,
    #[serde(rename = "KHIPU")]
    Khipu,
    #[serde(rename = "PAYPAL")]
    PayPal,
    #[serde(rename = "STRIPE")]
    Stripe,
    #[serde(rename = "MANUAL")]
    Manual,
}

impl GatewayProvider {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::MercadoPago => "MERCADOPAGO",
            Self::Transbank => "TRANSBANK",
            Self::Khipu => "KHIPU",
            Self::PayPal => "PAYPAL",
            Self::Stripe => "STRIPE",
            Self::Manual => "MANUAL",
        }
    }
}

impl fmt::Display for GatewayProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for GatewayProvider {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "MERCADOPAGO" | "MERCADO_PAGO" | "MP" => Ok(Self::MercadoPago),
            "TRANSBANK" | "WEBPAY" => Ok(Self::Transbank),
            "KHIPU" => Ok(Self::Khipu),
            "PAYPAL" => Ok(Self::PayPal),
            "STRIPE" => Ok(Self::Stripe),
            "MANUAL" => Ok(Self::Manual),
            other => Err(AppError::validation(
                "Unsupported payment gateway provider",
                [ValidationErrorDetail::new(
                    "provider",
                    format!(
                        "Provider '{other}' is invalid. Expected one of: MERCADOPAGO, TRANSBANK, KHIPU, PAYPAL, STRIPE, MANUAL"
                    ),
                )],
            )),
        }
    }
}

/// Gateway runtime environment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GatewayEnvironment {
    Sandbox,
    Production,
}

impl GatewayEnvironment {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Sandbox => "SANDBOX",
            Self::Production => "PRODUCTION",
        }
    }
}

impl fmt::Display for GatewayEnvironment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for GatewayEnvironment {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "SANDBOX" => Ok(Self::Sandbox),
            "PRODUCTION" => Ok(Self::Production),
            other => Err(AppError::validation(
                "Invalid gateway environment",
                [ValidationErrorDetail::new(
                    "environment",
                    format!("Environment '{other}' is invalid. Expected SANDBOX or PRODUCTION"),
                )],
            )),
        }
    }
}

/// Internal persisted tenant payment gateway configuration (contains encrypted/secret credentials).
///
/// Never serialize this struct directly into HTTP responses; always map to
/// [`PaymentGatewayPublicView`].
#[derive(Debug, Clone)]
pub struct PaymentGatewayConfig {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub provider: GatewayProvider,
    pub display_name: String,
    pub environment: GatewayEnvironment,
    pub supported_currencies: Vec<String>,
    pub credentials_encrypted: serde_json::Value,
    pub webhook_secret_hash: Option<String>,
    pub is_active: bool,
    pub is_default: bool,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Safe public representation of a tenant's payment gateway configuration.
///
/// Explicitly omits `credentials_encrypted` and `webhook_secret_hash`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PaymentGatewayPublicView {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub provider: GatewayProvider,
    pub display_name: String,
    pub environment: GatewayEnvironment,
    pub supported_currencies: Vec<String>,
    pub has_credentials: bool,
    pub has_webhook_secret: bool,
    pub is_active: bool,
    pub is_default: bool,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<&PaymentGatewayConfig> for PaymentGatewayPublicView {
    fn from(cfg: &PaymentGatewayConfig) -> Self {
        let has_credentials = cfg
            .credentials_encrypted
            .as_object()
            .is_some_and(|obj| !obj.is_empty());
        let has_webhook_secret = cfg
            .webhook_secret_hash
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            || cfg
                .credentials_encrypted
                .get("webhook_secret")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());

        Self {
            id: cfg.id,
            tenant_id: cfg.tenant_id,
            provider: cfg.provider,
            display_name: cfg.display_name.clone(),
            environment: cfg.environment,
            supported_currencies: cfg.supported_currencies.clone(),
            has_credentials,
            has_webhook_secret,
            is_active: cfg.is_active,
            is_default: cfg.is_default,
            metadata: cfg.metadata.clone(),
            created_at: cfg.created_at,
            updated_at: cfg.updated_at,
        }
    }
}

impl From<PaymentGatewayConfig> for PaymentGatewayPublicView {
    fn from(cfg: PaymentGatewayConfig) -> Self {
        Self::from(&cfg)
    }
}
