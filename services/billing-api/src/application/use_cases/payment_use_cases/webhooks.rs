use super::*;
use crate::domain::models::{
    GatewayProvider, GatewayWebhookEvent, Invoice, InvoiceItem, InvoiceStatus, PaymentSource,
    PaymentTransaction, PaymentTransactionStatus, PlatformBillingMode, PlatformSubscription,
    PlatformSubscriptionStatus, ResolvedWebhookContext, SubscriptionStatus,
    WebhookProcessingStatus,
};
use crate::domain::ports::GatewayCredentials;
use crate::domain::repositories::UpdatePaymentTxSettlement;
use crate::domain::services::{
    advance_billing_period, calculate_invoice_totals, generate_invoice_number, InvoiceItemInput,
};
use chrono::{Duration, Utc};
use http::HeaderMap;
use ikeda_core::webhooks::deliver_webhook;

impl PaymentUseCases {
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
        let updated_tx = if provider_status.status == PaymentTransactionStatus::Approved {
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
            if invoice.total_amount > 0 && provider_status.amount_minor <= 0 {
                return Err(AppError::Conflict(format!(
                    "Provider payment amount ({}) must be positive",
                    provider_status.amount_minor
                )));
            }

            // Match an existing PENDING/matching tx for this external_payment_id or amount;
            // if none matches (e.g. a second partial payment), insert a new transaction so we
            // never overwrite an earlier APPROVED payment on the same invoice.
            let matching_tx = existing_tx.filter(|tx| {
                tx.external_payment_id.as_deref() == Some(ext_payment_id)
                    || (tx.status == PaymentTransactionStatus::Pending
                        && tx.amount == provider_status.amount_minor)
            });

            let settlement = if let Some(tx) = matching_tx {
                let upd = UpdatePaymentTxSettlement {
                    tx_id: tx.id,
                    external_payment_id: Some(provider_status.external_payment_id.clone()),
                    status: provider_status.status,
                    payment_method_type: provider_status.payment_method_type.clone(),
                    failure_code: provider_status.failure_code.clone(),
                    failure_message: provider_status.failure_message.clone(),
                    raw_payload: provider_status.raw_payload.clone(),
                    processed_at: Some(now),
                };
                self.invoice_repo
                    .record_payment_settlement(tenant_id, invoice.id, None, Some(&upd), true)
                    .await?
            } else {
                let new_tx = PaymentTransaction {
                    id: Uuid::new_v4(),
                    tenant_id,
                    invoice_id: invoice.id,
                    gateway_provider: provider,
                    payment_source: PaymentSource::Gateway,
                    external_payment_id: Some(provider_status.external_payment_id.clone()),
                    external_preference_id: None,
                    checkout_url: None,
                    status: provider_status.status,
                    amount: provider_status.amount_minor,
                    currency: provider_status.currency.as_str().to_string(),
                    minor_unit_decimals: provider_status.currency.minor_unit_decimals(),
                    payment_method_type: provider_status.payment_method_type.clone(),
                    reference: None,
                    failure_code: provider_status.failure_code.clone(),
                    failure_message: provider_status.failure_message.clone(),
                    raw_provider_payload: provider_status.raw_payload.clone(),
                    processed_at: Some(now),
                    created_at: now,
                    updated_at: now,
                };
                self.invoice_repo
                    .record_payment_settlement(tenant_id, invoice.id, Some(&new_tx), None, true)
                    .await?
            };

            if settlement.overpayment_amount > 0 {
                tracing::warn!(
                    tenant_id = %tenant_id,
                    invoice_id = %invoice.id,
                    external_payment_id = %provider_status.external_payment_id,
                    overpayment_amount = settlement.overpayment_amount,
                    total_amount = settlement.invoice.total_amount,
                    amount_paid = settlement.invoice.amount_paid,
                    "Recorded APPROVED external gateway payment exceeding invoice total (parallel payment / overpayment); review or refund excess"
                );
            }

            if invoice.status == InvoiceStatus::Void {
                tracing::warn!(
                    tenant_id = %tenant_id,
                    invoice_id = %invoice.id,
                    external_payment_id = %provider_status.external_payment_id,
                    amount_minor = provider_status.amount_minor,
                    "Received APPROVED gateway payment for an already VOID invoice; manual review or refund may be required"
                );
            } else if settlement.became_paid {
                let _ = self
                    .on_invoice_became_paid(tenant_id, &settlement.invoice)
                    .await?;
            }

            settlement.transaction
        } else if let Some(tx) = existing_tx {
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
                payment_source: PaymentSource::Gateway,
                external_payment_id: Some(provider_status.external_payment_id.clone()),
                external_preference_id: None,
                checkout_url: None,
                status: provider_status.status,
                amount: provider_status.amount_minor,
                currency: provider_status.currency.as_str().to_string(),
                minor_unit_decimals: provider_status.currency.minor_unit_decimals(),
                payment_method_type: provider_status.payment_method_type.clone(),
                reference: None,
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

    pub(super) async fn void_other_open_platform_invoices(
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

    pub(super) async fn settle_paid_invoice(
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

        let updated_platform_sub = self
            .on_invoice_became_paid(tenant_id, &paid_invoice)
            .await?;

        Ok((paid_invoice, updated_platform_sub))
    }

    pub(super) async fn on_invoice_became_paid(
        &self,
        tenant_id: Uuid,
        paid_invoice: &Invoice,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let paid_at = paid_invoice.paid_at.unwrap_or_else(Utc::now);

        if let Some(sub_id) = paid_invoice.subscription_id {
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
        if let Some(platform_sub_id) = paid_invoice.platform_subscription_id {
            // Defense in depth: void any sibling OPEN invoices for this SaaS subscription
            // once one invoice has been paid (guards against concurrent checkouts).
            self.void_other_open_platform_invoices(
                tenant_id,
                platform_sub_id,
                Some(paid_invoice.id),
            )
            .await?;

            let target_tenant_id = paid_invoice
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

        Ok(updated_platform_sub)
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
                    payment_source: PaymentSource::Gateway,
                    external_payment_id: Some(auth_pay.external_payment_id.clone()),
                    external_preference_id: None,
                    checkout_url: None,
                    status: PaymentTransactionStatus::Approved,
                    amount: auth_pay.amount_minor,
                    currency: auth_pay.currency.as_str().to_string(),
                    minor_unit_decimals: auth_pay.currency.minor_unit_decimals(),
                    payment_method_type: auth_pay.payment_method_type.clone(),
                    reference: None,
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
