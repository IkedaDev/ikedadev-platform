use crate::application::use_cases::{
    gateway_use_cases::GatewayUseCases,
    invoice_use_cases::InvoiceUseCases,
    payment_use_cases::{OutboundWebhookConfig, PaymentUseCases},
    plan_use_cases::PlanUseCases,
    platform_subscription_use_cases::PlatformSubscriptionUseCases,
    platform_webhook_use_cases::PlatformWebhookUseCases,
    subscription_use_cases::SubscriptionUseCases,
};
use crate::domain::ports::PaymentGatewayRegistry;
use crate::domain::repositories::{
    GatewayConfigRepository, IdempotencyRepository, InvoiceRepository, PaymentRepository,
    PlanRepository, PlatformBillingWebhookRepository, PlatformSubscriptionRepository,
    SubscriptionRepository, WebhookEventRepository,
};
use axum::extract::FromRef;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub gateway_uc: Arc<GatewayUseCases>,
    pub plan_uc: Arc<PlanUseCases>,
    pub subscription_uc: Arc<SubscriptionUseCases>,
    pub platform_sub_uc: Arc<PlatformSubscriptionUseCases>,
    pub platform_webhook_uc: Arc<PlatformWebhookUseCases>,
    pub invoice_uc: Arc<InvoiceUseCases>,
    pub payment_uc: Arc<PaymentUseCases>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    #[must_use]
    pub fn new(
        gateway_repo: Arc<dyn GatewayConfigRepository>,
        plan_repo: Arc<dyn PlanRepository>,
        sub_repo: Arc<dyn SubscriptionRepository>,
        platform_sub_repo: Arc<dyn PlatformSubscriptionRepository>,
        platform_webhook_repo: Arc<dyn PlatformBillingWebhookRepository>,
        invoice_repo: Arc<dyn InvoiceRepository>,
        payment_repo: Arc<dyn PaymentRepository>,
        webhook_repo: Arc<dyn WebhookEventRepository>,
        idempotency_repo: Arc<dyn IdempotencyRepository>,
        gateways: PaymentGatewayRegistry,
        cipher: Arc<AesGcmSecretCipher>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
        default_mp_base_url: Option<String>,
        public_webhook_base_url: Option<String>,
        outbound_webhook: OutboundWebhookConfig,
        platform_collector_tenant_id: Option<uuid::Uuid>,
    ) -> Self {
        let allow_insecure_http = outbound_webhook.allow_insecure_http;
        let gateway_uc = Arc::new(GatewayUseCases::new(gateway_repo.clone(), cipher.clone()));
        let plan_uc = Arc::new(PlanUseCases::new(plan_repo.clone()));
        let subscription_uc = Arc::new(SubscriptionUseCases::new(
            sub_repo.clone(),
            plan_repo,
            gateway_repo.clone(),
            idempotency_repo.clone(),
            gateways.clone(),
            cipher.clone(),
            default_mp_base_url.clone(),
        ));
        let platform_webhook_uc = Arc::new(
            PlatformWebhookUseCases::new(platform_webhook_repo, allow_insecure_http)
                .with_global_outbound(
                    outbound_webhook.url.clone(),
                    outbound_webhook.secret.clone(),
                )
                .with_qstash(
                    outbound_webhook.qstash_token.clone(),
                    outbound_webhook.qstash_base_url.clone(),
                ),
        );
        let platform_sub_uc = Arc::new(
            PlatformSubscriptionUseCases::new(
                platform_sub_repo.clone(),
                platform_webhook_uc.clone(),
            )
            .with_collector_tenant_id(platform_collector_tenant_id),
        );
        let invoice_uc = Arc::new(InvoiceUseCases::new(
            invoice_repo.clone(),
            idempotency_repo.clone(),
        ));
        let payment_uc = Arc::new(PaymentUseCases::new(
            invoice_repo,
            payment_repo,
            gateway_repo,
            sub_repo,
            platform_sub_repo,
            platform_webhook_uc.clone(),
            webhook_repo,
            idempotency_repo,
            gateways,
            cipher,
            default_mp_base_url,
            public_webhook_base_url,
            outbound_webhook,
            platform_collector_tenant_id,
        ));

        Self {
            gateway_uc,
            plan_uc,
            subscription_uc,
            platform_sub_uc,
            platform_webhook_uc,
            invoice_uc,
            payment_uc,
            api_key_validator,
            jwt_validator: None,
        }
    }

    #[must_use]
    pub fn with_jwt_validator(mut self, jwt_validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(jwt_validator);
        self
    }
}

impl FromRef<AppState> for Arc<dyn ApiKeyValidator> {
    fn from_ref(state: &AppState) -> Self {
        state.api_key_validator.clone()
    }
}

impl FromRef<AppState> for Option<Arc<dyn JwtValidator>> {
    fn from_ref(state: &AppState) -> Self {
        state.jwt_validator.clone()
    }
}
