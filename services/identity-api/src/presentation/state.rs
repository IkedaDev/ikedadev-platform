use crate::application::use_cases::CustomerAuthService;
use crate::domain::repositories::{
    ApiKeyRepository, NoopTenantDeploymentRepository, NoopTenantWebhookRepository,
    TenantDeploymentRepository, TenantRepository, TenantUserRepository, TenantWebhookRepository,
};
use crate::domain::services::IdentityProviderPort;
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use ikeda_core::webhooks::{InMemoryWebhookScheduler, WebhookDelayScheduler};
use std::sync::Arc;

/// Shared application state for `identity-api`.
#[derive(Clone)]
pub struct AppState {
    pub tenant_repo: Arc<dyn TenantRepository>,
    pub user_repo: Arc<dyn TenantUserRepository>,
    pub api_key_repo: Arc<dyn ApiKeyRepository>,
    pub webhook_repo: Arc<dyn TenantWebhookRepository>,
    pub webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    pub deployment_repo: Arc<dyn TenantDeploymentRepository>,
    pub idp: Arc<dyn IdentityProviderPort>,
    pub customer_auth: Option<Arc<CustomerAuthService>>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
    /// Whether to trust `X-Forwarded-For` when extracting client IP for login rate limiting.
    pub trust_forwarded_for: bool,
}

impl AppState {
    /// Creates a new `AppState` with all required ports.
    #[must_use]
    pub fn new(
        tenant_repo: Arc<dyn TenantRepository>,
        user_repo: Arc<dyn TenantUserRepository>,
        api_key_repo: Arc<dyn ApiKeyRepository>,
        idp: Arc<dyn IdentityProviderPort>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
    ) -> Self {
        Self {
            tenant_repo,
            user_repo,
            api_key_repo,
            webhook_repo: Arc::new(NoopTenantWebhookRepository),
            webhook_scheduler: Arc::new(InMemoryWebhookScheduler::noop(None)),
            deployment_repo: Arc::new(NoopTenantDeploymentRepository),
            idp,
            customer_auth: None,
            api_key_validator,
            jwt_validator: None,
            trust_forwarded_for: false,
        }
    }

    /// Attaches tenant lifecycle webhook persistence and delayed scheduler.
    #[must_use]
    pub fn with_webhooks(
        mut self,
        webhook_repo: Arc<dyn TenantWebhookRepository>,
        webhook_scheduler: Arc<dyn WebhookDelayScheduler>,
    ) -> Self {
        self.webhook_repo = webhook_repo;
        self.webhook_scheduler = webhook_scheduler;
        self
    }

    /// Attaches tenant website deployment persistence.
    #[must_use]
    pub fn with_deployments(
        mut self,
        deployment_repo: Arc<dyn TenantDeploymentRepository>,
    ) -> Self {
        self.deployment_repo = deployment_repo;
        self
    }

    /// Attaches the B2C Customer Auth service.
    #[must_use]
    pub fn with_customer_auth(mut self, customer_auth: Arc<CustomerAuthService>) -> Self {
        self.customer_auth = Some(customer_auth);
        self
    }

    /// Attaches an optional JWT/JWKS validator for Bearer token authentication.
    #[must_use]
    pub fn with_jwt_validator(mut self, jwt_validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(jwt_validator);
        self
    }

    /// Controls whether `X-Forwarded-For` is trusted for login rate limiting.
    #[must_use]
    pub fn with_trust_forwarded_for(mut self, trust: bool) -> Self {
        self.trust_forwarded_for = trust;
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
