use super::*;
use crate::application::rbac::{
    require_billing_read, require_billing_refund, require_billing_write, require_platform_admin,
    require_tenant_admin,
};
use crate::domain::models::{
    GatewayEnvironment, GatewayProvider, Invoice, InvoiceItem, InvoiceStatus, PaymentRefund,
    PaymentSource, PaymentTransaction, PaymentTransactionStatus, PlatformSubscriptionStatus,
    RefundStatus,
};
use crate::domain::ports::{
    CheckoutItemInput, CreateCheckoutRequest, GatewayCredentials, RefundPaymentRequest,
};
use crate::domain::services::{
    calculate_invoice_totals, generate_invoice_number, hash_request_payload, InvoiceItemInput,
};
use chrono::{Duration, Utc};
use ikeda_core::error::ValidationErrorDetail;
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;

impl PaymentUseCases {
    pub async fn list_invoice_payments(
        &self,
        ctx: &TenantContext,
        invoice_id: Uuid,
    ) -> Result<Vec<PaymentTransaction>, AppError> {
        require_billing_read(ctx)?;
        let _invoice = self
            .invoice_repo
            .find_by_id(ctx.tenant_id, invoice_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;
        self.payment_repo
            .list_transactions_for_invoice(ctx.tenant_id, invoice_id)
            .await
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

        if !matches!(
            invoice.status,
            InvoiceStatus::Open | InvoiceStatus::PartiallyPaid
        ) {
            return Err(AppError::Conflict(format!(
                "Only OPEN or PARTIALLY_PAID invoices can initiate checkout (current status: {})",
                invoice.status.as_str()
            )));
        }

        let amount_due = invoice.amount_due();
        let charge_amount = cmd.amount.unwrap_or(amount_due);
        if invoice.total_amount > 0 {
            if charge_amount <= 0 {
                return Err(AppError::validation(
                    "Invalid payment amount",
                    [ValidationErrorDetail::new(
                        "amount",
                        "Payment amount must be greater than 0",
                    )],
                ));
            }
            if charge_amount > amount_due {
                return Err(AppError::Conflict(format!(
                    "Payment amount ({charge_amount}) exceeds remaining invoice balance ({amount_due})"
                )));
            }
        } else if charge_amount != 0 {
            return Err(AppError::validation(
                "Invalid payment amount",
                [ValidationErrorDetail::new(
                    "amount",
                    "Zero-total invoices only accept amount 0",
                )],
            ));
        }

        let clean_reference = cmd
            .reference
            .map(|r| r.trim().to_string())
            .filter(|r| !r.is_empty());
        if let Some(ref r) = clean_reference {
            if r.chars().count() > 120 {
                return Err(AppError::validation(
                    "Invalid payment reference",
                    [ValidationErrorDetail::new(
                        "reference",
                        "Payment reference must be at most 120 characters",
                    )],
                ));
            }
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

        let payment_source = cmd.payment_source.unwrap_or(match provider {
            GatewayProvider::Manual => PaymentSource::Manual,
            _ => PaymentSource::Gateway,
        });
        payment_source.validate_for_provider(provider)?;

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

        let is_full_initial_charge =
            charge_amount == invoice.total_amount && invoice.amount_paid == 0;
        let checkout_items: Vec<CheckoutItemInput> =
            if !is_full_initial_charge || invoice.items.is_empty() {
                vec![CheckoutItemInput {
                    title: if is_full_initial_charge {
                        format!("Invoice {}", invoice.invoice_number)
                    } else {
                        format!("Abono factura {}", invoice.invoice_number)
                    },
                    quantity: 1,
                    unit_amount_minor: charge_amount,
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
                    total_amount_minor: charge_amount,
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
            payment_source,
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: charge_amount,
            currency: invoice.currency.clone(),
            minor_unit_decimals: invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            reference: clean_reference,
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

        // Atomically lock invoice row (FOR UPDATE), validate remaining balance, persist tx,
        // update amount_paid / PARTIALLY_PAID / PAID, and sync checkout_url/checkout_amount.
        let settlement = self
            .invoice_repo
            .record_payment_settlement(ctx.tenant_id, invoice.id, Some(&tx_model), None, false)
            .await?;
        let created_tx = settlement.transaction;

        if settlement.became_paid {
            let _ = self
                .on_invoice_became_paid(ctx.tenant_id, &settlement.invoice)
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
            payment_source: if provider == GatewayProvider::Manual {
                PaymentSource::Manual
            } else {
                PaymentSource::Gateway
            },
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: created_invoice.total_amount,
            currency: created_invoice.currency.clone(),
            minor_unit_decimals: created_invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            reference: None,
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
            payment_source: PaymentSource::Gateway,
            external_payment_id: session.external_payment_id,
            external_preference_id: session.external_preference_id,
            checkout_url: session.checkout_url,
            status: session.status,
            amount: created_invoice.total_amount,
            currency: created_invoice.currency.clone(),
            minor_unit_decimals: created_invoice.minor_unit_decimals,
            payment_method_type: session.payment_method_type,
            reference: None,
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
            let new_tx_refunded_total = already_refunded + created_refund.amount;
            let invoice_refunded_total = self
                .payment_repo
                .sum_approved_refunds_for_invoice(ctx.tenant_id, tx.invoice_id)
                .await?;
            let invoice_paid_sum = self
                .payment_repo
                .sum_approved_payments_for_invoice(ctx.tenant_id, tx.invoice_id)
                .await?;
            if let Some(invoice) = self
                .invoice_repo
                .find_by_id(ctx.tenant_id, tx.invoice_id)
                .await?
            {
                let effective_paid = std::cmp::max(invoice.amount_paid, invoice_paid_sum);
                let next_inv_status = InvoiceStatus::resolve_for_amounts(
                    invoice.status,
                    invoice.total_amount,
                    effective_paid,
                    invoice_refunded_total,
                );
                if invoice.status.can_transition_to(next_inv_status) {
                    let _ = self
                        .invoice_repo
                        .update_status(
                            ctx.tenant_id,
                            invoice.id,
                            next_inv_status,
                            effective_paid,
                            invoice_refunded_total,
                            invoice.paid_at,
                            invoice.voided_at,
                        )
                        .await?;
                }
            }
            if new_tx_refunded_total >= tx.amount {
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
}
