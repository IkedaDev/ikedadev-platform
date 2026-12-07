use crate::application::use_cases::PlatformEnvEmailFallback;
use crate::domain::ports::{
    EmailDeliveryRepository, EmailProviderConfigRepository, EmailProviderRegistry,
    EmailTemplateRepository, IdempotencyRepository, SecretCipher,
};
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub config_repo: Arc<dyn EmailProviderConfigRepository>,
    pub template_repo: Arc<dyn EmailTemplateRepository>,
    pub delivery_repo: Arc<dyn EmailDeliveryRepository>,
    pub idempotency_repo: Arc<dyn IdempotencyRepository>,
    pub providers: EmailProviderRegistry,
    pub cipher: Arc<dyn SecretCipher>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
    pub platform_fallback: Option<PlatformEnvEmailFallback>,
    pub allow_insecure_smtp: bool,
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    #[must_use]
    pub fn new(
        config_repo: Arc<dyn EmailProviderConfigRepository>,
        template_repo: Arc<dyn EmailTemplateRepository>,
        delivery_repo: Arc<dyn EmailDeliveryRepository>,
        idempotency_repo: Arc<dyn IdempotencyRepository>,
        providers: EmailProviderRegistry,
        cipher: Arc<dyn SecretCipher>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
        platform_fallback: Option<PlatformEnvEmailFallback>,
        allow_insecure_smtp: bool,
    ) -> Self {
        Self {
            config_repo,
            template_repo,
            delivery_repo,
            idempotency_repo,
            providers,
            cipher,
            api_key_validator,
            jwt_validator: None,
            platform_fallback,
            allow_insecure_smtp,
        }
    }

    #[must_use]
    pub fn with_jwt_validator(mut self, validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(validator);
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
