mod checkout;
mod commands;
mod recurring;
mod webhooks;

#[cfg(test)]
mod tests;

pub use commands::*;

use crate::application::use_cases::platform_webhook_use_cases::PlatformWebhookUseCases;
use crate::domain::models::PlatformSubscription;
use crate::domain::ports::PaymentGatewayRegistry;
use crate::domain::repositories::{
    GatewayConfigRepository, IdempotencyRepository, InvoiceRepository, PaymentRepository,
    PlatformSubscriptionRepository, SubscriptionRepository, WebhookEventRepository,
};
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::AppError;
use std::sync::Arc;
use uuid::Uuid;
pub struct PaymentUseCases {
    pub(super) invoice_repo: Arc<dyn InvoiceRepository>,
    pub(super) payment_repo: Arc<dyn PaymentRepository>,
    pub(super) gateway_repo: Arc<dyn GatewayConfigRepository>,
    pub(super) sub_repo: Arc<dyn SubscriptionRepository>,
    pub(super) platform_sub_repo: Arc<dyn PlatformSubscriptionRepository>,
    pub(super) platform_webhook_uc: Arc<PlatformWebhookUseCases>,
    pub(super) webhook_repo: Arc<dyn WebhookEventRepository>,
    pub(super) idempotency_repo: Arc<dyn IdempotencyRepository>,
    pub(super) gateways: PaymentGatewayRegistry,
    pub(super) cipher: Arc<AesGcmSecretCipher>,
    pub(super) default_mp_base_url: Option<String>,
    pub(super) public_webhook_base_url: Option<String>,
    pub(super) outbound_webhook: OutboundWebhookConfig,
    pub(super) platform_collector_tenant_id: Option<Uuid>,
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

    pub(super) fn resolve_collector_tenant_id(
        &self,
        sub: &PlatformSubscription,
    ) -> Result<Uuid, AppError> {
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
}
