use super::build_oauth_http_client;
use crate::domain::services::{
    OAuthAuthorizationRequest, OAuthCodeExchangeRequest, OAuthProviderAdapter, OAuthUserProfile,
};
use async_trait::async_trait;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::Deserialize;
use url::Url;

pub const DEFAULT_GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const DEFAULT_GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const DEFAULT_GOOGLE_USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";

/// Server-only configurable Google OIDC endpoints (never configurable by tenant input).
#[derive(Debug, Clone)]
pub struct GoogleOAuthEndpoints {
    pub auth_url: String,
    pub token_url: String,
    pub userinfo_url: String,
}

impl Default for GoogleOAuthEndpoints {
    fn default() -> Self {
        Self {
            auth_url: DEFAULT_GOOGLE_AUTH_URL.to_string(),
            token_url: DEFAULT_GOOGLE_TOKEN_URL.to_string(),
            userinfo_url: DEFAULT_GOOGLE_USERINFO_URL.to_string(),
        }
    }
}

impl GoogleOAuthEndpoints {
    #[must_use]
    pub fn from_env() -> Self {
        Self {
            auth_url: std::env::var("OAUTH_GOOGLE_AUTH_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_GOOGLE_AUTH_URL.to_string()),
            token_url: std::env::var("OAUTH_GOOGLE_TOKEN_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_GOOGLE_TOKEN_URL.to_string()),
            userinfo_url: std::env::var("OAUTH_GOOGLE_USERINFO_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_GOOGLE_USERINFO_URL.to_string()),
        }
    }
}

#[derive(Debug, Deserialize)]
struct GoogleTokenResponse {
    access_token: String,
}

#[derive(Debug, Deserialize)]
struct GoogleUserInfo {
    sub: String,
    email: Option<String>,
    #[serde(default)]
    email_verified: bool,
    name: Option<String>,
    picture: Option<String>,
}

/// Google OIDC adapter using PKCE S256 + `state` + `nonce` and `redirect::Policy::none()`.
pub struct GoogleOAuthAdapter {
    endpoints: GoogleOAuthEndpoints,
    http: reqwest::Client,
}

impl GoogleOAuthAdapter {
    pub fn new(endpoints: GoogleOAuthEndpoints) -> Result<Self, AppError> {
        Ok(Self {
            endpoints,
            http: build_oauth_http_client()?,
        })
    }
}

#[async_trait]
impl OAuthProviderAdapter for GoogleOAuthAdapter {
    fn provider_id(&self) -> &'static str {
        "google"
    }

    fn default_scopes(&self) -> &'static [&'static str] {
        &["openid", "email", "profile"]
    }

    fn build_authorization_url(
        &self,
        req: &OAuthAuthorizationRequest<'_>,
    ) -> Result<String, AppError> {
        let mut url = Url::parse(&self.endpoints.auth_url).map_err(|e| {
            AppError::InternalServerError(format!("Invalid Google auth URL configuration: {e}"))
        })?;

        let scope_str = if req.scopes.is_empty() {
            self.default_scopes().join(" ")
        } else {
            req.scopes.join(" ")
        };

        url.query_pairs_mut()
            .append_pair("client_id", req.client_id)
            .append_pair("redirect_uri", req.redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", &scope_str)
            .append_pair("state", req.state)
            .append_pair("nonce", req.nonce)
            .append_pair("code_challenge", req.code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("prompt", "select_account");

        Ok(url.to_string())
    }

    async fn exchange_code_for_profile(
        &self,
        req: &OAuthCodeExchangeRequest<'_>,
    ) -> Result<OAuthUserProfile, AppError> {
        let token_res = self
            .http
            .post(&self.endpoints.token_url)
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", req.code),
                ("client_id", req.client_id),
                ("client_secret", req.client_secret),
                ("redirect_uri", req.redirect_uri),
                ("code_verifier", req.code_verifier),
            ])
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "Google OAuth token exchange transport failed");
                AppError::Unauthorized("Failed to exchange Google authorization code".to_string())
            })?;

        if !token_res.status().is_success() {
            tracing::warn!(status = %token_res.status(), "Google OAuth token exchange rejected");
            return Err(AppError::Unauthorized(
                "Invalid or expired Google authorization code".to_string(),
            ));
        }

        let token_body: GoogleTokenResponse = token_res.json().await.map_err(|e| {
            tracing::warn!(error = %e, "Failed to parse Google OAuth token response");
            AppError::Unauthorized("Invalid response from Google OAuth token endpoint".to_string())
        })?;

        let userinfo_res = self
            .http
            .get(&self.endpoints.userinfo_url)
            .bearer_auth(&token_body.access_token)
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "Google OIDC userinfo request failed");
                AppError::Unauthorized("Failed to fetch Google user profile".to_string())
            })?;

        if !userinfo_res.status().is_success() {
            tracing::warn!(status = %userinfo_res.status(), "Google OIDC userinfo rejected");
            return Err(AppError::Unauthorized(
                "Unable to retrieve Google user profile".to_string(),
            ));
        }

        let info: GoogleUserInfo = userinfo_res.json().await.map_err(|e| {
            tracing::warn!(error = %e, "Failed to parse Google userinfo payload");
            AppError::Unauthorized("Invalid userinfo response from Google".to_string())
        })?;

        let email = info
            .email
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| {
                AppError::validation(
                    "Google account did not return an email address",
                    [ValidationErrorDetail::new(
                        "email",
                        "An email address from Google is required to sign in",
                    )
                    .with_code("OAUTH_EMAIL_REQUIRED")],
                )
            })?;

        if info.sub.trim().is_empty() {
            return Err(AppError::Unauthorized(
                "Google userinfo missing subject identifier".to_string(),
            ));
        }

        Ok(OAuthUserProfile {
            provider_subject: info.sub.trim().to_string(),
            email,
            email_verified: info.email_verified,
            full_name: info
                .name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            avatar_url: info
                .picture
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        })
    }
}
