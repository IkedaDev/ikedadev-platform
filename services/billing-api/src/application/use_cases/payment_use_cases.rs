use crate::application::rbac::{
    require_billing_refund, require_billing_write, require_platform_admin, require_tenant_admin,
};
use crate::application::use_cases::platform_webhook_use_cases::PlatformWebhookUseCases;
use crate::domain::models::{
    GatewayEnvironment, GatewayProvider, GatewayWebhookEvent, Invoice, InvoiceItem, InvoiceStatus,
    PaymentRefund, PaymentTransaction, PaymentTransactionStatus, PlatformBillingMode,
    PlatformSubscription, PlatformSubscriptionStatus, RefundStatus, ResolvedWebhookContext,
    SubscriptionStatus, WebhookProcessingStatus,
};
use crate::domain::ports::{
    CheckoutItemInput, CreateCheckoutRequest, CreateProviderSubscriptionRequest,
    GatewayCredentials, PaymentGatewayRegistry, RefundPaymentRequest,
};
use crate::domain::repositories::{
    GatewayConfigRepository, IdempotencyRepository, InvoiceRepository, PaymentRepository,
    PlatformSubscriptionRepository, SubscriptionRepository, WebhookEventRepository,
};
use crate::domain::services::{
    advance_billing_period, calculate_invoice_totals, generate_invoice_number,
    hash_request_payload, InvoiceItemInput,
};
use chrono::{Duration, Utc};
use http::HeaderMap;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;
use ikeda_core::webhooks::deliver_webhook;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateCheckoutCommand {
    /// Optional provider override (defaults to the tenant's default gateway).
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
    /// Used by `MANUAL` gateway (e.g. `cash`, `bank_transfer`, `pos`).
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
}

pub struct PaymentUseCases {
    invoice_repo: Arc<dyn InvoiceRepository>,
    payment_repo: Arc<dyn PaymentRepository>,
    gateway_repo: Arc<dyn GatewayConfigRepository>,
    sub_repo: Arc<dyn SubscriptionRepository>,
    platform_sub_repo: Arc<dyn PlatformSubscriptionRepository>,
    platform_webhook_uc: Arc<PlatformWebhookUseCases>,
    webhook_repo: Arc<dyn WebhookEventRepository>,
    idempotency_repo: Arc<dyn IdempotencyRepository>,
    gateways: PaymentGatewayRegistry,
    cipher: Arc<AesGcmSecretCipher>,
    default_mp_base_url: Option<String>,
    public_webhook_base_url: Option<String>,
    outbound_webhook: OutboundWebhookConfig,
    platform_collector_tenant_id: Option<Uuid>,
}

impl PaymentUseCases {
    #[allow(clippy::too_many_arguments)]
    #[must_use]
    pub fn new(
        invoice_repo: Arc<dyn InvoiceRepository>,
        payment_repo: Arc<dyn PaymentRepository>,
        gateway_repo: Arc<dyn GatewayConfigRepository>,
        sub_repo: Arc<dyn SubscriptionRepository>,
        platform_sub_repo: Arc<dyn PlatformSubscriptionRepository>,
        platform_webhook_uc: Arc<PlatformWebhookUseCases>,
        webhook_repo: Arc<dyn WebhookEventRepository>,
        idempotency_repo: Arc<dyn IdempotencyRepository>,
        gateways: PaymentGatewayRegistry,
        cipher: Arc<AesGcmSecretCipher>,
        default_mp_base_url: Option<String>,
        public_webhook_base_url: Option<String>,
        outbound_webhook: OutboundWebhookConfig,
        platform_collector_tenant_id: Option<Uuid>,
    ) -> Self {
        Self {
            invoice_repo,
            payment_repo,
            gateway_repo,
            sub_repo,
            platform_sub_repo,
            platform_webhook_uc,
            webhook_repo,
            idempotency_repo,
            gateways,
            cipher,
            default_mp_base_url,
            public_webhook_base_url,
            outbound_webhook,
            platform_collector_tenant_id,
        }
    }

    fn resolve_collector_tenant_id(&self, sub: &PlatformSubscription) -> Result<Uuid, AppError> {
        sub.metadata
            .get("collector_tenant_id")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok())
            .or(self.platform_collector_tenant_id)
            .ok_or_else(|| {
                AppError::BadRequest(
                    "Platform collector tenant is not configured for this subscription".to_string(),
                )
            })
    }

    pub async fn create_checkout(
        &self,
        ctx: &TenantContext,
        invoice_id: Uuid,
        cmd: CreateCheckoutCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PaymentTransaction, AppError> {
        require_billing_write(ctx)?;

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&(invoice_id, &cmd))?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different checkout payload"
                            .to_string(),
                    ));
                }
                let cached: PaymentTransaction = serde_json::from_value(existing.response_body)
                    .map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached checkout transaction: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let invoice = self
            .invoice_repo
            .find_by_id(ctx.tenant_id, invoice_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        if invoice.platform_subscription_id.is_some()
            || invoice
                .metadata
                .as_object()
                .is_some_and(|m| m.contains_key("platform_subscription_tenant_id"))
        {
            require_platform_admin(ctx)?;
        }

        if invoice.status != InvoiceStatus::Open {
            return Err(AppError::Conflict(format!(
                "Only OPEN invoices can initiate checkout (current status: {})",
                invoice.status.as_str()
            )));
        }

        let gw_cfg = match cmd.provider {
            Some(provider) => {
                let found = self
                    .gateway_repo
                    .find_active_for_provider(ctx.tenant_id, provider, cmd.environment)
                    .await?;
                match found {
                    Some(c) => Some(c),
                    None if provider == GatewayProvider::Manual => None,
                    None => {
                        return Err(AppError::NotFound(format!(
                            "No active gateway configuration found for {}",
                            provider.as_str()
                        )));
                    }
                }
            }
            None => self.gateway_repo.find_default(ctx.tenant_id).await?,
        };

        let provider = cmd
            .provider
            .or_else(|| gw_cfg.as_ref().map(|c| c.provider))
            .ok_or_else(|| {
                AppError::BadRequest(
                    "No payment gateway specified and no default gateway configured for tenant"
                        .to_string(),
                )
            })?;

        if let Some(ref cfg) = gw_cfg {
            if !cfg
                .supported_currencies
                .iter()
                .any(|c| c.eq_ignore_ascii_case(&invoice.currency))
            {
                return Err(AppError::validation(
                    "Invoice currency is not supported by the selected payment gateway",
                    [ValidationErrorDetail::new(
                        "currency",
                        format!(
                            "Gateway '{}' does not support currency '{}'",
                            cfg.display_name, invoice.currency
                        ),
                    )],
                ));
            }
        }

        let adapter = self.gateways.resolve(provider)?;
        let creds = match gw_cfg {
            Some(ref cfg) => GatewayCredentials::decrypt_from_config(
                cfg.environment,
                &cfg.credentials_encrypted,
                &self.cipher,
                self.default_mp_base_url.clone(),
            )?,
            None => GatewayCredentials {
                environment: GatewayEnvironment::Production,
                access_token: None,
                webhook_secret: None,
                api_base_url: self.default_mp_base_url.clone(),
                raw: serde_json::json!({}),
            },
        };

        let currency = CurrencyCode::parse(&invoice.currency)?;
        let notification_url = cmd.notification_url.or_else(|| {
            self.public_webhook_base_url.as_deref().map(|base| {
                let extra = if provider == GatewayProvider::MercadoPago {
                    "&source_news=webhooks"
                } else {
                    ""
                };
                format!(
                    "{}/v1/webhooks/gateways/{}?tenant_id={}&invoice_id={}{extra}",
                    base.trim_end_matches('/'),
                    provider.as_str().to_ascii_lowercase(),
                    ctx.tenant_id,
                    invoice.id
                )
            })
        });

        let checkout_items: Vec<CheckoutItemInput> = if invoice.items.is_empty() {
            vec![CheckoutItemInput {
                title: format!("Invoice {}", invoice.invoice_number),
                quantity: 1,
                unit_amount_minor: invoice.total_amount,
            }]
        } else {
            invoice
                .items
                .iter()
                .map(|i| CheckoutItemInput {
                    title: i.description_snapshot.clone(),
                    quantity: 1,
                    unit_amount_minor: i.line_total,
                })
                .collect()
        };

        let session = adapter
            .create_checkout(
                &creds,
                CreateCheckoutRequest {
                    invoice_id: invoice.id,
                    invoice_number: invoice.invoice_number.clone(),
                    currency,
                    total_amount_minor: invoice.total_amount,
                    items: checkout_items,
                    payer_email: cmd.payer_email,
                    notification_url,
                    success_url: cmd.success_url,
                    failure_url: cmd.failure_url,
                    pending_url: cmd.pending_url,
                    payment_method_type: cmd.payment_method_type,
                    idempotency_key: idempotency_key.map(ToString::to_string),
                },
            )
            .await?;

        let now = Utc::now();
        let tx_model = PaymentTransaction {
            id: Uuid::new_v4(),
            tenant_id: ctx.tenant_id,
            invoice_id: invoice.id,
            gateway_provider: provider,
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: invoice.total_amount,
            currency: invoice.currency.clone(),
            minor_unit_decimals: invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            failure_code: None,
            failure_message: None,
            raw_provider_payload: session.raw_payload,
            processed_at: if session.status == PaymentTransactionStatus::Approved {
                Some(now)
            } else {
                None
            },
            created_at: now,
            updated_at: now,
        };

        let created_tx = self
            .payment_repo
            .create_transaction(ctx.tenant_id, &tx_model)
            .await?;

        // Manual gateway settles immediately -> transition invoice & linked subscription
        if created_tx.status == PaymentTransactionStatus::Approved {
            let _ = self
                .settle_paid_invoice(ctx.tenant_id, &invoice, created_tx.amount)
                .await?;
        }

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&created_tx).map_err(|e| {
                AppError::InternalServerError(format!("Failed to serialize transaction: {e}"))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(created_tx)
    }

    /// Lists dynamically available payment gateways for collecting SaaS platform subscriptions
    /// (strictly restricted to `platform:admin`). Combines active configured gateways in the
    /// platform collector tenant whose adapter is registered in [`PaymentGatewayRegistry`], plus
    /// `MANUAL` whenever registered.
    pub async fn list_platform_checkout_gateways(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<PlatformCheckoutGatewayOption>, AppError> {
        require_platform_admin(ctx)?;

        let configured = self.gateway_repo.list(ctx.tenant_id).await?;
        let mut options: Vec<PlatformCheckoutGatewayOption> = configured
            .into_iter()
            .filter(|cfg| cfg.is_active && self.gateways.is_registered(cfg.provider))
            .map(|cfg| PlatformCheckoutGatewayOption {
                provider: cfg.provider,
                display_name: cfg.display_name,
                environment: Some(cfg.environment),
                supported_currencies: cfg.supported_currencies,
                is_default: cfg.is_default,
                requires_checkout_url: cfg.provider != GatewayProvider::Manual,
                supports_auto_recurring: self.gateways.supports_recurring(cfg.provider),
            })
            .collect();

        let has_manual = options
            .iter()
            .any(|opt| opt.provider == GatewayProvider::Manual);
        if !has_manual && self.gateways.is_registered(GatewayProvider::Manual) {
            options.push(PlatformCheckoutGatewayOption {
                provider: GatewayProvider::Manual,
                display_name: "Cobro manual (transferencia / efectivo / acuerdo)".to_string(),
                environment: None,
                supported_currencies: Vec::new(),
                is_default: options.is_empty(),
                requires_checkout_url: false,
                supports_auto_recurring: false,
            });
        }

        Ok(options)
    }

    /// Dynamically generates an immutable SaaS subscription invoice and initiates checkout through
    /// any enabled provider in [`PaymentGatewayRegistry`] (strictly restricted to `platform:admin`).
    ///
    /// - External gateways (e.g. Mercado Pago) return a `PENDING` transaction with `checkout_url`
    ///   and settle asynchronously via verified, deduplicated webhooks.
    /// - `MANUAL` gateway settles immediately, marking the invoice `PAID`, extending
    ///   `platform_subscriptions.current_period_end` without losing remaining paid days, clearing
    ///   `grace_period_ends_at`, and dispatching reactivation webhooks if applicable.
    pub async fn create_platform_subscription_checkout(
        &self,
        ctx: &TenantContext,
        platform_sub_id: Uuid,
        cmd: CreatePlatformSubscriptionCheckoutCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PlatformSubscriptionCheckoutResult, AppError> {
        require_platform_admin(ctx)?;

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&(
                "platform_subscription_checkout",
                platform_sub_id,
                &cmd,
            ))?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different platform checkout payload"
                            .to_string(),
                    ));
                }
                let cached: PlatformSubscriptionCheckoutResult =
                    serde_json::from_value(existing.response_body).map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached platform checkout result: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let target_tenant_id = cmd.target_tenant_id.unwrap_or(ctx.tenant_id);
        let sub = self
            .platform_sub_repo
            .find_by_id(target_tenant_id, platform_sub_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?;

        if sub.status == PlatformSubscriptionStatus::Canceled {
            return Err(AppError::Conflict(
                "Cannot generate checkout for a CANCELED platform subscription".to_string(),
            ));
        }

        if cmd.discount_amount_snapshot < 0 || cmd.discount_amount_snapshot > sub.amount {
            return Err(AppError::validation(
                "Invalid discount_amount_snapshot",
                [ValidationErrorDetail::new(
                    "discount_amount_snapshot",
                    format!(
                        "discount_amount_snapshot must be between 0 and {}",
                        sub.amount
                    ),
                )],
            ));
        }

        // Resolve provider dynamically (never hardcoded to Mercado Pago)
        let (provider, gw_cfg) = match cmd.provider {
            Some(requested) => {
                // Validate adapter registration first for clean GATEWAY_NOT_IMPLEMENTED error
                let _ = self.gateways.resolve(requested)?;
                let found = self
                    .gateway_repo
                    .find_active_for_provider(ctx.tenant_id, requested, cmd.environment)
                    .await?;
                match found {
                    Some(c) => (requested, Some(c)),
                    None if requested == GatewayProvider::Manual => (requested, None),
                    None => {
                        return Err(AppError::NotFound(format!(
                            "No active platform gateway configuration found for {}",
                            requested.as_str()
                        )));
                    }
                }
            }
            None => {
                if let Some(default_cfg) = self.gateway_repo.find_default(ctx.tenant_id).await? {
                    if self.gateways.is_registered(default_cfg.provider) {
                        (default_cfg.provider, Some(default_cfg))
                    } else {
                        return Err(AppError::validation(
                            format!(
                                "Default platform gateway '{}' is not enabled",
                                default_cfg.provider.as_str()
                            ),
                            [ValidationErrorDetail::new(
                                "provider",
                                "Default gateway does not have an active adapter registered",
                            )
                            .with_code("GATEWAY_NOT_IMPLEMENTED")],
                        ));
                    }
                } else if let Some(sub_cfg) = self
                    .gateway_repo
                    .find_active_for_provider(ctx.tenant_id, sub.gateway_provider, cmd.environment)
                    .await?
                {
                    (sub_cfg.provider, Some(sub_cfg))
                } else if sub.gateway_provider == GatewayProvider::Manual {
                    (GatewayProvider::Manual, None)
                } else {
                    return Err(AppError::BadRequest(
                        "No payment gateway specified and no active platform gateway configured"
                            .to_string(),
                    ));
                }
            }
        };

        if let Some(ref cfg) = gw_cfg {
            if !cfg.supported_currencies.is_empty()
                && !cfg
                    .supported_currencies
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(&sub.currency))
            {
                return Err(AppError::validation(
                    "Platform subscription currency is not supported by the selected payment gateway",
                    [ValidationErrorDetail::new(
                        "currency",
                        format!(
                            "Gateway '{}' does not support currency '{}'",
                            cfg.display_name, sub.currency
                        ),
                    )],
                ));
            }
        }

        let adapter = self.gateways.resolve(provider)?;
        let creds = match gw_cfg {
            Some(ref cfg) => GatewayCredentials::decrypt_from_config(
                cfg.environment,
                &cfg.credentials_encrypted,
                &self.cipher,
                self.default_mp_base_url.clone(),
            )?,
            None => GatewayCredentials {
                environment: GatewayEnvironment::Production,
                access_token: None,
                webhook_secret: None,
                api_base_url: self.default_mp_base_url.clone(),
                raw: serde_json::json!({}),
            },
        };

        // Create immutable invoice with snapshot in integer minor units via ikeda_core::money
        let item_input = InvoiceItemInput {
            source_item_id: None,
            source_variant_id: None,
            applied_offer_id: cmd.applied_offer_id,
            description_snapshot: format!("Suscripción SaaS {} ({})", sub.plan_name, sub.plan_code),
            sku_snapshot: Some(sub.plan_code.clone()),
            quantity: 1,
            unit_price_snapshot: sub.amount,
            discount_amount_snapshot: cmd.discount_amount_snapshot,
            tax_rate_bps: sub.tax_rate_bps,
            tax_included: sub.tax_included,
            currency: Some(sub.currency.clone()),
            metadata: Some(serde_json::json!({
                "platform_subscription_id": sub.id,
                "platform_subscription_tenant_id": target_tenant_id,
                "billing_interval": sub.billing_interval.as_str(),
                "interval_count": sub.interval_count,
            })),
        };

        let totals = calculate_invoice_totals(&sub.currency, std::slice::from_ref(&item_input))?;
        let now = Utc::now();
        let invoice_id = Uuid::new_v4();
        let breakdown = totals.line_breakdowns.first().ok_or_else(|| {
            AppError::InternalServerError("Missing calculated invoice line breakdown".to_string())
        })?;

        let invoice_item = InvoiceItem {
            id: Uuid::new_v4(),
            tenant_id: ctx.tenant_id,
            invoice_id,
            source_item_id: None,
            source_variant_id: None,
            applied_offer_id: cmd.applied_offer_id,
            description_snapshot: item_input.description_snapshot.clone(),
            sku_snapshot: item_input.sku_snapshot.clone(),
            quantity: 1,
            unit_price_snapshot: sub.amount,
            discount_amount_snapshot: cmd.discount_amount_snapshot,
            tax_rate_bps: sub.tax_rate_bps,
            tax_included: sub.tax_included,
            line_subtotal: breakdown.net_amount,
            line_tax: breakdown.tax_amount,
            line_total: breakdown.gross_amount,
            metadata: item_input.metadata.unwrap_or_else(|| serde_json::json!({})),
            created_at: now,
        };

        let invoice_model = Invoice {
            id: invoice_id,
            tenant_id: ctx.tenant_id,
            invoice_number: generate_invoice_number(now, invoice_id),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: Some(sub.id),
            booking_id: None,
            status: InvoiceStatus::Open,
            currency: totals.currency.as_str().to_string(),
            minor_unit_decimals: totals.minor_unit_decimals,
            subtotal: totals.subtotal,
            discount_total: totals.discount_total,
            tax_total: totals.tax_total,
            total_amount: totals.total_amount,
            amount_paid: 0,
            amount_refunded: 0,
            due_at: Some(sub.current_period_end),
            paid_at: None,
            voided_at: None,
            notes: cmd.notes,
            metadata: serde_json::json!({
                "platform_subscription_tenant_id": target_tenant_id,
                "platform_subscription_id": sub.id,
                "plan_code": sub.plan_code,
                "plan_name": sub.plan_name,
                "billing_interval": sub.billing_interval.as_str(),
                "interval_count": sub.interval_count,
            }),
            items: vec![invoice_item],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created_invoice = self
            .invoice_repo
            .create(ctx.tenant_id, &invoice_model)
            .await?;

        let notification_url = cmd.notification_url.or_else(|| {
            self.public_webhook_base_url.as_deref().map(|base| {
                let extra = if provider == GatewayProvider::MercadoPago {
                    "&source_news=webhooks"
                } else {
                    ""
                };
                format!(
                    "{}/v1/webhooks/gateways/{}?tenant_id={}&invoice_id={}{extra}",
                    base.trim_end_matches('/'),
                    provider.as_str().to_ascii_lowercase(),
                    ctx.tenant_id,
                    created_invoice.id
                )
            })
        });

        let session = match adapter
            .create_checkout(
                &creds,
                CreateCheckoutRequest {
                    invoice_id: created_invoice.id,
                    invoice_number: created_invoice.invoice_number.clone(),
                    currency: totals.currency,
                    total_amount_minor: created_invoice.total_amount,
                    items: vec![CheckoutItemInput {
                        title: item_input.description_snapshot,
                        quantity: 1,
                        unit_amount_minor: created_invoice.total_amount,
                    }],
                    payer_email: cmd.payer_email,
                    notification_url,
                    success_url: cmd.success_url,
                    failure_url: cmd.failure_url,
                    pending_url: cmd.pending_url,
                    payment_method_type: cmd.payment_method_type,
                    idempotency_key: idempotency_key.map(ToString::to_string),
                },
            )
            .await
        {
            Ok(s) => s,
            Err(err) => {
                let _ = self
                    .invoice_repo
                    .update_status(
                        ctx.tenant_id,
                        created_invoice.id,
                        InvoiceStatus::Void,
                        0,
                        0,
                        None,
                        Some(Utc::now()),
                    )
                    .await;
                return Err(err);
            }
        };

        let tx_now = Utc::now();
        let tx_model = PaymentTransaction {
            id: Uuid::new_v4(),
            tenant_id: ctx.tenant_id,
            invoice_id: created_invoice.id,
            gateway_provider: provider,
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: created_invoice.total_amount,
            currency: created_invoice.currency.clone(),
            minor_unit_decimals: created_invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            failure_code: None,
            failure_message: None,
            raw_provider_payload: session.raw_payload,
            processed_at: if session.status == PaymentTransactionStatus::Approved {
                Some(tx_now)
            } else {
                None
            },
            created_at: tx_now,
            updated_at: tx_now,
        };

        let created_tx = self
            .payment_repo
            .create_transaction(ctx.tenant_id, &tx_model)
            .await?;

        // Persist gateway checkout URL in invoice metadata so self-service "Mi Plan" can
        // surface a direct "Pay now" button without creating duplicate OPEN invoices.
        let mut created_invoice = created_invoice;
        if let Some(obj) = created_invoice.metadata.as_object_mut() {
            obj.insert(
                "gateway_provider".to_string(),
                serde_json::Value::String(provider.as_str().to_string()),
            );
            if let Some(ref url) = created_tx.checkout_url {
                obj.insert(
                    "checkout_url".to_string(),
                    serde_json::Value::String(url.clone()),
                );
            }
            created_invoice = self
                .invoice_repo
                .update_metadata(ctx.tenant_id, created_invoice.id, &created_invoice.metadata)
                .await?;
        }

        // Single Active Open Invoice invariant: supersede any older OPEN SaaS invoice for this
        // subscription once the new checkout session has been created cleanly.
        self.void_other_open_platform_invoices(ctx.tenant_id, sub.id, Some(created_invoice.id))
            .await?;

        let (final_invoice, final_sub) = if created_tx.status == PaymentTransactionStatus::Approved
        {
            let (paid_inv, updated_sub) = self
                .settle_paid_invoice(ctx.tenant_id, &created_invoice, created_tx.amount)
                .await?;
            (paid_inv, updated_sub.unwrap_or(sub))
        } else {
            (created_invoice, sub)
        };

        let result = PlatformSubscriptionCheckoutResult {
            subscription: final_sub,
            invoice: final_invoice,
            transaction: created_tx,
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&result).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to serialize platform checkout result: {e}"
                ))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(result)
    }

    /// Lists SaaS platform subscription invoices for `platform:admin` (collector tenant under RLS).
    pub async fn list_platform_subscription_invoices(
        &self,
        ctx: &TenantContext,
        platform_subscription_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<Invoice>, AppError> {
        require_platform_admin(ctx)?;
        self.invoice_repo
            .list_platform_subscription_invoices(ctx.tenant_id, platform_subscription_id, limit)
            .await
    }

    /// Lists the authenticated tenant's own SaaS subscription invoices (strictly `tenant:admin` or `platform:admin`).
    pub async fn list_self_service_platform_invoices(
        &self,
        ctx: &TenantContext,
        limit: i64,
    ) -> Result<Vec<Invoice>, AppError> {
        require_tenant_admin(ctx)?;
        let Some(sub) = self.platform_sub_repo.find_current(ctx.tenant_id).await? else {
            return Ok(Vec::new());
        };
        let Ok(collector_tenant_id) = self.resolve_collector_tenant_id(&sub) else {
            return Ok(Vec::new());
        };
        self.invoice_repo
            .list_platform_subscription_invoices(collector_tenant_id, Some(sub.id), limit)
            .await
    }

    /// Lists external gateways available for self-service SaaS renewal of the caller's own tenant.
    /// Excludes `MANUAL` so a `tenant:admin` can never self-settle without external webhook verification.
    pub async fn list_self_service_platform_gateways(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<PlatformCheckoutGatewayOption>, AppError> {
        require_tenant_admin(ctx)?;
        let Some(sub) = self.platform_sub_repo.find_current(ctx.tenant_id).await? else {
            return Ok(Vec::new());
        };
        let Ok(collector_tenant_id) = self.resolve_collector_tenant_id(&sub) else {
            return Ok(Vec::new());
        };

        let configured = self.gateway_repo.list(collector_tenant_id).await?;
        let options = configured
            .into_iter()
            .filter(|cfg| {
                cfg.is_active
                    && cfg.provider != GatewayProvider::Manual
                    && self.gateways.is_registered(cfg.provider)
                    && (cfg.supported_currencies.is_empty()
                        || cfg
                            .supported_currencies
                            .iter()
                            .any(|c| c.eq_ignore_ascii_case(&sub.currency)))
            })
            .map(|cfg| PlatformCheckoutGatewayOption {
                provider: cfg.provider,
                display_name: cfg.display_name,
                environment: Some(cfg.environment),
                supported_currencies: cfg.supported_currencies,
                is_default: cfg.is_default,
                requires_checkout_url: true,
                supports_auto_recurring: self.gateways.supports_recurring(cfg.provider),
            })
            .collect();

        Ok(options)
    }

    /// Initiates a self-service SaaS subscription renewal checkout for the caller's own tenant
    /// (`tenant:admin` or `platform:admin`).
    ///
    /// Security invariants:
    /// - Strictly scoped to `ctx.tenant_id` (cannot target other tenants or apply arbitrary discounts).
    /// - Strictly rejects `MANUAL` so a tenant can never self-activate without a verified external webhook.
    pub async fn create_self_service_platform_checkout(
        &self,
        ctx: &TenantContext,
        cmd: SelfServicePlatformCheckoutCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PlatformSubscriptionCheckoutResult, AppError> {
        require_tenant_admin(ctx)?;

        if cmd.provider == Some(GatewayProvider::Manual) {
            return Err(AppError::validation(
                "Manual payment is not allowed for self-service SaaS renewal",
                [ValidationErrorDetail::new(
                    "provider",
                    "Self-service checkout requires an online payment gateway",
                )
                .with_code("SELF_SERVICE_MANUAL_NOT_ALLOWED")],
            ));
        }

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&(
                "self_service_platform_checkout",
                ctx.tenant_id,
                &cmd,
            ))?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different self-service checkout payload"
                            .to_string(),
                    ));
                }
                let cached: PlatformSubscriptionCheckoutResult =
                    serde_json::from_value(existing.response_body).map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached self-service checkout result: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let sub = self
            .platform_sub_repo
            .find_current(ctx.tenant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound("No platform subscription found for this tenant".to_string())
            })?;

        if sub.status == PlatformSubscriptionStatus::Canceled {
            return Err(AppError::Conflict(
                "Cannot initiate checkout for a CANCELED platform subscription".to_string(),
            ));
        }

        let collector_tenant_id = self.resolve_collector_tenant_id(&sub)?;

        // Resolve an active external gateway owned by the platform collector tenant
        let (provider, gw_cfg) = match cmd.provider {
            Some(requested) => {
                let _ = self.gateways.resolve(requested)?;
                let found = self
                    .gateway_repo
                    .find_active_for_provider(collector_tenant_id, requested, cmd.environment)
                    .await?
                    .ok_or_else(|| {
                        AppError::NotFound(format!(
                            "No active platform gateway configuration found for {}",
                            requested.as_str()
                        ))
                    })?;
                (requested, found)
            }
            None => {
                let all_gw = self.gateway_repo.list(collector_tenant_id).await?;
                let chosen = all_gw
                    .into_iter()
                    .find(|g| {
                        g.is_active
                            && g.provider != GatewayProvider::Manual
                            && self.gateways.is_registered(g.provider)
                            && (g.supported_currencies.is_empty()
                                || g.supported_currencies
                                    .iter()
                                    .any(|c| c.eq_ignore_ascii_case(&sub.currency)))
                    })
                    .ok_or_else(|| {
                        AppError::BadRequest(
                            "No online payment gateway is currently configured for your subscription currency"
                                .to_string(),
                        )
                    })?;
                (chosen.provider, chosen)
            }
        };

        if !gw_cfg.supported_currencies.is_empty()
            && !gw_cfg
                .supported_currencies
                .iter()
                .any(|c| c.eq_ignore_ascii_case(&sub.currency))
        {
            return Err(AppError::validation(
                "Platform subscription currency is not supported by the selected payment gateway",
                [ValidationErrorDetail::new(
                    "currency",
                    format!(
                        "Gateway '{}' does not support currency '{}'",
                        gw_cfg.display_name, sub.currency
                    ),
                )],
            ));
        }

        let adapter = self.gateways.resolve(provider)?;
        let creds = GatewayCredentials::decrypt_from_config(
            gw_cfg.environment,
            &gw_cfg.credentials_encrypted,
            &self.cipher,
            self.default_mp_base_url.clone(),
        )?;

        let item_input = InvoiceItemInput {
            source_item_id: None,
            source_variant_id: None,
            applied_offer_id: None,
            description_snapshot: format!("Renovación SaaS {} ({})", sub.plan_name, sub.plan_code),
            sku_snapshot: Some(sub.plan_code.clone()),
            quantity: 1,
            unit_price_snapshot: sub.amount,
            discount_amount_snapshot: 0,
            tax_rate_bps: sub.tax_rate_bps,
            tax_included: sub.tax_included,
            currency: Some(sub.currency.clone()),
            metadata: Some(serde_json::json!({
                "platform_subscription_id": sub.id,
                "platform_subscription_tenant_id": ctx.tenant_id,
                "initiated_by": "tenant_self_service",
            })),
        };

        let totals = calculate_invoice_totals(&sub.currency, std::slice::from_ref(&item_input))?;
        let now = Utc::now();
        let invoice_id = Uuid::new_v4();
        let breakdown = totals.line_breakdowns.first().ok_or_else(|| {
            AppError::InternalServerError("Missing calculated invoice line breakdown".to_string())
        })?;

        let invoice_item = InvoiceItem {
            id: Uuid::new_v4(),
            tenant_id: collector_tenant_id,
            invoice_id,
            source_item_id: None,
            source_variant_id: None,
            applied_offer_id: None,
            description_snapshot: item_input.description_snapshot.clone(),
            sku_snapshot: item_input.sku_snapshot.clone(),
            quantity: 1,
            unit_price_snapshot: sub.amount,
            discount_amount_snapshot: 0,
            tax_rate_bps: sub.tax_rate_bps,
            tax_included: sub.tax_included,
            line_subtotal: breakdown.net_amount,
            line_tax: breakdown.tax_amount,
            line_total: breakdown.gross_amount,
            metadata: item_input.metadata.unwrap_or_else(|| serde_json::json!({})),
            created_at: now,
        };

        let invoice_model = Invoice {
            id: invoice_id,
            tenant_id: collector_tenant_id,
            invoice_number: generate_invoice_number(now, invoice_id),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: Some(sub.id),
            booking_id: None,
            status: InvoiceStatus::Open,
            currency: totals.currency.as_str().to_string(),
            minor_unit_decimals: totals.minor_unit_decimals,
            subtotal: totals.subtotal,
            discount_total: totals.discount_total,
            tax_total: totals.tax_total,
            total_amount: totals.total_amount,
            amount_paid: 0,
            amount_refunded: 0,
            due_at: Some(sub.current_period_end),
            paid_at: None,
            voided_at: None,
            notes: Some("Renovación autoservicio desde portal del negocio".to_string()),
            metadata: serde_json::json!({
                "platform_subscription_tenant_id": ctx.tenant_id,
                "platform_subscription_id": sub.id,
                "plan_code": sub.plan_code,
                "plan_name": sub.plan_name,
                "billing_interval": sub.billing_interval.as_str(),
                "interval_count": sub.interval_count,
                "initiated_by": "tenant_self_service",
            }),
            items: vec![invoice_item],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created_invoice = self
            .invoice_repo
            .create(collector_tenant_id, &invoice_model)
            .await?;

        let notification_url = self.public_webhook_base_url.as_deref().map(|base| {
            let extra = if provider == GatewayProvider::MercadoPago {
                "&source_news=webhooks"
            } else {
                ""
            };
            format!(
                "{}/v1/webhooks/gateways/{}?tenant_id={}&invoice_id={}{extra}",
                base.trim_end_matches('/'),
                provider.as_str().to_ascii_lowercase(),
                collector_tenant_id,
                created_invoice.id
            )
        });

        let session = match adapter
            .create_checkout(
                &creds,
                CreateCheckoutRequest {
                    invoice_id: created_invoice.id,
                    invoice_number: created_invoice.invoice_number.clone(),
                    currency: totals.currency,
                    total_amount_minor: created_invoice.total_amount,
                    items: vec![CheckoutItemInput {
                        title: item_input.description_snapshot,
                        quantity: 1,
                        unit_amount_minor: created_invoice.total_amount,
                    }],
                    payer_email: cmd.payer_email,
                    notification_url,
                    success_url: cmd.success_url,
                    failure_url: cmd.failure_url,
                    pending_url: cmd.pending_url,
                    payment_method_type: None,
                    idempotency_key: idempotency_key.map(ToString::to_string),
                },
            )
            .await
        {
            Ok(s) => s,
            Err(err) => {
                let _ = self
                    .invoice_repo
                    .update_status(
                        collector_tenant_id,
                        created_invoice.id,
                        InvoiceStatus::Void,
                        0,
                        0,
                        None,
                        Some(Utc::now()),
                    )
                    .await;
                return Err(err);
            }
        };

        // Defense in depth: self-service must never auto-approve without external webhook
        if session.status == PaymentTransactionStatus::Approved {
            return Err(AppError::Forbidden(
                "Self-service renewal cannot settle without external gateway confirmation"
                    .to_string(),
            ));
        }

        let tx_now = Utc::now();
        let tx_model = PaymentTransaction {
            id: Uuid::new_v4(),
            tenant_id: collector_tenant_id,
            invoice_id: created_invoice.id,
            gateway_provider: provider,
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: created_invoice.total_amount,
            currency: created_invoice.currency.clone(),
            minor_unit_decimals: created_invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            failure_code: None,
            failure_message: None,
            raw_provider_payload: session.raw_payload,
            processed_at: None,
            created_at: tx_now,
            updated_at: tx_now,
        };

        let created_tx = self
            .payment_repo
            .create_transaction(collector_tenant_id, &tx_model)
            .await?;

        let mut created_invoice = created_invoice;
        if let Some(obj) = created_invoice.metadata.as_object_mut() {
            obj.insert(
                "gateway_provider".to_string(),
                serde_json::Value::String(provider.as_str().to_string()),
            );
            if let Some(ref url) = created_tx.checkout_url {
                obj.insert(
                    "checkout_url".to_string(),
                    serde_json::Value::String(url.clone()),
                );
            }
            created_invoice = self
                .invoice_repo
                .update_metadata(
                    collector_tenant_id,
                    created_invoice.id,
                    &created_invoice.metadata,
                )
                .await?;
        }

        // Single Active Open Invoice invariant: supersede any older OPEN SaaS invoice for this
        // subscription once the new self-service checkout session has been created cleanly.
        self.void_other_open_platform_invoices(
            collector_tenant_id,
            sub.id,
            Some(created_invoice.id),
        )
        .await?;

        let result = PlatformSubscriptionCheckoutResult {
            subscription: sub,
            invoice: created_invoice,
            transaction: created_tx,
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&result).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to serialize self-service checkout result: {e}"
                ))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(result)
    }

    /// Initiates a provider-agnostic recurring auto-debit authorization for a tenant's SaaS
    /// subscription (`tenant:admin` self-service on `ctx.tenant_id`, exempt from `features.billing`).
    pub async fn setup_self_service_platform_recurring(
        &self,
        ctx: &TenantContext,
        cmd: SelfServicePlatformRecurringCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PlatformRecurringSetupResult, AppError> {
        require_tenant_admin(ctx)?;
        let sub = self
            .platform_sub_repo
            .find_current(ctx.tenant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound("No platform subscription found for this tenant".to_string())
            })?;
        let collector_tenant_id = self.resolve_collector_tenant_id(&sub)?;
        self.setup_recurring_inner(
            ctx.tenant_id,
            collector_tenant_id,
            sub,
            cmd.provider,
            cmd.environment,
            cmd.payer_email,
            cmd.back_url,
            idempotency_key,
            "self_service_platform_recurring",
        )
        .await
    }

    /// Cancels recurring auto-debit for the caller's own tenant (`tenant:admin`), reverting cleanly
    /// to `INVOICE` mode without canceling or deleting already paid days in `current_period_end`.
    pub async fn cancel_self_service_platform_recurring(
        &self,
        ctx: &TenantContext,
    ) -> Result<PlatformSubscription, AppError> {
        require_tenant_admin(ctx)?;
        let sub = self
            .platform_sub_repo
            .find_current(ctx.tenant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound("No platform subscription found for this tenant".to_string())
            })?;
        let collector_tenant_id = self.resolve_collector_tenant_id(&sub)?;
        self.cancel_recurring_inner(collector_tenant_id, sub).await
    }

    /// Initiates a provider-agnostic recurring auto-debit authorization for any target tenant
    /// (`platform:admin` only).
    pub async fn setup_platform_recurring(
        &self,
        ctx: &TenantContext,
        platform_sub_id: Uuid,
        cmd: SetupPlatformRecurringCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PlatformRecurringSetupResult, AppError> {
        require_platform_admin(ctx)?;
        let target_tenant_id = cmd.target_tenant_id.unwrap_or(ctx.tenant_id);
        let sub = self
            .platform_sub_repo
            .find_by_id(target_tenant_id, platform_sub_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?;
        self.setup_recurring_inner(
            ctx.tenant_id,
            ctx.tenant_id,
            sub,
            cmd.provider,
            cmd.environment,
            cmd.payer_email,
            cmd.back_url,
            idempotency_key,
            "platform_admin_recurring",
        )
        .await
    }

    /// Cancels recurring auto-debit for any target tenant (`platform:admin`), reverting cleanly to
    /// `INVOICE` mode while preserving all already-paid days in `current_period_end`.
    pub async fn cancel_platform_recurring(
        &self,
        ctx: &TenantContext,
        platform_sub_id: Uuid,
        target_tenant_id: Option<Uuid>,
    ) -> Result<PlatformSubscription, AppError> {
        require_platform_admin(ctx)?;
        let target = target_tenant_id.unwrap_or(ctx.tenant_id);
        let sub = self
            .platform_sub_repo
            .find_by_id(target, platform_sub_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?;
        let collector_tenant_id = self
            .resolve_collector_tenant_id(&sub)
            .unwrap_or(ctx.tenant_id);
        self.cancel_recurring_inner(collector_tenant_id, sub).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn setup_recurring_inner(
        &self,
        idempotency_tenant_id: Uuid,
        collector_tenant_id: Uuid,
        sub: PlatformSubscription,
        requested_provider: Option<GatewayProvider>,
        environment: Option<GatewayEnvironment>,
        payer_email: Option<String>,
        back_url: Option<String>,
        idempotency_key: Option<&str>,
        idempotency_scope: &str,
    ) -> Result<PlatformRecurringSetupResult, AppError> {
        if sub.status == PlatformSubscriptionStatus::Canceled {
            return Err(AppError::Conflict(
                "Cannot enable auto-recurring on a CANCELED platform subscription".to_string(),
            ));
        }

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&(
                idempotency_scope,
                sub.id,
                requested_provider,
                environment,
                &payer_email,
                &back_url,
            ))?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self
                .idempotency_repo
                .find(idempotency_tenant_id, key)
                .await?
            {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different recurring setup payload"
                            .to_string(),
                    ));
                }
                let cached: PlatformRecurringSetupResult =
                    serde_json::from_value(existing.response_body).map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached recurring setup result: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let (provider, gw_cfg) = match requested_provider {
            Some(p) => {
                let adapter = self.gateways.resolve(p)?;
                if !adapter.supports_recurring() {
                    return Err(AppError::validation(
                        format!(
                            "Payment gateway '{}' does not support automatic recurring billing",
                            p.as_str()
                        ),
                        [ValidationErrorDetail::new(
                            "provider",
                            "Selected provider does not support recurring auto-debit",
                        )
                        .with_code("RECURRING_NOT_SUPPORTED")],
                    ));
                }
                let found = self
                    .gateway_repo
                    .find_active_for_provider(collector_tenant_id, p, environment)
                    .await?
                    .ok_or_else(|| {
                        AppError::NotFound(format!(
                            "No active platform gateway configuration found for {}",
                            p.as_str()
                        ))
                    })?;
                (p, found)
            }
            None => {
                let all_gw = self.gateway_repo.list(collector_tenant_id).await?;
                let chosen = all_gw
                    .into_iter()
                    .find(|g| {
                        g.is_active
                            && self.gateways.supports_recurring(g.provider)
                            && (g.supported_currencies.is_empty()
                                || g.supported_currencies
                                    .iter()
                                    .any(|c| c.eq_ignore_ascii_case(&sub.currency)))
                    })
                    .ok_or_else(|| {
                        AppError::validation(
                            "No active payment gateway supporting auto-recurring is configured",
                            [ValidationErrorDetail::new(
                                "provider",
                                "No recurring-capable gateway configured for this currency",
                            )
                            .with_code("RECURRING_NOT_SUPPORTED")],
                        )
                    })?;
                (chosen.provider, chosen)
            }
        };

        if !gw_cfg.supported_currencies.is_empty()
            && !gw_cfg
                .supported_currencies
                .iter()
                .any(|c| c.eq_ignore_ascii_case(&sub.currency))
        {
            return Err(AppError::validation(
                "Platform subscription currency is not supported by the selected payment gateway",
                [ValidationErrorDetail::new(
                    "currency",
                    format!(
                        "Gateway '{}' does not support currency '{}'",
                        gw_cfg.display_name, sub.currency
                    ),
                )],
            ));
        }

        let adapter = self.gateways.resolve(provider)?;
        let creds = GatewayCredentials::decrypt_from_config(
            gw_cfg.environment,
            &gw_cfg.credentials_encrypted,
            &self.cipher,
            self.default_mp_base_url.clone(),
        )?;
        let currency = CurrencyCode::parse(&sub.currency)?;

        let provider_res = adapter
            .create_recurring_subscription(
                &creds,
                CreateProviderSubscriptionRequest {
                    subscription_id: sub.id,
                    plan_name: format!("{} ({})", sub.plan_name, sub.plan_code),
                    payer_email,
                    billing_interval: sub.billing_interval,
                    interval_count: sub.interval_count,
                    amount_minor: sub.amount,
                    currency,
                    back_url,
                    idempotency_key: idempotency_key.map(ToString::to_string),
                },
            )
            .await?;

        // Keep `billing_mode` as `INVOICE` until the provider confirms authorization via webhook.
        let updated_sub = self
            .platform_sub_repo
            .update_recurring_state(
                sub.tenant_id,
                sub.id,
                provider,
                sub.billing_mode,
                Some(&provider_res.external_subscription_id),
                Some("pending"),
                None,
                false,
            )
            .await?
            .unwrap_or(sub);

        let result = PlatformRecurringSetupResult {
            subscription: updated_sub,
            gateway_provider: provider,
            external_subscription_id: provider_res.external_subscription_id,
            checkout_url: provider_res.checkout_url,
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&result).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to serialize recurring setup result: {e}"
                ))
            })?;
            self.idempotency_repo
                .save(
                    idempotency_tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(result)
    }

    async fn cancel_recurring_inner(
        &self,
        collector_tenant_id: Uuid,
        sub: PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError> {
        if let Some(ref ext_sub_id) = sub.external_subscription_id {
            if self.gateways.supports_recurring(sub.gateway_provider) {
                if let Some(gw_cfg) = self
                    .gateway_repo
                    .find_active_for_provider(collector_tenant_id, sub.gateway_provider, None)
                    .await?
                {
                    let adapter = self.gateways.resolve(sub.gateway_provider)?;
                    let creds = GatewayCredentials::decrypt_from_config(
                        gw_cfg.environment,
                        &gw_cfg.credentials_encrypted,
                        &self.cipher,
                        self.default_mp_base_url.clone(),
                    )?;
                    adapter
                        .cancel_recurring_subscription(&creds, ext_sub_id)
                        .await?;
                }
            }
        }

        // Revert to INVOICE mode without modifying `status` or `current_period_end`
        let updated = self
            .platform_sub_repo
            .update_recurring_state(
                sub.tenant_id,
                sub.id,
                sub.gateway_provider,
                PlatformBillingMode::Invoice,
                None,
                Some("cancelled"),
                None,
                false,
            )
            .await?
            .unwrap_or(sub);

        Ok(updated)
    }

    pub async fn refund_payment(
        &self,
        ctx: &TenantContext,
        payment_tx_id: Uuid,
        cmd: RefundPaymentCommand,
        idempotency_key: Option<&str>,
    ) -> Result<PaymentRefund, AppError> {
        require_billing_refund(ctx)?;

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&(payment_tx_id, &cmd))?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different refund payload".to_string(),
                    ));
                }
                let cached: PaymentRefund = serde_json::from_value(existing.response_body)
                    .map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached refund: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let tx = self
            .payment_repo
            .find_transaction_by_id(ctx.tenant_id, payment_tx_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Payment transaction not found".to_string()))?;

        if tx.status != PaymentTransactionStatus::Approved {
            return Err(AppError::Conflict(format!(
                "Only APPROVED payments can be refunded (current status: {})",
                tx.status.as_str()
            )));
        }

        let already_refunded = self
            .payment_repo
            .sum_approved_refunds_for_tx(ctx.tenant_id, tx.id)
            .await?;
        let remaining = tx.amount - already_refunded;
        if remaining <= 0 {
            return Err(AppError::Conflict(
                "Payment transaction has already been fully refunded".to_string(),
            ));
        }

        let refund_amount = cmd.amount.unwrap_or(remaining);
        if refund_amount <= 0 || refund_amount > remaining {
            return Err(AppError::validation(
                "Invalid refund amount",
                [ValidationErrorDetail::new(
                    "amount",
                    format!("Refund amount must be between 1 and {remaining}"),
                )],
            ));
        }

        let external_payment_id = tx.external_payment_id.clone().ok_or_else(|| {
            AppError::Conflict(
                "Payment transaction does not have an external_payment_id yet".to_string(),
            )
        })?;

        let adapter = self.gateways.resolve(tx.gateway_provider)?;
        let gw_cfg = self
            .gateway_repo
            .find_active_for_provider(ctx.tenant_id, tx.gateway_provider, None)
            .await?;
        let creds = match gw_cfg {
            Some(ref cfg) => GatewayCredentials::decrypt_from_config(
                cfg.environment,
                &cfg.credentials_encrypted,
                &self.cipher,
                self.default_mp_base_url.clone(),
            )?,
            None => GatewayCredentials {
                environment: GatewayEnvironment::Production,
                access_token: None,
                webhook_secret: None,
                api_base_url: self.default_mp_base_url.clone(),
                raw: serde_json::json!({}),
            },
        };

        let currency = CurrencyCode::parse(&tx.currency)?;
        let gw_res = adapter
            .refund_payment(
                &creds,
                RefundPaymentRequest {
                    external_payment_id,
                    amount_minor: if refund_amount == tx.amount && already_refunded == 0 {
                        None
                    } else {
                        Some(refund_amount)
                    },
                    currency,
                    reason: cmd.reason.clone(),
                    idempotency_key: idempotency_key.map(ToString::to_string),
                },
            )
            .await?;

        let refund_model = PaymentRefund {
            id: Uuid::new_v4(),
            tenant_id: ctx.tenant_id,
            payment_transaction_id: tx.id,
            external_refund_id: gw_res.external_refund_id,
            amount: refund_amount,
            currency: tx.currency.clone(),
            minor_unit_decimals: tx.minor_unit_decimals,
            reason: cmd.reason,
            status: gw_res.status,
            created_at: Utc::now(),
        };

        let created_refund = self
            .payment_repo
            .create_refund(ctx.tenant_id, &refund_model)
            .await?;

        if created_refund.status == RefundStatus::Approved {
            let new_refunded_total = already_refunded + created_refund.amount;
            if let Some(invoice) = self
                .invoice_repo
                .find_by_id(ctx.tenant_id, tx.invoice_id)
                .await?
            {
                let next_inv_status = if new_refunded_total >= invoice.amount_paid {
                    InvoiceStatus::Refunded
                } else {
                    InvoiceStatus::PartiallyRefunded
                };
                if invoice.status.can_transition_to(next_inv_status) {
                    let _ = self
                        .invoice_repo
                        .update_status(
                            ctx.tenant_id,
                            invoice.id,
                            next_inv_status,
                            invoice.amount_paid,
                            new_refunded_total,
                            invoice.paid_at,
                            invoice.voided_at,
                        )
                        .await?;
                }
            }
            if new_refunded_total >= tx.amount {
                let _ = self
                    .payment_repo
                    .update_transaction_status(
                        ctx.tenant_id,
                        tx.id,
                        None,
                        PaymentTransactionStatus::Refunded,
                        None,
                        None,
                        None,
                        &gw_res.raw_payload,
                        Some(Utc::now()),
                    )
                    .await?;
            }
        }

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&created_refund).map_err(|e| {
                AppError::InternalServerError(format!("Failed to serialize refund: {e}"))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(created_refund)
    }

    /// Processes an incoming public payment gateway webhook:
    /// 1. Parses event envelope and resolves tenant context via pre-RLS `resolve_billing_webhook_context`.
    /// 2. Loads tenant gateway config under RLS and verifies cryptographic signature (`x-signature` HMAC-SHA256).
    /// 3. Atomically deduplicates `(provider, provider_event_id)` in `gateway_webhook_events`.
    /// 4. Fetches authoritative payment state from provider (`get_payment`), updates `payment_transactions`
    ///    -> `invoices` -> `subscriptions` / `platform_subscriptions`, and optionally dispatches an outbound
    ///    notification webhook via `ikeda_core::webhooks::deliver_webhook`.
    pub async fn process_gateway_webhook(
        &self,
        provider: GatewayProvider,
        headers: &HeaderMap,
        raw_body: &[u8],
        query_tenant_id: Option<Uuid>,
        query_invoice_id: Option<Uuid>,
    ) -> Result<WebhookAckResponse, AppError> {
        self.process_gateway_webhook_with_query(
            provider,
            headers,
            raw_body,
            query_tenant_id,
            query_invoice_id,
            None,
        )
        .await
    }

    pub async fn process_gateway_webhook_with_query(
        &self,
        provider: GatewayProvider,
        headers: &HeaderMap,
        raw_body: &[u8],
        query_tenant_id: Option<Uuid>,
        query_invoice_id: Option<Uuid>,
        query_data_id: Option<&str>,
    ) -> Result<WebhookAckResponse, AppError> {
        let adapter = self.gateways.resolve(provider)?;

        // Initial parse (without secret) to extract IDs for tenant context resolution
        let preliminary =
            adapter.verify_and_parse_webhook_with_query(None, headers, raw_body, query_data_id)?;

        let resolved = self
            .webhook_repo
            .resolve_webhook_context(
                preliminary
                    .external_reference_invoice_id
                    .or(query_invoice_id),
                preliminary.external_payment_id.as_deref(),
                preliminary.external_subscription_id.as_deref(),
            )
            .await?
            .or_else(|| {
                // Checkout Pro webhooks do not carry `external_reference` in the body and
                // `external_payment_id` is not known until we fetch GET /v1/payments/{id}.
                // Fall back to `query_tenant_id` (from `notification_url`), verify HMAC FIRST,
                // deduplicate, and then validate authoritative `external_reference` against tenant.
                if let Some(tenant_id) = query_tenant_id {
                    return Some(ResolvedWebhookContext {
                        tenant_id,
                        invoice_id: query_invoice_id,
                        subscription_id: None,
                        platform_subscription_id: None,
                    });
                }

                // Recurring SaaS notifications (`subscription_authorized_payment` /
                // `subscription_preapproval`) may arrive on Mercado Pago's app-level webhook URL
                // without `?tenant_id=` before any `payment_transactions` row exists.
                let is_recurring_event = matches!(
                    preliminary.event_type.as_str(),
                    "subscription_authorized_payment"
                        | "authorized_payment"
                        | "subscription_preapproval"
                        | "preapproval"
                );
                if is_recurring_event {
                    return self.platform_collector_tenant_id.map(|collector_id| {
                        ResolvedWebhookContext {
                            tenant_id: collector_id,
                            invoice_id: query_invoice_id,
                            subscription_id: None,
                            platform_subscription_id: None,
                        }
                    });
                }

                None
            });

        let Some(context) = resolved else {
            // Record as IGNORED (deduplicated) so unknown/orphan events do not trigger retry storms
            let event = GatewayWebhookEvent {
                id: Uuid::new_v4(),
                tenant_id: None,
                provider,
                provider_event_id: preliminary.provider_event_id.clone(),
                event_type: preliminary.event_type,
                signature_valid: false,
                processing_status: WebhookProcessingStatus::Ignored,
                payload: preliminary.payload,
                error_message: Some("Could not resolve tenant context for webhook".to_string()),
                received_at: Utc::now(),
                processed_at: Some(Utc::now()),
            };
            let inserted = self.webhook_repo.try_insert_event(&event).await?;
            return Ok(WebhookAckResponse {
                status: "ignored".to_string(),
                deduplicated: inserted.is_none(),
                provider_event_id: preliminary.provider_event_id,
            });
        };

        // Resolve which tenant owns the gateway credentials (`collector_tenant_id`):
        // - For invoice webhooks, `context.tenant_id` is already the collector tenant.
        // - For recurring subscription webhooks (`platform_subscription_id` without `invoice_id`),
        //   `context.tenant_id` is the customer tenant; credentials live in `query_tenant_id` or
        //   `sub.metadata["collector_tenant_id"]` (fallback `platform_collector_tenant_id`).
        let collector_tenant_id =
            if context.invoice_id.is_none() && context.platform_subscription_id.is_some() {
                if let Some(qt) = query_tenant_id {
                    qt
                } else if let Some(ps_id) = context.platform_subscription_id {
                    match self
                        .platform_sub_repo
                        .find_by_id(context.tenant_id, ps_id)
                        .await?
                    {
                        Some(sub) => self
                            .resolve_collector_tenant_id(&sub)
                            .unwrap_or(context.tenant_id),
                        None => context.tenant_id,
                    }
                } else {
                    context.tenant_id
                }
            } else {
                context.tenant_id
            };

        // Resolve all active gateway configs for this provider (supports having SANDBOX and
        // PRODUCTION active simultaneously without mismatched webhook_secret 401s).
        let mut active_gateways: Vec<_> = self
            .gateway_repo
            .list(collector_tenant_id)
            .await?
            .into_iter()
            .filter(|g| g.is_active && g.provider == provider)
            .collect();
        if active_gateways.is_empty() {
            return Err(AppError::NotFound(format!(
                "Active gateway configuration for {} not found for tenant",
                provider.as_str()
            )));
        }
        // Prefer default gateway first for deterministic fallback when no secret is configured
        active_gateways.sort_by_key(|g| !g.is_default);

        // Enforce cryptographic signature verification strictly:
        // - If ANY active gateway for this provider has a `webhook_secret`, never allow fallback
        //   to an active gateway without a `webhook_secret` (prevents SANDBOX secretless bypass).
        // - In production (`APP_ENV=production|prod`), fail closed if no `webhook_secret` exists.
        let is_prod = std::env::var("APP_ENV").ok().is_some_and(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "production" | "prod"
            )
        });
        let candidate_list: Vec<GatewayCredentials> = active_gateways
            .into_iter()
            .map(|gw_cfg| {
                GatewayCredentials::decrypt_from_config(
                    gw_cfg.environment,
                    &gw_cfg.credentials_encrypted,
                    &self.cipher,
                    self.default_mp_base_url.clone(),
                )
            })
            .collect::<Result<Vec<_>, _>>()?;
        let any_secret_configured = candidate_list.iter().any(|c| c.webhook_secret.is_some());

        let mut verified_pair = None;
        let mut last_verify_err: Option<AppError> = None;
        for candidate_creds in candidate_list {
            if candidate_creds.webhook_secret.is_none() && (any_secret_configured || is_prod) {
                last_verify_err.get_or_insert_with(|| {
                    AppError::Unauthorized(
                        "Webhook signature verification requires a configured webhook_secret"
                            .to_string(),
                    )
                });
                continue;
            }
            match adapter.verify_and_parse_webhook_with_query(
                candidate_creds.webhook_secret.as_deref(),
                headers,
                raw_body,
                query_data_id,
            ) {
                Ok(parsed) => {
                    verified_pair = Some((candidate_creds, parsed));
                    break;
                }
                Err(err) => {
                    last_verify_err = Some(err);
                }
            }
        }

        let (creds, verified) = match verified_pair {
            Some(pair) => pair,
            None => {
                return Err(last_verify_err.unwrap_or_else(|| {
                    AppError::Unauthorized("Invalid webhook signature".to_string())
                }));
            }
        };

        // Atomic deduplication by (provider, provider_event_id)
        let event_id = Uuid::new_v4();
        let event = GatewayWebhookEvent {
            id: event_id,
            tenant_id: Some(collector_tenant_id),
            provider,
            provider_event_id: verified.provider_event_id.clone(),
            event_type: verified.event_type.clone(),
            signature_valid: verified.signature_valid,
            processing_status: WebhookProcessingStatus::Received,
            payload: verified.payload.clone(),
            error_message: None,
            received_at: Utc::now(),
            processed_at: None,
        };

        let Some(stored_event) = self.webhook_repo.try_insert_event(&event).await? else {
            return Ok(WebhookAckResponse {
                status: "already_processed".to_string(),
                deduplicated: true,
                provider_event_id: verified.provider_event_id,
            });
        };
        let stored_event_id = stored_event.id;

        let processing_res = self
            .apply_verified_webhook(
                collector_tenant_id,
                context.tenant_id,
                context.invoice_id,
                context.platform_subscription_id,
                provider,
                &creds,
                &verified,
            )
            .await;

        match processing_res {
            Ok(outbound_event) => {
                self.webhook_repo
                    .mark_event_status(
                        Some(collector_tenant_id),
                        stored_event_id,
                        WebhookProcessingStatus::Processed,
                        None,
                    )
                    .await?;

                if let (Some(url), Some(payload)) =
                    (self.outbound_webhook.url.as_deref(), outbound_event)
                {
                    let _ = deliver_webhook(url, &payload).await;
                }

                Ok(WebhookAckResponse {
                    status: "processed".to_string(),
                    deduplicated: false,
                    provider_event_id: verified.provider_event_id,
                })
            }
            Err(err) => {
                let _ = self
                    .webhook_repo
                    .mark_event_status(
                        Some(collector_tenant_id),
                        stored_event_id,
                        WebhookProcessingStatus::Failed,
                        Some(&err.to_string()),
                    )
                    .await;
                Err(err)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn apply_verified_webhook(
        &self,
        tenant_id: Uuid,
        resolved_subject_tenant_id: Uuid,
        resolved_invoice_id: Option<Uuid>,
        resolved_platform_sub_id: Option<Uuid>,
        provider: GatewayProvider,
        creds: &GatewayCredentials,
        parsed: &crate::domain::ports::ParsedGatewayWebhook,
    ) -> Result<Option<serde_json::Value>, AppError> {
        let adapter = self.gateways.resolve(provider)?;

        // Branch A: Recurring subscription lifecycle webhook (e.g. authorization / pause / cancel)
        if let Some(ext_sub_id) = parsed.external_subscription_id.as_deref() {
            return self
                .apply_recurring_subscription_webhook(
                    resolved_subject_tenant_id,
                    resolved_platform_sub_id,
                    provider,
                    adapter.as_ref(),
                    creds,
                    ext_sub_id,
                )
                .await;
        }

        // Branch B: Recurring authorized payment webhook (automated periodic charge)
        if parsed.event_type == "subscription_authorized_payment" {
            if let Some(auth_payment_id) = parsed.external_payment_id.as_deref() {
                return self
                    .apply_authorized_payment_webhook(
                        tenant_id,
                        provider,
                        adapter.as_ref(),
                        creds,
                        auth_payment_id,
                    )
                    .await;
            }
        }

        // Branch C: Standard invoice payment webhook
        let Some(ext_payment_id) = parsed.external_payment_id.as_deref() else {
            return Ok(None);
        };

        let provider_status = adapter.get_payment(creds, ext_payment_id).await?;

        let authoritative_invoice_id = provider_status
            .external_reference
            .as_deref()
            .and_then(|s| Uuid::parse_str(s).ok());

        // Reject tampered query hint if authoritative provider external_reference disagrees
        if let (Some(auth_id), Some(hint_id)) = (authoritative_invoice_id, resolved_invoice_id) {
            if auth_id != hint_id {
                return Err(AppError::Conflict(
                    "Webhook invoice_id hint does not match authoritative provider external_reference"
                        .to_string(),
                ));
            }
        }

        let invoice_id = authoritative_invoice_id
            .or(resolved_invoice_id)
            .ok_or_else(|| {
                AppError::NotFound("Could not resolve invoice_id for provider payment".to_string())
            })?;

        let invoice = self
            .invoice_repo
            .find_by_id(tenant_id, invoice_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        if invoice.tenant_id != tenant_id {
            return Err(AppError::Forbidden(
                "Invoice does not belong to webhook collector tenant".to_string(),
            ));
        }

        let existing_tx = match self
            .payment_repo
            .find_transaction_by_external_id(tenant_id, provider, ext_payment_id)
            .await?
        {
            Some(tx) => Some(tx),
            None => {
                self.payment_repo
                    .find_latest_transaction_for_invoice(tenant_id, invoice.id)
                    .await?
            }
        };

        let now = Utc::now();
        let updated_tx = if let Some(tx) = existing_tx {
            self.payment_repo
                .update_transaction_status(
                    tenant_id,
                    tx.id,
                    Some(&provider_status.external_payment_id),
                    provider_status.status,
                    provider_status.payment_method_type.as_deref(),
                    provider_status.failure_code.as_deref(),
                    provider_status.failure_message.as_deref(),
                    &provider_status.raw_payload,
                    Some(now),
                )
                .await?
        } else {
            let new_tx = PaymentTransaction {
                id: Uuid::new_v4(),
                tenant_id,
                invoice_id: invoice.id,
                gateway_provider: provider,
                external_payment_id: Some(provider_status.external_payment_id.clone()),
                external_preference_id: None,
                checkout_url: None,
                status: provider_status.status,
                amount: provider_status.amount_minor,
                currency: provider_status.currency.as_str().to_string(),
                minor_unit_decimals: provider_status.currency.minor_unit_decimals(),
                payment_method_type: provider_status.payment_method_type.clone(),
                failure_code: provider_status.failure_code.clone(),
                failure_message: provider_status.failure_message.clone(),
                raw_provider_payload: provider_status.raw_payload.clone(),
                processed_at: Some(now),
                created_at: now,
                updated_at: now,
            };
            self.payment_repo
                .create_transaction(tenant_id, &new_tx)
                .await?
        };

        if provider_status.status == PaymentTransactionStatus::Approved {
            if !provider_status
                .currency
                .as_str()
                .eq_ignore_ascii_case(&invoice.currency)
            {
                return Err(AppError::Conflict(format!(
                    "Provider payment currency '{}' does not match invoice currency '{}'",
                    provider_status.currency.as_str(),
                    invoice.currency
                )));
            }
            if provider_status.amount_minor < invoice.total_amount {
                return Err(AppError::Conflict(format!(
                    "Provider payment amount ({}) is less than invoice total ({})",
                    provider_status.amount_minor, invoice.total_amount
                )));
            }

            if invoice.status == InvoiceStatus::Open {
                let _ = self
                    .settle_paid_invoice(tenant_id, &invoice, provider_status.amount_minor)
                    .await?;
            } else if invoice.status == InvoiceStatus::Void {
                tracing::warn!(
                    tenant_id = %tenant_id,
                    invoice_id = %invoice.id,
                    external_payment_id = %provider_status.external_payment_id,
                    amount_minor = provider_status.amount_minor,
                    "Received APPROVED gateway payment for an already VOID invoice; manual review or refund may be required"
                );
            }
        }

        Ok(Some(serde_json::json!({
            "tenant_id": tenant_id,
            "invoice_id": invoice.id,
            "payment_transaction_id": updated_tx.id,
            "provider": provider.as_str(),
            "status": updated_tx.status.as_str(),
            "amount": updated_tx.amount,
            "currency": updated_tx.currency,
        })))
    }

    async fn void_other_open_platform_invoices(
        &self,
        collector_tenant_id: Uuid,
        platform_subscription_id: Uuid,
        exclude_invoice_id: Option<Uuid>,
    ) -> Result<(), AppError> {
        let existing = self
            .invoice_repo
            .list_platform_subscription_invoices(
                collector_tenant_id,
                Some(platform_subscription_id),
                50,
            )
            .await?;
        let voided_at = Utc::now();
        for inv in existing {
            if inv.status == InvoiceStatus::Open
                && exclude_invoice_id.is_none_or(|keep_id| inv.id != keep_id)
            {
                let _ = self
                    .invoice_repo
                    .update_status(
                        collector_tenant_id,
                        inv.id,
                        InvoiceStatus::Void,
                        inv.amount_paid,
                        inv.amount_refunded,
                        inv.paid_at,
                        Some(voided_at),
                    )
                    .await?;
            }
        }
        Ok(())
    }

    async fn settle_paid_invoice(
        &self,
        tenant_id: Uuid,
        invoice: &Invoice,
        amount_paid: i64,
    ) -> Result<(Invoice, Option<PlatformSubscription>), AppError> {
        let paid_at = Utc::now();
        let next = invoice.status.transition_to(InvoiceStatus::Paid)?;
        let paid_invoice = self
            .invoice_repo
            .update_status(
                tenant_id,
                invoice.id,
                next,
                amount_paid,
                invoice.amount_refunded,
                Some(paid_at),
                invoice.voided_at,
            )
            .await?;

        if let Some(sub_id) = invoice.subscription_id {
            let _ = self
                .sub_repo
                .update_status_from_payment(
                    tenant_id,
                    sub_id,
                    SubscriptionStatus::Active,
                    None,
                    None,
                )
                .await?;
        }

        let mut updated_platform_sub = None;
        if let Some(platform_sub_id) = invoice.platform_subscription_id {
            // Defense in depth: void any sibling OPEN invoices for this SaaS subscription
            // once one invoice has been paid (guards against concurrent checkouts).
            self.void_other_open_platform_invoices(
                tenant_id,
                platform_sub_id,
                Some(paid_invoice.id),
            )
            .await?;

            let target_tenant_id = invoice
                .metadata
                .get("platform_subscription_tenant_id")
                .and_then(|v| v.as_str())
                .and_then(|s| Uuid::parse_str(s).ok())
                .unwrap_or(tenant_id);

            if let Some(existing_sub) = self
                .platform_sub_repo
                .find_by_id(target_tenant_id, platform_sub_id)
                .await?
            {
                if existing_sub.status != PlatformSubscriptionStatus::Canceled {
                    let previous_status = existing_sub.status;
                    // Preserve remaining paid days if tenant pays ahead of current_period_end
                    let base_date = std::cmp::max(existing_sub.current_period_end, paid_at);
                    let new_period_end = advance_billing_period(
                        base_date,
                        existing_sub.billing_interval,
                        existing_sub.interval_count,
                    );

                    if let Some(updated) = self
                        .platform_sub_repo
                        .activate_and_extend_from_payment(
                            target_tenant_id,
                            platform_sub_id,
                            new_period_end,
                        )
                        .await?
                    {
                        if matches!(
                            previous_status,
                            PlatformSubscriptionStatus::Suspended
                                | PlatformSubscriptionStatus::PastDue
                                | PlatformSubscriptionStatus::Trialing
                        ) {
                            self.platform_webhook_uc
                                .dispatch_subscription_status_event(
                                    &updated,
                                    Some(previous_status),
                                    "platform.subscription.reactivated",
                                )
                                .await;
                        }
                        updated_platform_sub = Some(updated);
                    }
                }
            }
        }

        Ok((paid_invoice, updated_platform_sub))
    }

    async fn apply_recurring_subscription_webhook(
        &self,
        resolved_subject_tenant_id: Uuid,
        resolved_platform_sub_id: Option<Uuid>,
        provider: GatewayProvider,
        adapter: &dyn crate::domain::ports::PaymentGatewayPort,
        creds: &GatewayCredentials,
        ext_sub_id: &str,
    ) -> Result<Option<serde_json::Value>, AppError> {
        let provider_sub = adapter
            .get_recurring_subscription(creds, ext_sub_id)
            .await?;

        let ref_sub_id = provider_sub
            .external_reference
            .as_deref()
            .and_then(|s| Uuid::parse_str(s).ok());

        // Strict correspondence check between resolved subscription and provider external_reference
        if let (Some(resolved_id), Some(ref_id)) = (resolved_platform_sub_id, ref_sub_id) {
            if resolved_id != ref_id {
                return Err(AppError::Conflict(
                    "Recurring webhook external_reference does not match linked platform subscription"
                        .to_string(),
                ));
            }
        }

        let target_sub_id = resolved_platform_sub_id.or(ref_sub_id).ok_or_else(|| {
            AppError::NotFound(
                "Could not resolve platform subscription for recurring webhook".to_string(),
            )
        })?;

        let existing_sub = if let Some(found) = self
            .platform_sub_repo
            .find_by_id(resolved_subject_tenant_id, target_sub_id)
            .await?
        {
            found
        } else {
            self.platform_sub_repo
                .list_all()
                .await?
                .into_iter()
                .find(|s| s.id == target_sub_id)
                .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?
        };

        // Validate external_subscription_id correspondence if already linked
        if let Some(ref linked_ext_id) = existing_sub.external_subscription_id {
            if linked_ext_id != &provider_sub.external_subscription_id {
                return Err(AppError::Conflict(
                    "Recurring webhook external_subscription_id does not match platform subscription"
                        .to_string(),
                ));
            }
        }

        let previous_status = existing_sub.status;
        let normalized = provider_sub.status.as_str();

        let updated_sub = match normalized {
            "authorized" => {
                let updated = self
                    .platform_sub_repo
                    .update_recurring_state(
                        existing_sub.tenant_id,
                        existing_sub.id,
                        provider,
                        PlatformBillingMode::AutoRecurring,
                        Some(&provider_sub.external_subscription_id),
                        Some("authorized"),
                        Some(PlatformSubscriptionStatus::Active),
                        true,
                    )
                    .await?
                    .unwrap_or(existing_sub);
                if matches!(
                    previous_status,
                    PlatformSubscriptionStatus::Suspended
                        | PlatformSubscriptionStatus::PastDue
                        | PlatformSubscriptionStatus::Trialing
                ) {
                    self.platform_webhook_uc
                        .dispatch_subscription_status_event(
                            &updated,
                            Some(previous_status),
                            "platform.subscription.reactivated",
                        )
                        .await;
                }
                updated
            }
            "paused" => {
                let updated = self
                    .platform_sub_repo
                    .mark_past_due_from_payment(
                        existing_sub.tenant_id,
                        existing_sub.id,
                        Utc::now() + Duration::days(3),
                        Some("paused"),
                    )
                    .await?
                    .unwrap_or(existing_sub);
                if previous_status != PlatformSubscriptionStatus::PastDue {
                    self.platform_webhook_uc
                        .dispatch_subscription_status_event(
                            &updated,
                            Some(previous_status),
                            "platform.subscription.past_due",
                        )
                        .await;
                }
                updated
            }
            "cancelled" | "canceled" => {
                // Non-destructive: revert to INVOICE mode preserving paid period & status
                self.platform_sub_repo
                    .update_recurring_state(
                        existing_sub.tenant_id,
                        existing_sub.id,
                        provider,
                        PlatformBillingMode::Invoice,
                        None,
                        Some("cancelled"),
                        None,
                        false,
                    )
                    .await?
                    .unwrap_or(existing_sub)
            }
            other => self
                .platform_sub_repo
                .update_recurring_state(
                    existing_sub.tenant_id,
                    existing_sub.id,
                    provider,
                    existing_sub.billing_mode,
                    Some(&provider_sub.external_subscription_id),
                    Some(other),
                    None,
                    false,
                )
                .await?
                .unwrap_or(existing_sub),
        };

        Ok(Some(serde_json::json!({
            "tenant_id": updated_sub.tenant_id,
            "platform_subscription_id": updated_sub.id,
            "provider": provider.as_str(),
            "billing_mode": updated_sub.billing_mode.as_str(),
            "external_subscription_status": updated_sub.external_subscription_status,
            "status": updated_sub.status.as_str(),
        })))
    }

    async fn apply_authorized_payment_webhook(
        &self,
        collector_tenant_id: Uuid,
        provider: GatewayProvider,
        adapter: &dyn crate::domain::ports::PaymentGatewayPort,
        creds: &GatewayCredentials,
        auth_payment_id: &str,
    ) -> Result<Option<serde_json::Value>, AppError> {
        let auth_pay = adapter
            .get_authorized_payment(creds, auth_payment_id)
            .await?;

        // Resolve platform_subscription from external_subscription_id or external_reference
        let resolved_by_ext = if let Some(ref ext_sub_id) = auth_pay.external_subscription_id {
            self.webhook_repo
                .resolve_webhook_context(None, None, Some(ext_sub_id))
                .await?
        } else {
            None
        };

        let ref_sub_id = auth_pay
            .external_reference
            .as_deref()
            .and_then(|s| Uuid::parse_str(s).ok());

        if let (Some(ref resolved), Some(ref_id)) = (&resolved_by_ext, ref_sub_id) {
            if let Some(ps_id) = resolved.platform_subscription_id {
                if ps_id != ref_id {
                    return Err(AppError::Conflict(
                        "Authorized payment external_reference does not match linked subscription"
                            .to_string(),
                    ));
                }
            }
        }

        let existing_sub = if let Some(resolved) = resolved_by_ext {
            if let Some(ps_id) = resolved.platform_subscription_id {
                self.platform_sub_repo
                    .find_by_id(resolved.tenant_id, ps_id)
                    .await?
            } else {
                None
            }
        } else {
            None
        };

        let existing_sub = match existing_sub {
            Some(s) => s,
            None => {
                let target_id = ref_sub_id.ok_or_else(|| {
                    AppError::NotFound(
                        "Could not resolve platform subscription for authorized payment"
                            .to_string(),
                    )
                })?;
                self.platform_sub_repo
                    .list_all()
                    .await?
                    .into_iter()
                    .find(|s| s.id == target_id)
                    .ok_or_else(|| {
                        AppError::NotFound("Platform subscription not found".to_string())
                    })?
            }
        };

        // Strict correspondence check on external_subscription_id when linked
        if let (Some(ref linked), Some(ref incoming)) = (
            &existing_sub.external_subscription_id,
            &auth_pay.external_subscription_id,
        ) {
            if linked != incoming {
                return Err(AppError::Conflict(
                    "Authorized payment external_subscription_id does not match platform subscription"
                        .to_string(),
                ));
            }
        }

        let now = Utc::now();
        let previous_status = existing_sub.status;

        match auth_pay.status {
            PaymentTransactionStatus::Approved => {
                // Create immutable PAID invoice + APPROVED payment_transaction in collector tenant
                let item_input = InvoiceItemInput {
                    source_item_id: None,
                    source_variant_id: None,
                    applied_offer_id: None,
                    description_snapshot: format!(
                        "Cobro recurrente SaaS {} ({})",
                        existing_sub.plan_name, existing_sub.plan_code
                    ),
                    sku_snapshot: Some(existing_sub.plan_code.clone()),
                    quantity: 1,
                    unit_price_snapshot: auth_pay.amount_minor,
                    discount_amount_snapshot: 0,
                    tax_rate_bps: existing_sub.tax_rate_bps,
                    tax_included: existing_sub.tax_included,
                    currency: Some(auth_pay.currency.as_str().to_string()),
                    metadata: Some(serde_json::json!({
                        "platform_subscription_id": existing_sub.id,
                        "platform_subscription_tenant_id": existing_sub.tenant_id,
                        "billing_mode": "AUTO_RECURRING",
                    })),
                };

                let totals = calculate_invoice_totals(
                    auth_pay.currency.as_str(),
                    std::slice::from_ref(&item_input),
                )?;
                let invoice_id = Uuid::new_v4();
                let breakdown = totals.line_breakdowns.first().ok_or_else(|| {
                    AppError::InternalServerError(
                        "Missing calculated invoice line breakdown".to_string(),
                    )
                })?;

                let invoice_item = InvoiceItem {
                    id: Uuid::new_v4(),
                    tenant_id: collector_tenant_id,
                    invoice_id,
                    source_item_id: None,
                    source_variant_id: None,
                    applied_offer_id: None,
                    description_snapshot: item_input.description_snapshot.clone(),
                    sku_snapshot: item_input.sku_snapshot.clone(),
                    quantity: 1,
                    unit_price_snapshot: auth_pay.amount_minor,
                    discount_amount_snapshot: 0,
                    tax_rate_bps: existing_sub.tax_rate_bps,
                    tax_included: existing_sub.tax_included,
                    line_subtotal: breakdown.net_amount,
                    line_tax: breakdown.tax_amount,
                    line_total: breakdown.gross_amount,
                    metadata: item_input.metadata.unwrap_or_else(|| serde_json::json!({})),
                    created_at: now,
                };

                let invoice_model = Invoice {
                    id: invoice_id,
                    tenant_id: collector_tenant_id,
                    invoice_number: generate_invoice_number(now, invoice_id),
                    client_id: None,
                    subscription_id: None,
                    platform_subscription_id: Some(existing_sub.id),
                    booking_id: None,
                    status: InvoiceStatus::Paid,
                    currency: totals.currency.as_str().to_string(),
                    minor_unit_decimals: totals.minor_unit_decimals,
                    subtotal: totals.subtotal,
                    discount_total: totals.discount_total,
                    tax_total: totals.tax_total,
                    total_amount: totals.total_amount,
                    amount_paid: auth_pay.amount_minor,
                    amount_refunded: 0,
                    due_at: Some(existing_sub.current_period_end),
                    paid_at: Some(now),
                    voided_at: None,
                    notes: Some("Cobro recurrente automático aprobado".to_string()),
                    metadata: serde_json::json!({
                        "platform_subscription_tenant_id": existing_sub.tenant_id,
                        "platform_subscription_id": existing_sub.id,
                        "billing_mode": "AUTO_RECURRING",
                        "external_payment_id": auth_pay.external_payment_id,
                    }),
                    items: vec![invoice_item],
                    created_at: now,
                    updated_at: now,
                    deleted_at: None,
                };

                let created_inv = self
                    .invoice_repo
                    .create(collector_tenant_id, &invoice_model)
                    .await?;

                // Supersede any stale OPEN SaaS invoices for this subscription so MyPlanView
                // does not offer a duplicate "Pagar ahora" button after recurring auto-charge.
                self.void_other_open_platform_invoices(
                    collector_tenant_id,
                    existing_sub.id,
                    Some(created_inv.id),
                )
                .await?;

                let tx_model = PaymentTransaction {
                    id: Uuid::new_v4(),
                    tenant_id: collector_tenant_id,
                    invoice_id: created_inv.id,
                    gateway_provider: provider,
                    external_payment_id: Some(auth_pay.external_payment_id.clone()),
                    external_preference_id: None,
                    checkout_url: None,
                    status: PaymentTransactionStatus::Approved,
                    amount: auth_pay.amount_minor,
                    currency: auth_pay.currency.as_str().to_string(),
                    minor_unit_decimals: auth_pay.currency.minor_unit_decimals(),
                    payment_method_type: auth_pay.payment_method_type.clone(),
                    failure_code: None,
                    failure_message: None,
                    raw_provider_payload: auth_pay.raw_payload.clone(),
                    processed_at: Some(now),
                    created_at: now,
                    updated_at: now,
                };
                let _ = self
                    .payment_repo
                    .create_transaction(collector_tenant_id, &tx_model)
                    .await?;

                let base_date = std::cmp::max(existing_sub.current_period_end, now);
                let new_period_end = advance_billing_period(
                    base_date,
                    existing_sub.billing_interval,
                    existing_sub.interval_count,
                );

                if let Some(updated) = self
                    .platform_sub_repo
                    .activate_and_extend_from_payment(
                        existing_sub.tenant_id,
                        existing_sub.id,
                        new_period_end,
                    )
                    .await?
                {
                    if matches!(
                        previous_status,
                        PlatformSubscriptionStatus::Suspended
                            | PlatformSubscriptionStatus::PastDue
                            | PlatformSubscriptionStatus::Trialing
                    ) {
                        self.platform_webhook_uc
                            .dispatch_subscription_status_event(
                                &updated,
                                Some(previous_status),
                                "platform.subscription.reactivated",
                            )
                            .await;
                    }
                }

                Ok(Some(serde_json::json!({
                    "tenant_id": existing_sub.tenant_id,
                    "platform_subscription_id": existing_sub.id,
                    "invoice_id": created_inv.id,
                    "provider": provider.as_str(),
                    "status": "APPROVED",
                    "amount": auth_pay.amount_minor,
                    "currency": auth_pay.currency.as_str(),
                })))
            }
            PaymentTransactionStatus::Rejected | PaymentTransactionStatus::Canceled => {
                let updated = self
                    .platform_sub_repo
                    .mark_past_due_from_payment(
                        existing_sub.tenant_id,
                        existing_sub.id,
                        now + Duration::days(3),
                        None,
                    )
                    .await?
                    .unwrap_or(existing_sub);

                if previous_status != PlatformSubscriptionStatus::PastDue {
                    self.platform_webhook_uc
                        .dispatch_subscription_status_event(
                            &updated,
                            Some(previous_status),
                            "platform.subscription.past_due",
                        )
                        .await;
                }

                Ok(Some(serde_json::json!({
                    "tenant_id": updated.tenant_id,
                    "platform_subscription_id": updated.id,
                    "provider": provider.as_str(),
                    "status": auth_pay.status.as_str(),
                    "subscription_status": updated.status.as_str(),
                })))
            }
            _ => Ok(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::models::{
        BillingInterval, IdempotencyRecord, PaymentGatewayConfig, PlatformBillingWebhook,
        ResolvedWebhookContext, Subscription,
    };
    use crate::domain::ports::{
        CheckoutSessionResult, CreateProviderSubscriptionRequest, ParsedGatewayWebhook,
        PaymentGatewayPort, ProviderAuthorizedPayment, ProviderPaymentStatus, ProviderRefundResult,
        ProviderSubscriptionResult, ProviderSubscriptionStatus,
    };
    use crate::domain::repositories::PlatformBillingWebhookRepository;
    use crate::infrastructure::ManualGatewayAdapter;
    use async_trait::async_trait;
    use chrono::{DateTime, Utc};
    use ikeda_core::criteria::Criteria;
    use std::collections::HashMap;
    use std::str::FromStr;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemStore {
        gateways: Vec<PaymentGatewayConfig>,
        invoices: HashMap<(Uuid, Uuid), Invoice>,
        txs: HashMap<(Uuid, Uuid), PaymentTransaction>,
        platform_subs: HashMap<(Uuid, Uuid), PlatformSubscription>,
        idempotency: HashMap<(Uuid, String), IdempotencyRecord>,
        webhook_events: HashMap<(GatewayProvider, String), GatewayWebhookEvent>,
        platform_webhooks: Vec<PlatformBillingWebhook>,
    }

    #[derive(Clone, Default)]
    struct MemRepos {
        store: Arc<Mutex<MemStore>>,
    }

    #[async_trait]
    impl GatewayConfigRepository for MemRepos {
        async fn create(
            &self,
            _tenant_id: Uuid,
            config: &PaymentGatewayConfig,
        ) -> Result<PaymentGatewayConfig, AppError> {
            self.store.lock().unwrap().gateways.push(config.clone());
            Ok(config.clone())
        }
        async fn list(&self, tenant_id: Uuid) -> Result<Vec<PaymentGatewayConfig>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .gateways
                .iter()
                .filter(|g| g.tenant_id == tenant_id && g.deleted_at.is_none())
                .cloned()
                .collect())
        }
        async fn find_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .gateways
                .iter()
                .find(|g| g.tenant_id == tenant_id && g.id == id)
                .cloned())
        }
        async fn find_active_for_provider(
            &self,
            tenant_id: Uuid,
            provider: GatewayProvider,
            environment: Option<GatewayEnvironment>,
        ) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .gateways
                .iter()
                .find(|g| {
                    g.tenant_id == tenant_id
                        && g.provider == provider
                        && g.is_active
                        && environment.is_none_or(|e| g.environment == e)
                })
                .cloned())
        }
        async fn find_default(
            &self,
            tenant_id: Uuid,
        ) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .gateways
                .iter()
                .find(|g| g.tenant_id == tenant_id && g.is_active && g.is_default)
                .cloned())
        }
        async fn update(
            &self,
            _tenant_id: Uuid,
            config: &PaymentGatewayConfig,
        ) -> Result<PaymentGatewayConfig, AppError> {
            Ok(config.clone())
        }
        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    #[async_trait]
    impl SubscriptionRepository for MemRepos {
        async fn create(&self, _t: Uuid, s: &Subscription) -> Result<Subscription, AppError> {
            Ok(s.clone())
        }
        async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<Subscription>, AppError> {
            Ok(None)
        }
        async fn search(
            &self,
            _t: Uuid,
            _c: &Criteria,
        ) -> Result<(Vec<Subscription>, u64), AppError> {
            Ok((vec![], 0))
        }
        async fn update(&self, _t: Uuid, s: &Subscription) -> Result<Subscription, AppError> {
            Ok(s.clone())
        }
        async fn find_due_for_processing(
            &self,
            _t: Uuid,
            _n: DateTime<Utc>,
        ) -> Result<Vec<Subscription>, AppError> {
            Ok(vec![])
        }
        async fn find_expiring_soon(
            &self,
            _t: Uuid,
            _n: DateTime<Utc>,
            _c: DateTime<Utc>,
        ) -> Result<Vec<Subscription>, AppError> {
            Ok(vec![])
        }
        async fn update_status_from_payment(
            &self,
            _t: Uuid,
            _id: Uuid,
            _st: SubscriptionStatus,
            _ps: Option<DateTime<Utc>>,
            _pe: Option<DateTime<Utc>>,
        ) -> Result<Option<Subscription>, AppError> {
            Ok(None)
        }
    }

    #[async_trait]
    impl PlatformSubscriptionRepository for MemRepos {
        async fn create(
            &self,
            tenant_id: Uuid,
            sub: &PlatformSubscription,
        ) -> Result<PlatformSubscription, AppError> {
            self.store
                .lock()
                .unwrap()
                .platform_subs
                .insert((tenant_id, sub.id), sub.clone());
            Ok(sub.clone())
        }
        async fn find_current(
            &self,
            tenant_id: Uuid,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .platform_subs
                .iter()
                .find(|((tid, _), _)| *tid == tenant_id)
                .map(|(_, v)| v.clone()))
        }
        async fn find_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .platform_subs
                .get(&(tenant_id, id))
                .cloned())
        }
        async fn update(
            &self,
            tenant_id: Uuid,
            sub: &PlatformSubscription,
        ) -> Result<PlatformSubscription, AppError> {
            self.store
                .lock()
                .unwrap()
                .platform_subs
                .insert((tenant_id, sub.id), sub.clone());
            Ok(sub.clone())
        }
        async fn update_status(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            status: PlatformSubscriptionStatus,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            let mut guard = self.store.lock().unwrap();
            if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
                sub.status = status;
                return Ok(Some(sub.clone()));
            }
            Ok(None)
        }
        async fn activate_and_extend_from_payment(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            new_period_end: DateTime<Utc>,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            let mut guard = self.store.lock().unwrap();
            if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
                sub.status = PlatformSubscriptionStatus::Active;
                sub.current_period_end = new_period_end;
                sub.grace_period_ends_at = None;
                sub.updated_at = Utc::now();
                return Ok(Some(sub.clone()));
            }
            Ok(None)
        }
        async fn list_all(&self) -> Result<Vec<PlatformSubscription>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .platform_subs
                .values()
                .cloned()
                .collect())
        }
        async fn update_recurring_state(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            gateway_provider: GatewayProvider,
            billing_mode: PlatformBillingMode,
            external_subscription_id: Option<&str>,
            external_subscription_status: Option<&str>,
            next_status: Option<PlatformSubscriptionStatus>,
            clear_grace_period: bool,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            let mut guard = self.store.lock().unwrap();
            if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
                sub.gateway_provider = gateway_provider;
                sub.billing_mode = billing_mode;
                if let Some(ext) = external_subscription_id {
                    sub.external_subscription_id = Some(ext.to_string());
                }
                sub.external_subscription_status =
                    external_subscription_status.map(ToString::to_string);
                if let Some(st) = next_status {
                    sub.status = st;
                }
                if clear_grace_period {
                    sub.grace_period_ends_at = None;
                }
                sub.updated_at = Utc::now();
                return Ok(Some(sub.clone()));
            }
            Ok(None)
        }
        async fn mark_past_due_from_payment(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            grace_period_ends_at: DateTime<Utc>,
            external_subscription_status: Option<&str>,
        ) -> Result<Option<PlatformSubscription>, AppError> {
            let mut guard = self.store.lock().unwrap();
            if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
                sub.status = PlatformSubscriptionStatus::PastDue;
                if sub.grace_period_ends_at.is_none() {
                    sub.grace_period_ends_at = Some(grace_period_ends_at);
                }
                if let Some(ext_st) = external_subscription_status {
                    sub.external_subscription_status = Some(ext_st.to_string());
                }
                sub.updated_at = Utc::now();
                return Ok(Some(sub.clone()));
            }
            Ok(None)
        }
    }

    #[async_trait]
    impl InvoiceRepository for MemRepos {
        async fn create(&self, tenant_id: Uuid, invoice: &Invoice) -> Result<Invoice, AppError> {
            self.store
                .lock()
                .unwrap()
                .invoices
                .insert((tenant_id, invoice.id), invoice.clone());
            Ok(invoice.clone())
        }
        async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Invoice>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .invoices
                .get(&(tenant_id, id))
                .cloned())
        }
        async fn search(&self, _t: Uuid, _c: &Criteria) -> Result<(Vec<Invoice>, u64), AppError> {
            Ok((vec![], 0))
        }
        async fn update_status(
            &self,
            tenant_id: Uuid,
            invoice_id: Uuid,
            status: InvoiceStatus,
            amount_paid: i64,
            amount_refunded: i64,
            paid_at: Option<DateTime<Utc>>,
            voided_at: Option<DateTime<Utc>>,
        ) -> Result<Invoice, AppError> {
            let mut guard = self.store.lock().unwrap();
            let inv = guard
                .invoices
                .get_mut(&(tenant_id, invoice_id))
                .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;
            inv.status = status;
            inv.amount_paid = amount_paid;
            inv.amount_refunded = amount_refunded;
            inv.paid_at = paid_at;
            inv.voided_at = voided_at;
            Ok(inv.clone())
        }
        async fn update_metadata(
            &self,
            tenant_id: Uuid,
            invoice_id: Uuid,
            metadata: &serde_json::Value,
        ) -> Result<Invoice, AppError> {
            let mut guard = self.store.lock().unwrap();
            let inv = guard
                .invoices
                .get_mut(&(tenant_id, invoice_id))
                .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;
            inv.metadata = metadata.clone();
            Ok(inv.clone())
        }
        async fn list_platform_subscription_invoices(
            &self,
            collector_tenant_id: Uuid,
            platform_subscription_id: Option<Uuid>,
            limit: i64,
        ) -> Result<Vec<Invoice>, AppError> {
            let mut list: Vec<Invoice> = self
                .store
                .lock()
                .unwrap()
                .invoices
                .values()
                .filter(|inv| {
                    inv.tenant_id == collector_tenant_id
                        && inv.deleted_at.is_none()
                        && match platform_subscription_id {
                            Some(sid) => inv.platform_subscription_id == Some(sid),
                            None => inv.platform_subscription_id.is_some(),
                        }
                })
                .cloned()
                .collect();
            list.sort_by_key(|b| std::cmp::Reverse(b.created_at));
            list.truncate(usize::try_from(limit.max(0)).unwrap_or(50));
            Ok(list)
        }
    }

    #[async_trait]
    impl PaymentRepository for MemRepos {
        async fn create_transaction(
            &self,
            tenant_id: Uuid,
            tx: &PaymentTransaction,
        ) -> Result<PaymentTransaction, AppError> {
            self.store
                .lock()
                .unwrap()
                .txs
                .insert((tenant_id, tx.id), tx.clone());
            Ok(tx.clone())
        }
        async fn find_transaction_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<PaymentTransaction>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .txs
                .get(&(tenant_id, id))
                .cloned())
        }
        async fn find_latest_transaction_for_invoice(
            &self,
            tenant_id: Uuid,
            invoice_id: Uuid,
        ) -> Result<Option<PaymentTransaction>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .txs
                .values()
                .find(|t| t.tenant_id == tenant_id && t.invoice_id == invoice_id)
                .cloned())
        }
        async fn find_transaction_by_external_id(
            &self,
            tenant_id: Uuid,
            provider: GatewayProvider,
            external_payment_id: &str,
        ) -> Result<Option<PaymentTransaction>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .txs
                .values()
                .find(|t| {
                    t.tenant_id == tenant_id
                        && t.gateway_provider == provider
                        && t.external_payment_id.as_deref() == Some(external_payment_id)
                })
                .cloned())
        }
        async fn update_transaction_status(
            &self,
            tenant_id: Uuid,
            tx_id: Uuid,
            external_payment_id: Option<&str>,
            status: PaymentTransactionStatus,
            payment_method_type: Option<&str>,
            failure_code: Option<&str>,
            failure_message: Option<&str>,
            raw_payload: &serde_json::Value,
            processed_at: Option<DateTime<Utc>>,
        ) -> Result<PaymentTransaction, AppError> {
            let mut guard = self.store.lock().unwrap();
            let tx = guard
                .txs
                .get_mut(&(tenant_id, tx_id))
                .ok_or_else(|| AppError::NotFound("Tx not found".to_string()))?;
            if let Some(ext) = external_payment_id {
                tx.external_payment_id = Some(ext.to_string());
            }
            tx.status = status;
            if let Some(pm) = payment_method_type {
                tx.payment_method_type = Some(pm.to_string());
            }
            tx.failure_code = failure_code.map(ToString::to_string);
            tx.failure_message = failure_message.map(ToString::to_string);
            tx.raw_provider_payload = raw_payload.clone();
            tx.processed_at = processed_at;
            Ok(tx.clone())
        }
        async fn create_refund(
            &self,
            _t: Uuid,
            r: &PaymentRefund,
        ) -> Result<PaymentRefund, AppError> {
            Ok(r.clone())
        }
        async fn sum_approved_refunds_for_tx(&self, _t: Uuid, _id: Uuid) -> Result<i64, AppError> {
            Ok(0)
        }
    }

    #[async_trait]
    impl WebhookEventRepository for MemRepos {
        async fn resolve_webhook_context(
            &self,
            invoice_id: Option<Uuid>,
            external_payment_id: Option<&str>,
            external_subscription_id: Option<&str>,
        ) -> Result<Option<ResolvedWebhookContext>, AppError> {
            let guard = self.store.lock().unwrap();
            if let Some(iid) = invoice_id {
                if let Some(inv) = guard.invoices.values().find(|i| i.id == iid) {
                    return Ok(Some(ResolvedWebhookContext {
                        tenant_id: inv.tenant_id,
                        invoice_id: Some(inv.id),
                        subscription_id: inv.subscription_id,
                        platform_subscription_id: inv.platform_subscription_id,
                    }));
                }
            }
            if let Some(ext) = external_payment_id {
                if let Some(tx) = guard
                    .txs
                    .values()
                    .find(|t| t.external_payment_id.as_deref() == Some(ext))
                {
                    if let Some(inv) = guard.invoices.get(&(tx.tenant_id, tx.invoice_id)) {
                        return Ok(Some(ResolvedWebhookContext {
                            tenant_id: inv.tenant_id,
                            invoice_id: Some(inv.id),
                            subscription_id: inv.subscription_id,
                            platform_subscription_id: inv.platform_subscription_id,
                        }));
                    }
                }
            }
            if let Some(ext_sub) = external_subscription_id {
                if let Some(ps) = guard
                    .platform_subs
                    .values()
                    .find(|s| s.external_subscription_id.as_deref() == Some(ext_sub))
                {
                    return Ok(Some(ResolvedWebhookContext {
                        tenant_id: ps.tenant_id,
                        invoice_id: None,
                        subscription_id: None,
                        platform_subscription_id: Some(ps.id),
                    }));
                }
            }
            Ok(None)
        }
        async fn try_insert_event(
            &self,
            event: &GatewayWebhookEvent,
        ) -> Result<Option<GatewayWebhookEvent>, AppError> {
            let mut guard = self.store.lock().unwrap();
            let key = (event.provider, event.provider_event_id.clone());
            if guard.webhook_events.contains_key(&key) {
                return Ok(None);
            }
            guard.webhook_events.insert(key, event.clone());
            Ok(Some(event.clone()))
        }
        async fn mark_event_status(
            &self,
            _t: Option<Uuid>,
            _id: Uuid,
            _s: WebhookProcessingStatus,
            _err: Option<&str>,
        ) -> Result<(), AppError> {
            Ok(())
        }
    }

    #[async_trait]
    impl IdempotencyRepository for MemRepos {
        async fn find(
            &self,
            tenant_id: Uuid,
            idempotency_key: &str,
        ) -> Result<Option<IdempotencyRecord>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .idempotency
                .get(&(tenant_id, idempotency_key.to_string()))
                .cloned())
        }
        async fn save(
            &self,
            tenant_id: Uuid,
            idempotency_key: &str,
            request_hash: &str,
            response_status: i16,
            response_body: &serde_json::Value,
            expires_at: DateTime<Utc>,
        ) -> Result<(), AppError> {
            self.store.lock().unwrap().idempotency.insert(
                (tenant_id, idempotency_key.to_string()),
                IdempotencyRecord {
                    id: Uuid::new_v4(),
                    tenant_id,
                    idempotency_key: idempotency_key.to_string(),
                    request_hash: request_hash.to_string(),
                    response_status,
                    response_body: response_body.clone(),
                    created_at: Utc::now(),
                    expires_at,
                },
            );
            Ok(())
        }
    }

    #[async_trait]
    impl PlatformBillingWebhookRepository for MemRepos {
        async fn list(&self, tenant_id: Uuid) -> Result<Vec<PlatformBillingWebhook>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .platform_webhooks
                .iter()
                .filter(|w| w.tenant_id == tenant_id)
                .cloned()
                .collect())
        }
        async fn list_active_for_event(
            &self,
            tenant_id: Uuid,
            event: &str,
        ) -> Result<Vec<PlatformBillingWebhook>, AppError> {
            Ok(self
                .store
                .lock()
                .unwrap()
                .platform_webhooks
                .iter()
                .filter(|w| {
                    w.tenant_id == tenant_id && w.is_active && w.events.iter().any(|e| e == event)
                })
                .cloned()
                .collect())
        }
        async fn find_by_id(
            &self,
            _t: Uuid,
            _id: Uuid,
        ) -> Result<Option<PlatformBillingWebhook>, AppError> {
            Ok(None)
        }
        async fn create(
            &self,
            _t: Uuid,
            hook: &PlatformBillingWebhook,
        ) -> Result<PlatformBillingWebhook, AppError> {
            self.store
                .lock()
                .unwrap()
                .platform_webhooks
                .push(hook.clone());
            Ok(hook.clone())
        }
        async fn update(
            &self,
            _t: Uuid,
            hook: &PlatformBillingWebhook,
        ) -> Result<PlatformBillingWebhook, AppError> {
            Ok(hook.clone())
        }
        async fn record_delivery(
            &self,
            _t: Uuid,
            _id: Uuid,
            _code: i16,
            _err: Option<&str>,
        ) -> Result<(), AppError> {
            Ok(())
        }
        async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    struct StubExternalGateway {
        provider: GatewayProvider,
    }

    #[async_trait]
    impl PaymentGatewayPort for StubExternalGateway {
        fn provider(&self) -> GatewayProvider {
            self.provider
        }
        fn supports_recurring(&self) -> bool {
            true
        }
        async fn create_checkout(
            &self,
            _config: &GatewayCredentials,
            req: CreateCheckoutRequest,
        ) -> Result<CheckoutSessionResult, AppError> {
            Ok(CheckoutSessionResult {
                external_preference_id: Some(format!("pref_{}", req.invoice_id.simple())),
                external_payment_id: None,
                checkout_url: Some(format!(
                    "https://checkout.example.test/pay/{}",
                    req.invoice_id
                )),
                status: PaymentTransactionStatus::Pending,
                payment_method_type: None,
                raw_payload: serde_json::json!({ "stub": true }),
            })
        }
        async fn get_payment(
            &self,
            _config: &GatewayCredentials,
            external_payment_id: &str,
        ) -> Result<ProviderPaymentStatus, AppError> {
            // Expect external_payment_id formatted as "pay:<invoice_id>:<amount>:<currency>"
            let parts: Vec<&str> = external_payment_id.split(':').collect();
            let invoice_ref = parts.get(1).map(|s| (*s).to_string());
            let amount: i64 = parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(49_990);
            let currency = CurrencyCode::parse(parts.get(3).copied().unwrap_or("CLP"))?;
            Ok(ProviderPaymentStatus {
                external_payment_id: external_payment_id.to_string(),
                external_reference: invoice_ref,
                status: PaymentTransactionStatus::Approved,
                amount_minor: amount,
                currency,
                payment_method_type: Some("credit_card".to_string()),
                failure_code: None,
                failure_message: None,
                raw_payload: serde_json::json!({ "status": "approved" }),
            })
        }
        async fn refund_payment(
            &self,
            _config: &GatewayCredentials,
            _req: RefundPaymentRequest,
        ) -> Result<ProviderRefundResult, AppError> {
            Ok(ProviderRefundResult {
                external_refund_id: Some("ref_1".to_string()),
                status: RefundStatus::Approved,
                raw_payload: serde_json::json!({}),
            })
        }
        async fn create_recurring_subscription(
            &self,
            _config: &GatewayCredentials,
            req: CreateProviderSubscriptionRequest,
        ) -> Result<ProviderSubscriptionResult, AppError> {
            let ext_id = format!("rec_{}", req.subscription_id.simple());
            Ok(ProviderSubscriptionResult {
                external_subscription_id: ext_id.clone(),
                checkout_url: Some(format!("https://checkout.example.test/recurring/{ext_id}")),
                raw_payload: serde_json::json!({ "id": ext_id }),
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
            external_subscription_id: &str,
        ) -> Result<ProviderSubscriptionStatus, AppError> {
            // Format: "rec:<sub_id>:<status>" or "rec_<hex>" (defaults to authorized)
            let parts: Vec<&str> = external_subscription_id.split(':').collect();
            let (ext_ref, status) = if parts.len() >= 3 {
                (Some(parts[1].to_string()), parts[2].to_string())
            } else {
                (None, "authorized".to_string())
            };
            Ok(ProviderSubscriptionStatus {
                external_subscription_id: external_subscription_id.to_string(),
                external_reference: ext_ref,
                status,
                raw_payload: serde_json::json!({ "status": "authorized" }),
            })
        }
        async fn get_authorized_payment(
            &self,
            _config: &GatewayCredentials,
            authorized_payment_id: &str,
        ) -> Result<ProviderAuthorizedPayment, AppError> {
            // Format: "ap:<ext_sub_id>:<sub_id>:<status>:<amount>:<currency>"
            let parts: Vec<&str> = authorized_payment_id.split(':').collect();
            let ext_sub = parts.get(1).map(|s| (*s).to_string());
            let ext_ref = parts.get(2).map(|s| (*s).to_string());
            let status_str = parts.get(3).copied().unwrap_or("APPROVED");
            let amount: i64 = parts.get(4).and_then(|s| s.parse().ok()).unwrap_or(39_990);
            let currency = CurrencyCode::parse(parts.get(5).copied().unwrap_or("CLP"))?;
            let status = PaymentTransactionStatus::from_str(status_str)?;
            Ok(ProviderAuthorizedPayment {
                external_payment_id: authorized_payment_id.to_string(),
                external_subscription_id: ext_sub,
                external_reference: ext_ref,
                status,
                amount_minor: amount,
                currency,
                payment_method_type: Some("credit_card".to_string()),
                failure_code: if status == PaymentTransactionStatus::Rejected {
                    Some("cc_rejected_insufficient_amount".to_string())
                } else {
                    None
                },
                failure_message: None,
                raw_payload: serde_json::json!({ "status": status_str }),
            })
        }
        fn verify_and_parse_webhook(
            &self,
            secret: Option<&str>,
            headers: &HeaderMap,
            raw_body: &[u8],
        ) -> Result<ParsedGatewayWebhook, AppError> {
            let payload: serde_json::Value = serde_json::from_slice(raw_body).unwrap();
            let sig_valid = if let Some(expected) = secret {
                let provided = headers
                    .get("x-stub-signature")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if provided != expected {
                    return Err(AppError::Unauthorized("Invalid stub signature".to_string()));
                }
                true
            } else {
                false
            };
            let event_type = payload
                .get("event_type")
                .and_then(|v| v.as_str())
                .unwrap_or("payment")
                .to_string();
            let invoice_id = payload
                .get("invoice_id")
                .and_then(|v| v.as_str())
                .and_then(|s| Uuid::parse_str(s).ok());
            Ok(ParsedGatewayWebhook {
                provider_event_id: payload["event_id"].as_str().unwrap().to_string(),
                event_type,
                external_payment_id: payload["payment_id"].as_str().map(ToString::to_string),
                external_subscription_id: payload["subscription_id"]
                    .as_str()
                    .map(ToString::to_string),
                external_reference_invoice_id: invoice_id,
                signature_valid: sig_valid,
                payload,
            })
        }
    }

    fn test_cipher() -> Arc<AesGcmSecretCipher> {
        Arc::new(
            AesGcmSecretCipher::from_passphrase(
                "test-billing-encryption-key-0123456789",
                "BILLING_ENCRYPTION_KEY",
            )
            .unwrap(),
        )
    }

    fn enc_creds(value: serde_json::Value) -> serde_json::Value {
        test_cipher().encrypt_json_envelope(&value).unwrap()
    }

    fn build_uc(repos: &MemRepos) -> PaymentUseCases {
        let mut registry = PaymentGatewayRegistry::new();
        registry.register(Arc::new(ManualGatewayAdapter::new()));
        registry.register(Arc::new(StubExternalGateway {
            provider: GatewayProvider::MercadoPago,
        }));
        let repo_arc = Arc::new(repos.clone());
        let webhook_uc = Arc::new(PlatformWebhookUseCases::new(repo_arc.clone(), false));
        PaymentUseCases::new(
            repo_arc.clone(),
            repo_arc.clone(),
            repo_arc.clone(),
            repo_arc.clone(),
            repo_arc.clone(),
            webhook_uc,
            repo_arc.clone(),
            repo_arc,
            registry,
            test_cipher(),
            None,
            Some("https://billing.ikedadev.test".to_string()),
            OutboundWebhookConfig::default(),
            None,
        )
    }

    fn platform_admin_ctx(platform_tenant_id: Uuid) -> TenantContext {
        TenantContext::new(platform_tenant_id)
            .with_scopes(vec!["platform:admin".to_string()])
            .with_enabled_features(vec!["billing".to_string()])
    }

    #[tokio::test]
    async fn platform_checkout_manual_reactivates_suspended_and_preserves_advance_days() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        let suspended_sub = PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-PRO".to_string(),
            plan_name: "Plan Pro".to_string(),
            status: PlatformSubscriptionStatus::Suspended,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 49_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: GatewayProvider::Manual,
            external_subscription_id: None,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_status: None,
            current_period_start: now - Duration::days(40),
            current_period_end: now - Duration::days(10),
            grace_period_ends_at: Some(now - Duration::days(3)),
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now - Duration::days(40),
            updated_at: now - Duration::days(3),
        };
        PlatformSubscriptionRepository::create(&repos, customer_tenant, &suspended_sub)
            .await
            .unwrap();

        let ctx = platform_admin_ctx(platform_tenant);
        let cmd = CreatePlatformSubscriptionCheckoutCommand {
            target_tenant_id: Some(customer_tenant),
            provider: Some(GatewayProvider::Manual),
            payment_method_type: Some("bank_transfer".to_string()),
            discount_amount_snapshot: 4_990,
            applied_offer_id: Some(Uuid::new_v4()),
            ..Default::default()
        };

        let res = uc
            .create_platform_subscription_checkout(&ctx, sub_id, cmd.clone(), Some("idem-manual-1"))
            .await
            .unwrap();

        assert_eq!(res.invoice.status, InvoiceStatus::Paid);
        assert_eq!(res.invoice.total_amount, 45_000);
        assert_eq!(res.invoice.discount_total, 4_990);
        assert_eq!(res.transaction.status, PaymentTransactionStatus::Approved);
        assert!(res.transaction.checkout_url.is_none());
        assert_eq!(res.subscription.status, PlatformSubscriptionStatus::Active);
        assert!(res.subscription.grace_period_ends_at.is_none());
        assert!(res.subscription.current_period_end > now + Duration::days(27));

        // Idempotency replay returns cached result
        let replay = uc
            .create_platform_subscription_checkout(&ctx, sub_id, cmd, Some("idem-manual-1"))
            .await
            .unwrap();
        assert_eq!(replay.invoice.id, res.invoice.id);
        assert_eq!(replay.transaction.id, res.transaction.id);

        // Advance payment extends from future current_period_end (does not lose remaining days)
        let first_end = res.subscription.current_period_end;
        let advance = uc
            .create_platform_subscription_checkout(
                &ctx,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand {
                    target_tenant_id: Some(customer_tenant),
                    provider: Some(GatewayProvider::Manual),
                    ..Default::default()
                },
                Some("idem-manual-2"),
            )
            .await
            .unwrap();
        assert!(advance.subscription.current_period_end >= first_end + Duration::days(28));
    }

    #[tokio::test]
    async fn platform_checkout_external_gateway_and_verified_webhook_settlement() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        GatewayConfigRepository::create(
            &repos,
            platform_tenant,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id: platform_tenant,
                provider: GatewayProvider::MercadoPago,
                display_name: "Mercado Pago Plataforma".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["USD".to_string(), "CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_test",
                    "webhook_secret": "whsec_platform"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        PlatformSubscriptionRepository::create(
            &repos,
            customer_tenant,
            &PlatformSubscription {
                id: sub_id,
                tenant_id: customer_tenant,
                plan_code: "IKEDA-USD".to_string(),
                plan_name: "Global USD".to_string(),
                status: PlatformSubscriptionStatus::PastDue,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 2_900, // $29.00 USD
                currency: "USD".to_string(),
                minor_unit_decimals: 2,
                tax_rate_bps: 0,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                external_subscription_id: None,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_status: None,
                current_period_start: now - Duration::days(32),
                current_period_end: now - Duration::days(2),
                grace_period_ends_at: Some(now + Duration::days(1)),
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({}),
                created_at: now - Duration::days(32),
                updated_at: now - Duration::days(2),
            },
        )
        .await
        .unwrap();

        let ctx = platform_admin_ctx(platform_tenant);
        let gateways = uc.list_platform_checkout_gateways(&ctx).await.unwrap();
        assert_eq!(gateways.len(), 2);
        assert!(gateways
            .iter()
            .any(|g| g.provider == GatewayProvider::MercadoPago && g.requires_checkout_url));
        assert!(gateways
            .iter()
            .any(|g| g.provider == GatewayProvider::Manual && !g.requires_checkout_url));

        let checkout = uc
            .create_platform_subscription_checkout(
                &ctx,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand {
                    target_tenant_id: Some(customer_tenant),
                    provider: Some(GatewayProvider::MercadoPago),
                    payer_email: Some("owner@tenant.test".to_string()),
                    ..Default::default()
                },
                Some("idem-mp-1"),
            )
            .await
            .unwrap();

        assert_eq!(checkout.invoice.status, InvoiceStatus::Open);
        assert_eq!(checkout.invoice.currency, "USD");
        assert_eq!(
            checkout.transaction.status,
            PaymentTransactionStatus::Pending
        );
        assert!(checkout.transaction.checkout_url.is_some());
        assert_eq!(
            checkout.subscription.status,
            PlatformSubscriptionStatus::PastDue
        );

        // Verified webhook settles invoice and activates + extends platform subscription
        let payload = serde_json::to_vec(&serde_json::json!({
            "event_id": "mp-evt-100",
            "invoice_id": checkout.invoice.id,
            "payment_id": format!("pay:{}:2900:USD", checkout.invoice.id),
        }))
        .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-stub-signature",
            http::HeaderValue::from_static("whsec_platform"),
        );

        let ack = uc
            .process_gateway_webhook(GatewayProvider::MercadoPago, &headers, &payload, None, None)
            .await
            .unwrap();
        assert_eq!(ack.status, "processed");
        assert!(!ack.deduplicated);

        let updated_sub =
            PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(updated_sub.status, PlatformSubscriptionStatus::Active);
        assert!(updated_sub.grace_period_ends_at.is_none());
        let extended_end = updated_sub.current_period_end;
        assert!(extended_end > now + Duration::days(27));

        // Duplicate webhook is deduplicated and does not double-extend
        let dup_ack = uc
            .process_gateway_webhook(GatewayProvider::MercadoPago, &headers, &payload, None, None)
            .await
            .unwrap();
        assert!(dup_ack.deduplicated);
        let after_dup = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(after_dup.current_period_end, extended_end);
    }

    #[tokio::test]
    async fn platform_checkout_rejects_non_platform_admin_and_unregistered_provider() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let tenant_id = Uuid::new_v4();
        let sub_id = Uuid::new_v4();

        let non_admin = TenantContext::new(tenant_id).with_scopes(vec![
            "tenant:admin".to_string(),
            "billing:write".to_string(),
        ]);
        assert!(matches!(
            uc.list_platform_checkout_gateways(&non_admin).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            uc.create_platform_subscription_checkout(
                &non_admin,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand::default(),
                None,
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        let now = Utc::now();
        PlatformSubscriptionRepository::create(
            &repos,
            tenant_id,
            &PlatformSubscription {
                id: sub_id,
                tenant_id,
                plan_code: "PRO".to_string(),
                plan_name: "Pro".to_string(),
                status: PlatformSubscriptionStatus::Active,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 10_000,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 0,
                tax_included: true,
                gateway_provider: GatewayProvider::Manual,
                external_subscription_id: None,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_status: None,
                current_period_start: now,
                current_period_end: now + Duration::days(30),
                grace_period_ends_at: None,
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
            },
        )
        .await
        .unwrap();

        let admin = platform_admin_ctx(tenant_id);
        let err = uc
            .create_platform_subscription_checkout(
                &admin,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand {
                    target_tenant_id: Some(tenant_id),
                    provider: Some(GatewayProvider::Stripe),
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::UnprocessableEntity { .. }));
    }

    #[tokio::test]
    async fn platform_checkout_pro_webhook_without_body_external_reference_settles_via_query_tenant_id(
    ) {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        GatewayConfigRepository::create(
            &repos,
            platform_tenant,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id: platform_tenant,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP Checkout Pro".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_test",
                    "webhook_secret": "whsec_checkout_pro"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        PlatformSubscriptionRepository::create(
            &repos,
            customer_tenant,
            &PlatformSubscription {
                id: sub_id,
                tenant_id: customer_tenant,
                plan_code: "IKEDA-PRO".to_string(),
                plan_name: "Plan Pro".to_string(),
                status: PlatformSubscriptionStatus::Suspended,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 49_990,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 1900,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                external_subscription_id: None,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_status: None,
                current_period_start: now - Duration::days(35),
                current_period_end: now - Duration::days(5),
                grace_period_ends_at: Some(now - Duration::days(1)),
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({}),
                created_at: now - Duration::days(35),
                updated_at: now - Duration::days(1),
            },
        )
        .await
        .unwrap();

        let ctx = platform_admin_ctx(platform_tenant);
        let checkout = uc
            .create_platform_subscription_checkout(
                &ctx,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand {
                    target_tenant_id: Some(customer_tenant),
                    provider: Some(GatewayProvider::MercadoPago),
                    ..Default::default()
                },
                Some("idem-cp-1"),
            )
            .await
            .unwrap();

        // Checkout Pro initial transaction has external_payment_id = None
        assert!(checkout.transaction.external_payment_id.is_none());
        assert_eq!(checkout.invoice.status, InvoiceStatus::Open);

        // Realistic Mercado Pago Checkout Pro webhook body: NO invoice_id / external_reference!
        let payload = serde_json::to_vec(&serde_json::json!({
            "event_id": "mp-cp-evt-777",
            "payment_id": format!("pay:{}:49990:CLP", checkout.invoice.id),
        }))
        .unwrap();

        // 1. Invalid signature MUST fail with 401 before touching invoice/subscription
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(
            "x-stub-signature",
            http::HeaderValue::from_static("wrong_secret"),
        );
        let err = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &bad_headers,
                &payload,
                Some(platform_tenant),
                None,
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Unauthorized(_)));

        // 2. Valid signature + query tenant_id resolves via GET /v1/payments/{id} -> external_reference
        let mut good_headers = HeaderMap::new();
        good_headers.insert(
            "x-stub-signature",
            http::HeaderValue::from_static("whsec_checkout_pro"),
        );
        let ack = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &good_headers,
                &payload,
                Some(platform_tenant),
                None,
            )
            .await
            .unwrap();
        assert_eq!(ack.status, "processed");
        assert!(!ack.deduplicated);

        let paid_inv = InvoiceRepository::find_by_id(&repos, platform_tenant, checkout.invoice.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(paid_inv.status, InvoiceStatus::Paid);

        let updated_sub =
            PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(updated_sub.status, PlatformSubscriptionStatus::Active);
        assert!(updated_sub.grace_period_ends_at.is_none());
        assert!(updated_sub.current_period_end > now + Duration::days(27));
    }

    #[tokio::test]
    async fn self_service_platform_checkout_blocks_manual_and_staff_and_settles_via_webhook() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        GatewayConfigRepository::create(
            &repos,
            platform_tenant,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id: platform_tenant,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP Plataforma".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_test",
                    "webhook_secret": "whsec_self"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        PlatformSubscriptionRepository::create(
            &repos,
            customer_tenant,
            &PlatformSubscription {
                id: sub_id,
                tenant_id: customer_tenant,
                plan_code: "IKEDA-PRO".to_string(),
                plan_name: "Plan Pro".to_string(),
                status: PlatformSubscriptionStatus::PastDue,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 39_990,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 1900,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                external_subscription_id: None,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_status: None,
                current_period_start: now - Duration::days(32),
                current_period_end: now - Duration::days(2),
                grace_period_ends_at: Some(now + Duration::days(2)),
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
                created_at: now - Duration::days(32),
                updated_at: now - Duration::days(2),
            },
        )
        .await
        .unwrap();

        // Staff (tenant:member) is blocked with 403
        let staff =
            TenantContext::new(customer_tenant).with_scopes(vec!["tenant:member".to_string()]);
        assert!(matches!(
            uc.create_self_service_platform_checkout(
                &staff,
                SelfServicePlatformCheckoutCommand::default(),
                None
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        // tenant:admin cannot use MANUAL in self-service (422)
        let tenant_admin =
            TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);
        assert!(matches!(
            uc.create_self_service_platform_checkout(
                &tenant_admin,
                SelfServicePlatformCheckoutCommand {
                    provider: Some(GatewayProvider::Manual),
                    ..Default::default()
                },
                None
            )
            .await,
            Err(AppError::UnprocessableEntity { .. })
        ));

        // Gateways list excludes MANUAL
        let gws = uc
            .list_self_service_platform_gateways(&tenant_admin)
            .await
            .unwrap();
        assert_eq!(gws.len(), 1);
        assert_eq!(gws[0].provider, GatewayProvider::MercadoPago);

        // Self-service checkout creates OPEN invoice in collector tenant + checkout_url
        let checkout = uc
            .create_self_service_platform_checkout(
                &tenant_admin,
                SelfServicePlatformCheckoutCommand {
                    provider: Some(GatewayProvider::MercadoPago),
                    payer_email: Some("admin@cliente.cl".to_string()),
                    ..Default::default()
                },
                Some("idem-self-1"),
            )
            .await
            .unwrap();
        assert_eq!(checkout.invoice.tenant_id, platform_tenant);
        assert_eq!(checkout.invoice.status, InvoiceStatus::Open);
        assert!(checkout.transaction.checkout_url.is_some());
        assert_eq!(
            checkout.subscription.status,
            PlatformSubscriptionStatus::PastDue
        );

        // Tenant can see their own SaaS invoice history
        let my_invoices = uc
            .list_self_service_platform_invoices(&tenant_admin, 20)
            .await
            .unwrap();
        assert_eq!(my_invoices.len(), 1);
        assert_eq!(my_invoices[0].id, checkout.invoice.id);

        // Platform admin cannot be spoofed by tenant:admin on global SaaS invoices
        assert!(matches!(
            uc.list_platform_subscription_invoices(&tenant_admin, None, 20)
                .await,
            Err(AppError::Forbidden(_))
        ));
    }

    #[tokio::test]
    async fn platform_recurring_lifecycle_authorization_charge_failure_cancel_and_idempotency() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        GatewayConfigRepository::create(
            &repos,
            platform_tenant,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id: platform_tenant,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP Recurrente".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_test",
                    "webhook_secret": "whsec_rec"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        PlatformSubscriptionRepository::create(
            &repos,
            customer_tenant,
            &PlatformSubscription {
                id: sub_id,
                tenant_id: customer_tenant,
                plan_code: "IKEDA-PRO".to_string(),
                plan_name: "Plan Pro".to_string(),
                status: PlatformSubscriptionStatus::Suspended,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 39_990,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 1900,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_id: None,
                external_subscription_status: None,
                current_period_start: now - Duration::days(35),
                current_period_end: now - Duration::days(5),
                grace_period_ends_at: Some(now - Duration::days(1)),
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
                created_at: now - Duration::days(35),
                updated_at: now - Duration::days(1),
            },
        )
        .await
        .unwrap();

        // 1. Staff gets 403 Forbidden
        let staff =
            TenantContext::new(customer_tenant).with_scopes(vec!["tenant:member".to_string()]);
        assert!(matches!(
            uc.setup_self_service_platform_recurring(
                &staff,
                SelfServicePlatformRecurringCommand::default(),
                None,
            )
            .await,
            Err(AppError::Forbidden(_))
        ));

        // 2. MANUAL provider does not support recurring (422)
        let tenant_admin =
            TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);
        assert!(matches!(
            uc.setup_self_service_platform_recurring(
                &tenant_admin,
                SelfServicePlatformRecurringCommand {
                    provider: Some(GatewayProvider::Manual),
                    ..Default::default()
                },
                None,
            )
            .await,
            Err(AppError::UnprocessableEntity { .. })
        ));

        // 3. Setup recurring with Idempotency-Key (replay OK, payload mismatch -> 409)
        let cmd = SelfServicePlatformRecurringCommand {
            provider: Some(GatewayProvider::MercadoPago),
            payer_email: Some("owner@cliente.cl".to_string()),
            ..Default::default()
        };
        let setup = uc
            .setup_self_service_platform_recurring(&tenant_admin, cmd.clone(), Some("idem-rec-1"))
            .await
            .unwrap();
        assert!(setup.checkout_url.is_some());
        assert_eq!(
            setup.subscription.billing_mode,
            PlatformBillingMode::Invoice
        ); // Still INVOICE until webhook authorizes
        assert_eq!(
            setup.subscription.external_subscription_status.as_deref(),
            Some("pending")
        );

        let replay = uc
            .setup_self_service_platform_recurring(&tenant_admin, cmd, Some("idem-rec-1"))
            .await
            .unwrap();
        assert_eq!(
            replay.external_subscription_id,
            setup.external_subscription_id
        );

        let conflict = uc
            .setup_self_service_platform_recurring(
                &tenant_admin,
                SelfServicePlatformRecurringCommand {
                    provider: Some(GatewayProvider::MercadoPago),
                    payer_email: Some("other@cliente.cl".to_string()),
                    ..Default::default()
                },
                Some("idem-rec-1"),
            )
            .await
            .unwrap_err();
        assert!(matches!(conflict, AppError::Conflict(_)));

        // 4. Verified authorization webhook activates AUTO_RECURRING & reactivates suspended sub
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-stub-signature",
            http::HeaderValue::from_static("whsec_rec"),
        );
        let auth_payload = serde_json::to_vec(&serde_json::json!({
            "event_id": "mp-rec-auth-1",
            "event_type": "subscription_preapproval",
            "subscription_id": setup.external_subscription_id,
        }))
        .unwrap();
        let ack = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &headers,
                &auth_payload,
                Some(platform_tenant),
                None,
            )
            .await
            .unwrap();
        assert_eq!(ack.status, "processed");
        assert!(!ack.deduplicated);

        let after_auth =
            PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(after_auth.billing_mode, PlatformBillingMode::AutoRecurring);
        assert_eq!(after_auth.status, PlatformSubscriptionStatus::Active);
        assert!(after_auth.grace_period_ends_at.is_none());

        // 5. Verified recurring charge webhook creates PAID invoice + extends current_period_end
        let charge_payload = serde_json::to_vec(&serde_json::json!({
            "event_id": "mp-rec-pay-1",
            "event_type": "subscription_authorized_payment",
            "payment_id": format!("ap:{}:{}:APPROVED:39990:CLP", setup.external_subscription_id, sub_id),
        }))
        .unwrap();
        let pay_ack = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &headers,
                &charge_payload,
                Some(platform_tenant),
                None,
            )
            .await
            .unwrap();
        assert_eq!(pay_ack.status, "processed");

        let after_pay = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
            .await
            .unwrap()
            .unwrap();
        let paid_period_end = after_pay.current_period_end;
        assert!(paid_period_end > now + Duration::days(27));

        let invoices = uc
            .list_self_service_platform_invoices(&tenant_admin, 10)
            .await
            .unwrap();
        assert_eq!(invoices.len(), 1);
        assert_eq!(invoices[0].status, InvoiceStatus::Paid);
        assert_eq!(invoices[0].total_amount, 39_990);

        // 6. Failed recurring charge moves subscription to PAST_DUE with grace period
        let fail_payload = serde_json::to_vec(&serde_json::json!({
            "event_id": "mp-rec-pay-fail-1",
            "event_type": "subscription_authorized_payment",
            "payment_id": format!("ap:{}:{}:REJECTED:39990:CLP", setup.external_subscription_id, sub_id),
        }))
        .unwrap();
        let _ = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &headers,
                &fail_payload,
                Some(platform_tenant),
                None,
            )
            .await
            .unwrap();
        let after_fail =
            PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(after_fail.status, PlatformSubscriptionStatus::PastDue);
        assert!(after_fail.grace_period_ends_at.is_some());

        // 7. Canceling recurring reverts to INVOICE while preserving paid current_period_end
        let after_cancel = uc
            .cancel_self_service_platform_recurring(&tenant_admin)
            .await
            .unwrap();
        assert_eq!(after_cancel.billing_mode, PlatformBillingMode::Invoice);
        assert_eq!(
            after_cancel.external_subscription_status.as_deref(),
            Some("cancelled")
        );
        assert_eq!(after_cancel.current_period_end, paid_period_end);
    }

    #[tokio::test]
    async fn supersedes_previous_open_saas_invoice_and_stores_checkout_url() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let platform_tenant = Uuid::new_v4();
        let customer_tenant = Uuid::new_v4();
        let sub_id = Uuid::new_v4();
        let now = Utc::now();

        GatewayConfigRepository::create(
            &repos,
            platform_tenant,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id: platform_tenant,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP SaaS".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_test",
                    "webhook_secret": "whsec_test"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        PlatformSubscriptionRepository::create(
            &repos,
            customer_tenant,
            &PlatformSubscription {
                id: sub_id,
                tenant_id: customer_tenant,
                plan_code: "IKEDA-PRO".to_string(),
                plan_name: "Plan Pro".to_string(),
                status: PlatformSubscriptionStatus::Active,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 29_990,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 1900,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_id: None,
                external_subscription_status: None,
                current_period_start: now - Duration::days(25),
                current_period_end: now + Duration::days(5),
                grace_period_ends_at: None,
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
                created_at: now - Duration::days(25),
                updated_at: now,
            },
        )
        .await
        .unwrap();

        let platform_admin =
            TenantContext::new(platform_tenant).with_scopes(vec!["platform:admin".to_string()]);
        let tenant_admin =
            TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);

        // 1. Admin creates first checkout -> OPEN invoice #1 with checkout_url in metadata
        let first = uc
            .create_platform_subscription_checkout(
                &platform_admin,
                sub_id,
                CreatePlatformSubscriptionCheckoutCommand {
                    target_tenant_id: Some(customer_tenant),
                    provider: Some(GatewayProvider::MercadoPago),
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(first.invoice.status, InvoiceStatus::Open);
        assert!(first.invoice.metadata.get("checkout_url").is_some());
        assert_eq!(
            first
                .invoice
                .metadata
                .get("gateway_provider")
                .and_then(|v| v.as_str()),
            Some("MERCADOPAGO")
        );

        // 2. Tenant generates a new self-service checkout -> invoice #1 is auto-VOIDed, #2 is OPEN
        let second = uc
            .create_self_service_platform_checkout(
                &tenant_admin,
                SelfServicePlatformCheckoutCommand {
                    provider: Some(GatewayProvider::MercadoPago),
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(second.invoice.status, InvoiceStatus::Open);
        assert!(second.invoice.metadata.get("checkout_url").is_some());

        let first_reloaded =
            InvoiceRepository::find_by_id(&repos, platform_tenant, first.invoice.id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(first_reloaded.status, InvoiceStatus::Void);
        assert!(first_reloaded.voided_at.is_some());
    }

    #[tokio::test]
    async fn rejects_non_platform_admin_checkout_on_platform_subscription_invoice() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let tenant_id = Uuid::new_v4();
        let now = Utc::now();
        let invoice_id = Uuid::new_v4();

        let saas_invoice = Invoice {
            id: invoice_id,
            tenant_id,
            invoice_number: "INV-SAAS-001".to_string(),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: Some(Uuid::new_v4()),
            booking_id: None,
            status: InvoiceStatus::Open,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            subtotal: 0,
            discount_total: 0,
            tax_total: 0,
            total_amount: 0,
            amount_paid: 0,
            amount_refunded: 0,
            due_at: Some(now + Duration::days(7)),
            paid_at: None,
            voided_at: None,
            notes: None,
            metadata: serde_json::json!({ "platform_subscription_tenant_id": tenant_id }),
            items: vec![],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        InvoiceRepository::create(&repos, tenant_id, &saas_invoice)
            .await
            .unwrap();

        let tenant_admin = TenantContext::new(tenant_id).with_scopes(vec![
            "tenant:admin".to_string(),
            "billing:write".to_string(),
        ]);
        let err = uc
            .create_checkout(
                &tenant_admin,
                invoice_id,
                CreateCheckoutCommand {
                    provider: Some(GatewayProvider::Manual),
                    environment: None,
                    payer_email: None,
                    notification_url: None,
                    success_url: None,
                    failure_url: None,
                    pending_url: None,
                    payment_method_type: None,
                },
                None,
            )
            .await
            .unwrap_err();

        assert!(matches!(err, AppError::Forbidden(_)));
    }

    #[tokio::test]
    async fn rejects_secretless_sandbox_fallback_when_production_has_webhook_secret() {
        let repos = MemRepos::default();
        let uc = build_uc(&repos);
        let tenant_id = Uuid::new_v4();
        let now = Utc::now();

        // Active PRODUCTION gateway WITH webhook_secret
        GatewayConfigRepository::create(
            &repos,
            tenant_id,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP Prod".to_string(),
                environment: GatewayEnvironment::Production,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_prod",
                    "webhook_secret": "whsec_prod_secret"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        // Active SANDBOX gateway WITHOUT webhook_secret
        GatewayConfigRepository::create(
            &repos,
            tenant_id,
            &PaymentGatewayConfig {
                id: Uuid::new_v4(),
                tenant_id,
                provider: GatewayProvider::MercadoPago,
                display_name: "MP Sandbox".to_string(),
                environment: GatewayEnvironment::Sandbox,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: enc_creds(serde_json::json!({
                    "access_token": "tok_sandbox"
                })),
                webhook_secret_hash: None,
                is_active: true,
                is_default: false,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        let forged_headers = HeaderMap::new();
        let body = serde_json::to_vec(&serde_json::json!({
            "event_id": "forged-evt-1",
            "event_type": "payment",
            "payment_id": "99999"
        }))
        .unwrap();

        let err = uc
            .process_gateway_webhook(
                GatewayProvider::MercadoPago,
                &forged_headers,
                &body,
                Some(tenant_id),
                None,
            )
            .await
            .unwrap_err();

        assert!(matches!(err, AppError::Unauthorized(_)));
    }

    #[tokio::test]
    async fn process_due_platform_subscriptions_enforces_rbac_protects_collector_and_transitions_idempotently(
    ) {
        use crate::application::use_cases::platform_subscription_use_cases::{
            PlatformSubscriptionUseCases, ProcessDuePlatformSubscriptionsCommand,
        };

        let repos = MemRepos::default();
        let collector_tenant = Uuid::new_v4();
        let expired_active_tenant = Uuid::new_v4();
        let expired_grace_tenant = Uuid::new_v4();
        let healthy_tenant = Uuid::new_v4();
        let now = Utc::now();

        let make_sub =
            |tenant_id: Uuid,
             status: PlatformSubscriptionStatus,
             period_end: DateTime<Utc>,
             grace_end: Option<DateTime<Utc>>| PlatformSubscription {
                id: Uuid::new_v4(),
                tenant_id,
                plan_code: "IKEDA-PRO".to_string(),
                plan_name: "Plan Pro".to_string(),
                status,
                billing_interval: BillingInterval::Month,
                interval_count: 1,
                amount: 29_990,
                currency: "CLP".to_string(),
                minor_unit_decimals: 0,
                tax_rate_bps: 0,
                tax_included: true,
                gateway_provider: GatewayProvider::MercadoPago,
                billing_mode: PlatformBillingMode::Invoice,
                external_subscription_id: None,
                external_subscription_status: None,
                current_period_start: now - Duration::days(40),
                current_period_end: period_end,
                grace_period_ends_at: grace_end,
                entitlements_snapshot: serde_json::json!({}),
                metadata: serde_json::json!({}),
                created_at: now - Duration::days(40),
                updated_at: now - Duration::days(1),
            };

        let sub_collector = make_sub(
            collector_tenant,
            PlatformSubscriptionStatus::Active,
            now - Duration::days(5),
            None,
        );
        let sub_expired_active = make_sub(
            expired_active_tenant,
            PlatformSubscriptionStatus::Active,
            now - Duration::days(1),
            None,
        );
        let sub_expired_grace = make_sub(
            expired_grace_tenant,
            PlatformSubscriptionStatus::PastDue,
            now - Duration::days(6),
            Some(now - Duration::hours(2)),
        );
        let sub_healthy = make_sub(
            healthy_tenant,
            PlatformSubscriptionStatus::Active,
            now + Duration::days(15),
            None,
        );

        for s in [
            &sub_collector,
            &sub_expired_active,
            &sub_expired_grace,
            &sub_healthy,
        ] {
            PlatformSubscriptionRepository::create(&repos, s.tenant_id, s)
                .await
                .unwrap();
        }

        let webhook_uc = Arc::new(PlatformWebhookUseCases::new(Arc::new(repos.clone()), true));
        let sub_uc = PlatformSubscriptionUseCases::new(Arc::new(repos.clone()), webhook_uc)
            .with_collector_tenant_id(Some(collector_tenant));

        // 1. Non-platform:admin is rejected with 403
        let tenant_admin =
            TenantContext::new(expired_active_tenant).with_scopes(vec!["tenant:admin".to_string()]);
        let err = sub_uc
            .process_due(
                &tenant_admin,
                ProcessDuePlatformSubscriptionsCommand::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Forbidden(_)));

        // 2. platform:admin evaluates all: collector skipped, ACTIVE->PAST_DUE, PAST_DUE->SUSPENDED, healthy untouched
        let platform_admin =
            TenantContext::new(collector_tenant).with_scopes(vec!["platform:admin".to_string()]);
        let res = sub_uc
            .process_due(
                &platform_admin,
                ProcessDuePlatformSubscriptionsCommand {
                    grace_period_days: Some(3),
                },
            )
            .await
            .unwrap();

        assert_eq!(res.evaluated, 4);
        assert_eq!(res.skipped_protected_tenants, 1);
        assert_eq!(res.transitioned_to_past_due, 1);
        assert_eq!(res.transitioned_to_suspended, 1);
        assert_eq!(res.transitions.len(), 2);

        let reloaded_active = PlatformSubscriptionRepository::find_by_id(
            &repos,
            expired_active_tenant,
            sub_expired_active.id,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(reloaded_active.status, PlatformSubscriptionStatus::PastDue);
        assert!(reloaded_active.grace_period_ends_at.is_some());

        let reloaded_grace = PlatformSubscriptionRepository::find_by_id(
            &repos,
            expired_grace_tenant,
            sub_expired_grace.id,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(reloaded_grace.status, PlatformSubscriptionStatus::Suspended);

        let reloaded_collector =
            PlatformSubscriptionRepository::find_by_id(&repos, collector_tenant, sub_collector.id)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(
            reloaded_collector.status,
            PlatformSubscriptionStatus::Active
        );

        // 3. Second immediate run is 100% idempotent (0 transitions)
        let second = sub_uc
            .process_due(
                &platform_admin,
                ProcessDuePlatformSubscriptionsCommand::default(),
            )
            .await
            .unwrap();
        assert_eq!(second.transitioned_to_past_due, 0);
        assert_eq!(second.transitioned_to_suspended, 0);
        assert!(second.transitions.is_empty());
    }
}
