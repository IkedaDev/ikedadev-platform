use crate::domain::repositories::{OfferRepository, OfferWebhookRepository};
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use ikeda_core::webhooks::{InMemoryWebhookScheduler, WebhookDelayScheduler};
use std::sync::Arc;

/// Shared application state injected into Axum handlers.
#[derive(Clone)]
pub struct AppState {
    pub offer_repo: Arc<dyn OfferRepository>,
    pub webhook_repo: Arc<dyn OfferWebhookRepository>,
    pub webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
}

impl AppState {
    #[must_use]
    pub fn new(
        offer_repo: Arc<dyn OfferRepository>,
        webhook_repo: Arc<dyn OfferWebhookRepository>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
    ) -> Self {
        Self {
            offer_repo,
            webhook_repo,
            webhook_scheduler: Arc::new(InMemoryWebhookScheduler::noop(None)),
            api_key_validator,
            jwt_validator: None,
        }
    }

    #[must_use]
    pub fn with_webhook_scheduler(mut self, scheduler: Arc<dyn WebhookDelayScheduler>) -> Self {
        self.webhook_scheduler = scheduler;
        self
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
