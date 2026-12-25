pub mod facebook;
pub mod google;

pub use facebook::{FacebookOAuthAdapter, FacebookOAuthEndpoints};
pub use google::{GoogleOAuthAdapter, GoogleOAuthEndpoints};

use crate::domain::services::OAuthProviderRegistry;
use ikeda_core::error::AppError;
use std::sync::Arc;
use std::time::Duration;

/// Builds a hardened `reqwest::Client` for server-to-server OAuth calls:
/// strictly disables HTTP redirects (`Policy::none()`) to mitigate SSRF/redirect leakage.
pub(crate) fn build_oauth_http_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| {
            AppError::InternalServerError(format!("Failed to build OAuth HTTP client: {e}"))
        })
}

/// Builds the default `OAuthProviderRegistry` with `google` and `facebook` adapters
/// configured strictly from server-side environment variables.
pub fn build_default_oauth_registry(
    google_endpoints: GoogleOAuthEndpoints,
    facebook_endpoints: FacebookOAuthEndpoints,
) -> Result<OAuthProviderRegistry, AppError> {
    let mut registry = OAuthProviderRegistry::new();
    registry.register(Arc::new(GoogleOAuthAdapter::new(google_endpoints)?));
    registry.register(Arc::new(FacebookOAuthAdapter::new(facebook_endpoints)?));
    Ok(registry)
}
