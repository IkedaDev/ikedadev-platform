use async_trait::async_trait;
use ikeda_core::error::AppError;
use std::collections::HashMap;
use std::sync::Arc;

/// Normalized user profile returned by an external OAuth/OIDC provider after code exchange.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OAuthUserProfile {
    /// Stable provider-scoped subject identifier (`sub` in OIDC, `id` in Graph API).
    pub provider_subject: String,
    /// User email returned by the provider (required by `customer_auth`).
    pub email: String,
    /// Whether the provider cryptographically/authoritatively certifies email ownership.
    /// Auto-linking to an existing account by email is ONLY allowed when `true`.
    pub email_verified: bool,
    pub full_name: Option<String>,
    pub avatar_url: Option<String>,
}

/// Parameters for building an OAuth 2.0 / OIDC authorization URL with PKCE S256.
#[derive(Debug, Clone)]
pub struct OAuthAuthorizationRequest<'a> {
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub nonce: &'a str,
    pub code_challenge: &'a str,
    pub scopes: &'a [String],
}

/// Parameters for server-to-server authorization code exchange with PKCE verifier.
#[derive(Debug, Clone)]
pub struct OAuthCodeExchangeRequest<'a> {
    pub client_id: &'a str,
    pub client_secret: &'a str,
    pub code: &'a str,
    pub redirect_uri: &'a str,
    pub code_verifier: &'a str,
}

/// Extensible port for social OAuth / OIDC identity providers (Google, Facebook, Apple, etc.).
#[async_trait]
pub trait OAuthProviderAdapter: Send + Sync {
    /// Canonical lowercase provider key (e.g. `"google"`, `"facebook"`).
    fn provider_id(&self) -> &'static str;

    /// Default OAuth scopes requested when the tenant does not override `scopes`.
    fn default_scopes(&self) -> &'static [&'static str];

    /// Constructs the provider authorization URL using PKCE S256, `state`, and `nonce`.
    fn build_authorization_url(
        &self,
        req: &OAuthAuthorizationRequest<'_>,
    ) -> Result<String, AppError>;

    /// Exchanges the authorization `code` + PKCE `code_verifier` server-to-server and fetches
    /// the normalized user profile.
    async fn exchange_code_for_profile(
        &self,
        req: &OAuthCodeExchangeRequest<'_>,
    ) -> Result<OAuthUserProfile, AppError>;
}

/// Extensible registry of supported OAuth providers (no schema changes needed to add new providers).
#[derive(Clone, Default)]
pub struct OAuthProviderRegistry {
    providers: HashMap<String, Arc<dyn OAuthProviderAdapter>>,
}

impl OAuthProviderRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            providers: HashMap::new(),
        }
    }

    pub fn register(&mut self, adapter: Arc<dyn OAuthProviderAdapter>) {
        self.providers
            .insert(adapter.provider_id().to_ascii_lowercase(), adapter);
    }

    #[must_use]
    pub fn get(&self, provider: &str) -> Option<Arc<dyn OAuthProviderAdapter>> {
        self.providers
            .get(&provider.trim().to_ascii_lowercase())
            .cloned()
    }

    #[must_use]
    pub fn is_supported(&self, provider: &str) -> bool {
        self.providers
            .contains_key(&provider.trim().to_ascii_lowercase())
    }

    #[must_use]
    pub fn supported_providers(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.providers.keys().cloned().collect();
        keys.sort();
        keys
    }
}
