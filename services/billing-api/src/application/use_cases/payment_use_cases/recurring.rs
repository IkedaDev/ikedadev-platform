use super::*;
use crate::application::rbac::{require_platform_admin, require_tenant_admin};
use crate::domain::models::{
    GatewayEnvironment, GatewayProvider, PlatformBillingMode, PlatformSubscription,
    PlatformSubscriptionStatus,
};
use crate::domain::ports::{CreateProviderSubscriptionRequest, GatewayCredentials};
use crate::domain::services::hash_request_payload;
use chrono::{Duration, Utc};
use ikeda_core::error::ValidationErrorDetail;
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;

impl PaymentUseCases {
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
}
