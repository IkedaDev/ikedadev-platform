use crate::domain::repositories::{
    CatalogItemRepository, CatalogWebhookRepository, CategoryRepository,
};
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use ikeda_core::webhooks::{InMemoryWebhookScheduler, WebhookDelayScheduler};
use std::sync::Arc;

/// Shared application state for `catalog-api`.
#[derive(Clone)]
pub struct AppState {
    pub category_repo: Arc<dyn CategoryRepository>,
    pub item_repo: Arc<dyn CatalogItemRepository>,
    pub webhook_repo: Arc<dyn CatalogWebhookRepository>,
    pub webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
    pub allow_http_urls: bool,
}

impl AppState {
    pub fn new(
        category_repo: Arc<dyn CategoryRepository>,
        item_repo: Arc<dyn CatalogItemRepository>,
        webhook_repo: Arc<dyn CatalogWebhookRepository>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
    ) -> Self {
        Self {
            category_repo,
            item_repo,
            webhook_repo,
            webhook_scheduler: Arc::new(InMemoryWebhookScheduler::noop(None)),
            api_key_validator,
            jwt_validator: None,
            allow_http_urls: false,
        }
    }

    #[must_use]
    pub fn with_webhook_scheduler(
        mut self,
        webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ) -> Self {
        self.webhook_scheduler = webhook_scheduler;
        self
    }

    #[must_use]
    pub fn with_jwt_validator(mut self, jwt_validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(jwt_validator);
        self
    }

    #[must_use]
    pub fn with_allow_http_urls(mut self, allow_http_urls: bool) -> Self {
        self.allow_http_urls = allow_http_urls;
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
