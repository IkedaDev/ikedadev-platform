use crate::domain::repositories::{ClientRepository, ClientTagRepository, CustomFieldRepository};
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use std::sync::Arc;

/// Shared application state for `crm-api`.
#[derive(Clone)]
pub struct AppState {
    /// Injected client repository port.
    pub client_repo: Arc<dyn ClientRepository>,
    /// Injected custom field definition repository port.
    pub custom_field_repo: Arc<dyn CustomFieldRepository>,
    /// Injected tag catalog repository port.
    pub tag_repo: Arc<dyn ClientTagRepository>,
    /// Injected API key validator port for M2M authentication.
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    /// Optional JWT/JWKS validator port for RS256 Bearer authentication.
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
}

impl AppState {
    /// Creates a new `AppState` instance.
    pub fn new(
        client_repo: Arc<dyn ClientRepository>,
        custom_field_repo: Arc<dyn CustomFieldRepository>,
        tag_repo: Arc<dyn ClientTagRepository>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
    ) -> Self {
        Self {
            client_repo,
            custom_field_repo,
            tag_repo,
            api_key_validator,
            jwt_validator: None,
        }
    }

    /// Attaches an optional JWT/JWKS validator.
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
