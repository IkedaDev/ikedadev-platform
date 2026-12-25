use super::key_ring::RsaKeyRing;
use crate::domain::models::AuthUserInfo;
use crate::domain::services::{CustomerAccessTokenInput, TokenIssuerPort};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::ActorType;
use jsonwebtoken::{encode, jwk::JwkSet, Algorithm, Header};
use serde::Serialize;
use uuid::Uuid;

/// Default logical JWT issuer (topology-independent across microservices and monolith).
pub const DEFAULT_JWT_ISSUER: &str = "ikeda-identity";
/// Default access token lifetime (15 minutes).
pub const DEFAULT_ACCESS_TOKEN_TTL_SECS: u64 = 900;
/// Default refresh token lifetime (14 days).
pub const DEFAULT_REFRESH_TOKEN_TTL_SECS: u64 = 14 * 24 * 60 * 60;

/// Configuration for RS256 access token issuance.
#[derive(Debug, Clone)]
pub struct JwtIssuerConfig {
    pub issuer: String,
    pub audience: Option<String>,
    pub access_token_ttl_secs: u64,
    pub refresh_token_ttl_secs: u64,
}

impl Default for JwtIssuerConfig {
    fn default() -> Self {
        Self {
            issuer: DEFAULT_JWT_ISSUER.to_string(),
            audience: None,
            access_token_ttl_secs: DEFAULT_ACCESS_TOKEN_TTL_SECS,
            refresh_token_ttl_secs: DEFAULT_REFRESH_TOKEN_TTL_SECS,
        }
    }
}

impl JwtIssuerConfig {
    /// Loads issuer configuration from environment variables.
    #[must_use]
    pub fn from_env() -> Self {
        let issuer = std::env::var("JWT_ISSUER")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_JWT_ISSUER.to_string());
        let audience = std::env::var("JWT_AUDIENCE")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let access_token_ttl_secs = std::env::var("ACCESS_TOKEN_TTL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_ACCESS_TOKEN_TTL_SECS);
        let refresh_token_ttl_secs = std::env::var("REFRESH_TOKEN_TTL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_REFRESH_TOKEN_TTL_SECS);

        Self {
            issuer,
            audience,
            access_token_ttl_secs,
            refresh_token_ttl_secs,
        }
    }
}

#[derive(Debug, Serialize)]
struct NativeAccessTokenClaims<'a> {
    iss: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    aud: Option<&'a str>,
    sub: String,
    actor_type: &'static str,
    tenant_id: String,
    tenant_status: &'a str,
    suspension_reasons: &'a [String],
    scope: String,
    roles: &'a [String],
    features: &'a [String],
    email: &'a str,
    name: &'a str,
    iat: i64,
    exp: i64,
    jti: String,
}

#[derive(Debug, Serialize)]
struct CustomerAccessTokenClaims<'a> {
    iss: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    aud: Option<&'a str>,
    sub: String,
    actor_type: &'static str,
    tenant_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    crm_client_id: Option<String>,
    scope: &'static str,
    roles: [&'static str; 1],
    features: &'a [String],
    email: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    iat: i64,
    exp: i64,
    jti: String,
}

/// RS256 JWT token issuer backed by `RsaKeyRing`.
pub struct Rs256TokenIssuer {
    key_ring: RsaKeyRing,
    config: JwtIssuerConfig,
}

impl Rs256TokenIssuer {
    /// Creates a new RS256 token issuer.
    #[must_use]
    pub fn new(key_ring: RsaKeyRing, config: JwtIssuerConfig) -> Self {
        Self { key_ring, config }
    }

    /// Returns the configured logical issuer (`iss`).
    #[must_use]
    pub fn issuer(&self) -> &str {
        &self.config.issuer
    }

    /// Returns the configured optional audience (`aud`).
    #[must_use]
    pub fn audience(&self) -> Option<&str> {
        self.config.audience.as_deref()
    }
}

impl TokenIssuerPort for Rs256TokenIssuer {
    fn issue_access_token(&self, user: &AuthUserInfo) -> Result<(String, u64), AppError> {
        let now = Utc::now().timestamp();
        let ttl_i64 = i64::try_from(self.config.access_token_ttl_secs).unwrap_or(900);
        let claims = NativeAccessTokenClaims {
            iss: &self.config.issuer,
            aud: self.config.audience.as_deref(),
            sub: user.id.to_string(),
            actor_type: ActorType::TenantUser.as_str(),
            tenant_id: user.tenant_id.to_string(),
            tenant_status: &user.tenant_status,
            suspension_reasons: &user.suspension_reasons,
            scope: user.roles.join(" "),
            roles: &user.roles,
            features: &user.features,
            email: &user.email,
            name: &user.full_name,
            iat: now,
            exp: now.saturating_add(ttl_i64),
            jti: Uuid::new_v4().to_string(),
        };

        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.key_ring.primary_kid().to_string());

        let token = encode(&header, &claims, self.key_ring.encoding_key()).map_err(|e| {
            AppError::InternalServerError(format!("Failed to sign RS256 access token: {e}"))
        })?;

        Ok((token, self.config.access_token_ttl_secs))
    }

    fn issue_customer_access_token(
        &self,
        customer: &CustomerAccessTokenInput,
    ) -> Result<(String, u64), AppError> {
        let ttl_secs = customer.ttl_secs.clamp(60, 86_400);
        let now = Utc::now().timestamp();
        let ttl_i64 = i64::try_from(ttl_secs).unwrap_or(900);
        let claims = CustomerAccessTokenClaims {
            iss: &self.config.issuer,
            aud: self.config.audience.as_deref(),
            sub: customer.customer_account_id.to_string(),
            actor_type: ActorType::Customer.as_str(),
            tenant_id: customer.tenant_id.to_string(),
            crm_client_id: customer.crm_client_id.map(|id| id.to_string()),
            scope: "customer:self",
            roles: ["customer:self"],
            features: &customer.features,
            email: &customer.email,
            name: customer.full_name.as_deref(),
            iat: now,
            exp: now.saturating_add(ttl_i64),
            jti: Uuid::new_v4().to_string(),
        };

        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.key_ring.primary_kid().to_string());

        let token = encode(&header, &claims, self.key_ring.encoding_key()).map_err(|e| {
            AppError::InternalServerError(format!(
                "Failed to sign RS256 customer access token: {e}"
            ))
        })?;

        Ok((token, ttl_secs))
    }

    fn jwk_set(&self) -> JwkSet {
        self.key_ring.jwk_set()
    }

    fn refresh_token_ttl_secs(&self) -> u64 {
        self.config.refresh_token_ttl_secs
    }
}
