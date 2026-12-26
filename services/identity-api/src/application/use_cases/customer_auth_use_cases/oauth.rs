use super::{
    compute_pkce_s256_challenge, generate_opaque_token, sha256_hex, CustomerAuthError,
    CustomerAuthService,
};
use crate::domain::models::{
    validate_redirect_uri, ClientMeta, CustomerAuthTokenResponse, CustomerOAuthStartResponse,
    OAUTH_STATE_TTL_SECS,
};
use crate::domain::repositories::{CreateCustomerAccountData, InsertCustomerOAuthStateData};
use crate::domain::services::{OAuthAuthorizationRequest, OAuthCodeExchangeRequest};
use chrono::{Duration, Utc};
use ikeda_core::error::AppError;
use serde::Deserialize;
use utoipa::ToSchema;

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerOAuthStartCommand {
    pub redirect_uri: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerOAuthExchangeCommand {
    pub code: String,
    pub state: String,
}

impl CustomerAuthService {
    /// Initiates a PKCE S256 OAuth 2.0 / OIDC authorization flow for a tenant-configured provider.
    pub async fn oauth_start(
        &self,
        tenant_slug: &str,
        provider: &str,
        cmd: CustomerOAuthStartCommand,
    ) -> Result<CustomerOAuthStartResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let provider_key = provider.trim().to_ascii_lowercase();

        let adapter = self.oauth_registry.get(&provider_key).ok_or_else(|| {
            AppError::BadRequest(format!("Unsupported OAuth provider '{provider_key}'"))
        })?;

        let cfg = self.load_effective_config(tenant.tenant_id).await?;
        let validated_redirect_uri = validate_redirect_uri(
            &cmd.redirect_uri,
            &cfg.allowed_redirect_origins,
            self.allow_insecure_http_urls,
        )?;

        let provider_cfg = self
            .repo
            .get_oauth_provider(tenant.tenant_id, &provider_key)
            .await?
            .filter(|p| p.is_enabled)
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "OAuth provider '{provider_key}' is not enabled for this tenant"
                ))
            })?;

        let raw_state = generate_opaque_token(32);
        let state_hash = sha256_hex(&raw_state);
        let nonce = generate_opaque_token(24);
        let code_verifier = generate_opaque_token(48);
        let code_challenge = compute_pkce_s256_challenge(&code_verifier);

        let pkce_verifier_encrypted = self
            .cipher
            .encrypt_json_envelope(&serde_json::json!({ "code_verifier": code_verifier }))?;
        let expires_at = Utc::now() + Duration::seconds(OAUTH_STATE_TTL_SECS);

        self.repo
            .insert_oauth_state(
                tenant.tenant_id,
                InsertCustomerOAuthStateData {
                    state_hash,
                    provider: provider_key.clone(),
                    pkce_verifier_encrypted,
                    nonce: nonce.clone(),
                    redirect_uri: validated_redirect_uri.clone(),
                    expires_at,
                },
            )
            .await?;

        let authorization_url = adapter.build_authorization_url(&OAuthAuthorizationRequest {
            client_id: &provider_cfg.client_id,
            redirect_uri: &validated_redirect_uri,
            state: &raw_state,
            nonce: &nonce,
            code_challenge: &code_challenge,
            scopes: &provider_cfg.scopes,
        })?;

        Ok(CustomerOAuthStartResponse {
            authorization_url,
            state: raw_state,
            expires_in: u64::try_from(OAUTH_STATE_TTL_SECS).unwrap_or(600),
        })
    }

    /// Atomically consumes the OAuth PKCE state, exchanges `code` server-to-server with the
    /// external provider, enforces anti-Account Takeover and `allow_self_registration`, and
    /// issues customer JWT + refresh tokens.
    pub async fn oauth_exchange(
        &self,
        tenant_slug: &str,
        provider: &str,
        cmd: CustomerOAuthExchangeCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let provider_key = provider.trim().to_ascii_lowercase();

        let adapter = self.oauth_registry.get(&provider_key).ok_or_else(|| {
            AppError::BadRequest(format!("Unsupported OAuth provider '{provider_key}'"))
        })?;

        let code = cmd.code.trim();
        let raw_state = cmd.state.trim();
        if code.is_empty() || raw_state.is_empty() {
            return Err(AppError::BadRequest("code and state are required".to_string()).into());
        }

        let state_hash = sha256_hex(raw_state);
        let consumed_state = self
            .repo
            .consume_oauth_state(tenant.tenant_id, &provider_key, &state_hash)
            .await?
            .ok_or_else(|| {
                AppError::Unauthorized("Invalid, expired, or already used OAuth state".to_string())
            })?;

        let provider_cfg = self
            .repo
            .get_oauth_provider(tenant.tenant_id, &provider_key)
            .await?
            .filter(|p| p.is_enabled)
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "OAuth provider '{provider_key}' is not enabled for this tenant"
                ))
            })?;

        let secret_json = self
            .cipher
            .decrypt_json_envelope(&provider_cfg.client_secret_encrypted)?;
        let client_secret = secret_json
            .get("client_secret")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| {
                AppError::InternalServerError(
                    "Corrupted OAuth provider client_secret envelope".to_string(),
                )
            })?;

        let pkce_json = self
            .cipher
            .decrypt_json_envelope(&consumed_state.pkce_verifier_encrypted)?;
        let code_verifier = pkce_json
            .get("code_verifier")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| {
                AppError::InternalServerError("Corrupted OAuth PKCE verifier envelope".to_string())
            })?;

        let profile = adapter
            .exchange_code_for_profile(&OAuthCodeExchangeRequest {
                client_id: &provider_cfg.client_id,
                client_secret,
                code,
                redirect_uri: &consumed_state.redirect_uri,
                code_verifier,
            })
            .await?;

        let cfg = self.load_effective_config(tenant.tenant_id).await?;

        // 1. Existing linked identity (same provider + provider_subject)
        if let Some(existing_by_identity) = self
            .repo
            .find_account_by_identity(tenant.tenant_id, &provider_key, &profile.provider_subject)
            .await?
        {
            if !existing_by_identity.is_active || existing_by_identity.deleted_at.is_some() {
                return Err(AppError::Unauthorized(
                    "Customer account is inactive or deleted".to_string(),
                )
                .into());
            }
            return self
                .issue_session_tokens(
                    tenant.tenant_id,
                    &tenant.tenant_features,
                    &cfg,
                    existing_by_identity,
                    meta,
                )
                .await;
        }

        // 2. Existing account with matching email -> Anti-Account Takeover check!
        if let Some(existing_by_email) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &profile.email)
            .await?
        {
            if !existing_by_email.is_active || existing_by_email.deleted_at.is_some() {
                return Err(AppError::Unauthorized(
                    "Customer account is inactive or deleted".to_string(),
                )
                .into());
            }

            if !profile.email_verified {
                return Err(AppError::ConflictWithCode {
                    code: "ACCOUNT_LINK_REQUIRED".to_string(),
                    message: format!(
                        "An account with email '{}' already exists and '{}' did not verify email ownership. Sign in with your existing method first.",
                        profile.email, provider_key
                    ),
                    details: serde_json::json!({
                        "provider": provider_key,
                        "email": profile.email,
                    }),
                }
                .into());
            }

            self.repo
                .link_identity(
                    tenant.tenant_id,
                    existing_by_email.id,
                    &provider_key,
                    &profile.provider_subject,
                    Some(&profile.email),
                    profile.email_verified,
                )
                .await?;

            if existing_by_email.email_verified_at.is_none() {
                self.repo
                    .mark_email_verified(tenant.tenant_id, existing_by_email.id)
                    .await?;
            }

            let fresh = self
                .repo
                .find_account_by_id(tenant.tenant_id, existing_by_email.id)
                .await?
                .unwrap_or(existing_by_email);

            return self
                .issue_session_tokens(tenant.tenant_id, &tenant.tenant_features, &cfg, fresh, meta)
                .await;
        }

        // 3. Brand new customer via OAuth -> enforce allow_self_registration!
        if !cfg.allow_self_registration {
            return Err(CustomerAuthError::ForbiddenWithCode {
                code: "SELF_REGISTRATION_DISABLED",
                message: "Self-registration is disabled for this tenant".to_string(),
            });
        }

        let email_verified_at = if profile.email_verified {
            Some(Utc::now())
        } else {
            None
        };

        let new_account = self
            .repo
            .create_account(
                tenant.tenant_id,
                CreateCustomerAccountData {
                    email: profile.email.clone(),
                    password_hash: None,
                    full_name: profile.full_name,
                    avatar_url: profile.avatar_url,
                    email_verified_at,
                    crm_client_id: None,
                    metadata: serde_json::json!({}),
                },
            )
            .await?;

        self.repo
            .link_identity(
                tenant.tenant_id,
                new_account.id,
                &provider_key,
                &profile.provider_subject,
                Some(&profile.email),
                profile.email_verified,
            )
            .await?;

        self.issue_session_tokens(
            tenant.tenant_id,
            &tenant.tenant_features,
            &cfg,
            new_account,
            meta,
        )
        .await
    }
}
