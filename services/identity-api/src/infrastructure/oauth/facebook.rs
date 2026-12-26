use super::build_oauth_http_client;
use crate::domain::services::{
    OAuthAuthorizationRequest, OAuthCodeExchangeRequest, OAuthProviderAdapter, OAuthUserProfile,
};
use async_trait::async_trait;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::Deserialize;
use url::Url;

pub const DEFAULT_FACEBOOK_AUTH_URL: &str = "https://www.facebook.com/v21.0/dialog/oauth";
pub const DEFAULT_FACEBOOK_TOKEN_URL: &str = "https://graph.facebook.com/v21.0/oauth/access_token";
pub const DEFAULT_FACEBOOK_USERINFO_URL: &str = "https://graph.facebook.com/v21.0/me";

/// Server-only configurable Facebook Graph API endpoints (never configurable by tenant input).
#[derive(Debug, Clone)]
pub struct FacebookOAuthEndpoints {
    pub auth_url: String,
    pub token_url: String,
    pub userinfo_url: String,
}

impl Default for FacebookOAuthEndpoints {
    fn default() -> Self {
        Self {
            auth_url: DEFAULT_FACEBOOK_AUTH_URL.to_string(),
            token_url: DEFAULT_FACEBOOK_TOKEN_URL.to_string(),
            userinfo_url: DEFAULT_FACEBOOK_USERINFO_URL.to_string(),
        }
    }
}

impl FacebookOAuthEndpoints {
    #[must_use]
    pub fn from_env() -> Self {
        Self {
            auth_url: std::env::var("OAUTH_FACEBOOK_AUTH_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_FACEBOOK_AUTH_URL.to_string()),
            token_url: std::env::var("OAUTH_FACEBOOK_TOKEN_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_FACEBOOK_TOKEN_URL.to_string()),
            userinfo_url: std::env::var("OAUTH_FACEBOOK_USERINFO_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_FACEBOOK_USERINFO_URL.to_string()),
        }
    }
}

#[derive(Debug, Deserialize)]
struct FacebookTokenResponse {
    access_token: String,
}

#[derive(Debug, Deserialize)]
struct FacebookPictureData {
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FacebookPicture {
    data: Option<FacebookPictureData>,
}

#[derive(Debug, Deserialize)]
struct FacebookUserInfo {
    id: String,
    name: Option<String>,
    email: Option<String>,
    picture: Option<FacebookPicture>,
}

/// Facebook Graph API OAuth adapter using PKCE S256 + `state` and `redirect::Policy::none()`.
///
/// Security notes:
/// - If Graph API does not return an `email`, fails with `422` (`OAUTH_EMAIL_REQUIRED`).
/// - Conservatively sets `email_verified = false` because Graph API does not provide a
///   cryptographically verifiable email-verification guarantee; existing accounts with the same
///   email will therefore return `409 ACCOUNT_LINK_REQUIRED` to prevent Account Takeover.
pub struct FacebookOAuthAdapter {
    endpoints: FacebookOAuthEndpoints,
    http: reqwest::Client,
}

impl FacebookOAuthAdapter {
    pub fn new(endpoints: FacebookOAuthEndpoints) -> Result<Self, AppError> {
        Ok(Self {
            endpoints,
            http: build_oauth_http_client()?,
        })
    }
}

#[async_trait]
impl OAuthProviderAdapter for FacebookOAuthAdapter {
    fn provider_id(&self) -> &'static str {
        "facebook"
    }

    fn default_scopes(&self) -> &'static [&'static str] {
        &["email", "public_profile"]
    }

    fn build_authorization_url(
        &self,
        req: &OAuthAuthorizationRequest<'_>,
    ) -> Result<String, AppError> {
        let mut url = Url::parse(&self.endpoints.auth_url).map_err(|e| {
            AppError::InternalServerError(format!("Invalid Facebook auth URL configuration: {e}"))
        })?;

        let scope_str = if req.scopes.is_empty() {
            self.default_scopes().join(",")
        } else {
            req.scopes.join(",")
        };

        url.query_pairs_mut()
            .append_pair("client_id", req.client_id)
            .append_pair("redirect_uri", req.redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", &scope_str)
            .append_pair("state", req.state)
            .append_pair("code_challenge", req.code_challenge)
            .append_pair("code_challenge_method", "S256");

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
                ("code", req.code),
                ("client_id", req.client_id),
                ("client_secret", req.client_secret),
                ("redirect_uri", req.redirect_uri),
                ("code_verifier", req.code_verifier),
            ])
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "Facebook OAuth token exchange transport failed");
                AppError::Unauthorized("Failed to exchange Facebook authorization code".to_string())
            })?;

        if !token_res.status().is_success() {
            tracing::warn!(status = %token_res.status(), "Facebook OAuth token exchange rejected");
            return Err(AppError::Unauthorized(
                "Invalid or expired Facebook authorization code".to_string(),
            ));
        }

        let token_body: FacebookTokenResponse = token_res.json().await.map_err(|e| {
            tracing::warn!(error = %e, "Failed to parse Facebook OAuth token response");
            AppError::Unauthorized(
                "Invalid response from Facebook OAuth token endpoint".to_string(),
            )
        })?;

        let mut userinfo_url = Url::parse(&self.endpoints.userinfo_url).map_err(|e| {
            AppError::InternalServerError(format!(
                "Invalid Facebook userinfo URL configuration: {e}"
            ))
        })?;
        userinfo_url
            .query_pairs_mut()
            .append_pair("fields", "id,name,email,picture.type(large)");

        let userinfo_res = self
            .http
            .get(userinfo_url)
            .bearer_auth(&token_body.access_token)
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "Facebook Graph API /me request failed");
                AppError::Unauthorized("Failed to fetch Facebook user profile".to_string())
            })?;

        if !userinfo_res.status().is_success() {
            tracing::warn!(status = %userinfo_res.status(), "Facebook Graph API /me rejected");
            return Err(AppError::Unauthorized(
                "Unable to retrieve Facebook user profile".to_string(),
            ));
        }

        let info: FacebookUserInfo = userinfo_res.json().await.map_err(|e| {
            tracing::warn!(error = %e, "Failed to parse Facebook userinfo payload");
            AppError::Unauthorized("Invalid userinfo response from Facebook".to_string())
        })?;

        let email = info
            .email
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| {
                AppError::validation(
                    "Facebook account did not return an email address",
                    [ValidationErrorDetail::new(
                        "email",
                        "An email address from Facebook is required to sign in",
                    )
                    .with_code("OAUTH_EMAIL_REQUIRED")],
                )
            })?;

        if info.id.trim().is_empty() {
            return Err(AppError::Unauthorized(
                "Facebook profile missing user id".to_string(),
            ));
        }

        let avatar_url = info
            .picture
            .and_then(|p| p.data)
            .and_then(|d| d.url)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        Ok(OAuthUserProfile {
            provider_subject: info.id.trim().to_string(),
            email,
            // Conservative: Graph API does not guarantee cryptographic email verification.
            email_verified: false,
            full_name: info
                .name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            avatar_url,
        })
    }
}
