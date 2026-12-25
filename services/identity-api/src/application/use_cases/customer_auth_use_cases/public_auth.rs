use super::{
    generate_opaque_token, normalize_and_validate_email, sha256_hex, validate_password_policy,
    CustomerAuthError, CustomerAuthService,
};
use crate::domain::models::{
    ClientMeta, CustomerAccountView, CustomerAuthPublicConfig, CustomerAuthTokenResponse,
    PublicOAuthProviderInfo, RotateCustomerRefreshOutcome, FEATURE_CUSTOMER_AUTH,
};
use crate::domain::repositories::{CreateCustomerAccountData, UpdateCustomerProfileData};
use crate::domain::services::CustomerAccessTokenInput;
use chrono::{Duration, Utc};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{resolve_enabled_features_from_json, CustomerContext};
use serde::Deserialize;
use utoipa::ToSchema;

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerRegisterCommand {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub full_name: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerLoginCommand {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerRefreshCommand {
    pub refresh_token: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerLogoutCommand {
    pub refresh_token: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpdateCustomerProfileCommand {
    #[serde(default)]
    pub full_name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

impl CustomerAuthService {
    /// Returns sanitized public B2C authentication discovery configuration for a tenant.
    pub async fn get_public_config(
        &self,
        tenant_slug: &str,
    ) -> Result<CustomerAuthPublicConfig, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let cfg = self.load_effective_config(tenant.tenant_id).await?;
        let providers = self.repo.list_oauth_providers(tenant.tenant_id).await?;

        let oauth_providers = providers
            .into_iter()
            .filter(|p| p.is_enabled && self.oauth_registry.is_supported(&p.provider))
            .map(|p| PublicOAuthProviderInfo {
                provider: p.provider,
                is_enabled: p.is_enabled,
            })
            .collect();

        Ok(CustomerAuthPublicConfig {
            tenant_slug: tenant.tenant_slug,
            tenant_name: tenant.tenant_name,
            allow_self_registration: cfg.allow_self_registration,
            password_enabled: cfg.password_enabled,
            otp_enabled: cfg.otp_enabled,
            require_email_verification: cfg.require_email_verification,
            oauth_providers,
        })
    }

    /// Registers a new B2C customer account with email + password (Argon2id).
    pub async fn register(
        &self,
        tenant_slug: &str,
        cmd: CustomerRegisterCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let cfg = self.load_effective_config(tenant.tenant_id).await?;

        if !cfg.allow_self_registration {
            return Err(CustomerAuthError::ForbiddenWithCode {
                code: "SELF_REGISTRATION_DISABLED",
                message: "Self-registration is disabled for this tenant".to_string(),
            });
        }
        if !cfg.password_enabled {
            return Err(AppError::Forbidden(
                "Password authentication is disabled for this tenant".to_string(),
            )
            .into());
        }

        let email = normalize_and_validate_email(&cmd.email)?;
        validate_password_policy(&cmd.password)?;

        let rate_key = format!("cust:reg:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let password_hash = self.hasher.hash_password(&cmd.password).await?;
        let full_name = cmd
            .full_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let metadata = cmd.metadata.unwrap_or_else(|| serde_json::json!({}));

        let account = match self
            .repo
            .create_account(
                tenant.tenant_id,
                CreateCustomerAccountData {
                    email,
                    password_hash: Some(password_hash),
                    full_name,
                    avatar_url: None,
                    email_verified_at: None,
                    crm_client_id: None,
                    metadata,
                },
            )
            .await
        {
            Ok(acc) => acc,
            Err(err) => {
                self.record_rate_limit_failure(meta, &rate_key);
                return Err(err.into());
            }
        };

        self.record_rate_limit_success(&rate_key);
        self.issue_session_tokens(
            tenant.tenant_id,
            &tenant.tenant_features,
            &cfg,
            account,
            meta,
        )
        .await
    }

    /// Authenticates an existing B2C customer with email + password (constant-time dummy Argon2id
    /// against timing attacks).
    pub async fn login(
        &self,
        tenant_slug: &str,
        cmd: CustomerLoginCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let cfg = self.load_effective_config(tenant.tenant_id).await?;

        if !cfg.password_enabled {
            return Err(AppError::Forbidden(
                "Password authentication is disabled for this tenant".to_string(),
            )
            .into());
        }

        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:login:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let account_opt = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?;

        let Some(account) = account_opt else {
            let _ = self.hasher.verify_dummy(&cmd.password).await;
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid email or password".to_string()).into());
        };

        if !account.is_active || account.deleted_at.is_some() {
            let _ = self.hasher.verify_dummy(&cmd.password).await;
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid email or password".to_string()).into());
        }

        let Some(ref stored_hash) = account.password_hash else {
            let _ = self.hasher.verify_dummy(&cmd.password).await;
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid email or password".to_string()).into());
        };

        let verified = self
            .hasher
            .verify_password(&cmd.password, stored_hash)
            .await?;
        if !verified {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid email or password".to_string()).into());
        }

        if cfg.require_email_verification && account.email_verified_at.is_none() {
            return Err(CustomerAuthError::ForbiddenWithCode {
                code: "EMAIL_NOT_VERIFIED",
                message: "Email address must be verified before signing in".to_string(),
            });
        }

        self.record_rate_limit_success(&rate_key);
        self.issue_session_tokens(
            tenant.tenant_id,
            &tenant.tenant_features,
            &cfg,
            account,
            meta,
        )
        .await
    }

    /// Rotates a B2C customer refresh token, enforcing family reuse revocation, active account check,
    /// and fresh `crm_client_id` / `tenant_features` reload from DB.
    pub async fn refresh(
        &self,
        cmd: CustomerRefreshCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let raw_token = cmd.refresh_token.trim();
        if raw_token.is_empty() {
            return Err(
                AppError::Unauthorized("Invalid or expired refresh token".to_string()).into(),
            );
        }

        let old_hash = sha256_hex(raw_token);
        let resolved = self
            .repo
            .resolve_refresh_token_tenant(&old_hash)
            .await?
            .ok_or_else(|| {
                AppError::Unauthorized("Invalid or expired refresh token".to_string())
            })?;

        let cfg = self.load_effective_config(resolved.tenant_id).await?;
        let new_raw = generate_opaque_token(32);
        let new_hash = sha256_hex(&new_raw);
        let refresh_days = i64::from(cfg.refresh_token_ttl_days.clamp(1, 365));
        let new_expires_at = Utc::now() + Duration::days(refresh_days);
        let device_info = serde_json::json!({
            "ip_address": meta.ip_address,
            "user_agent": meta.user_agent,
        });

        let account_id = match self
            .repo
            .rotate_refresh_token(
                resolved.tenant_id,
                &old_hash,
                &new_hash,
                new_expires_at,
                device_info,
            )
            .await?
        {
            RotateCustomerRefreshOutcome::Rotated {
                customer_account_id,
                ..
            } => customer_account_id,
            RotateCustomerRefreshOutcome::ReuseDetected { token_family_id } => {
                tracing::warn!(
                    tenant_id = %resolved.tenant_id,
                    token_family_id = %token_family_id,
                    "Customer refresh token reuse detected; entire token family revoked"
                );
                return Err(
                    AppError::Unauthorized("Invalid or expired refresh token".to_string()).into(),
                );
            }
            RotateCustomerRefreshOutcome::InvalidOrExpired => {
                return Err(
                    AppError::Unauthorized("Invalid or expired refresh token".to_string()).into(),
                );
            }
        };

        let account = self
            .repo
            .find_account_by_id(resolved.tenant_id, account_id)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none());

        let Some(account) = account else {
            // Account was suspended or soft-deleted -> revoke newly issued token as well
            let _ = self
                .repo
                .revoke_all_refresh_tokens_for_account(resolved.tenant_id, account_id)
                .await;
            return Err(AppError::Unauthorized(
                "Customer account is inactive or deleted".to_string(),
            )
            .into());
        };

        let mut features: Vec<String> =
            resolve_enabled_features_from_json(&resolved.tenant_features)
                .into_iter()
                .collect();
        features.sort();

        let ttl_secs = u64::try_from(cfg.access_token_ttl_seconds.clamp(60, 86_400)).unwrap_or(900);
        let (access_token, expires_in) =
            self.token_issuer
                .issue_customer_access_token(&CustomerAccessTokenInput {
                    customer_account_id: account.id,
                    tenant_id: resolved.tenant_id,
                    crm_client_id: account.crm_client_id,
                    email: account.email.clone(),
                    full_name: account.full_name.clone(),
                    features,
                    ttl_secs,
                })?;

        let identities = self
            .repo
            .list_identities_for_account(resolved.tenant_id, account.id)
            .await?;

        Ok(CustomerAuthTokenResponse {
            access_token,
            refresh_token: new_raw,
            token_type: "Bearer".to_string(),
            expires_in,
            customer: CustomerAccountView::from_parts(account, identities),
        })
    }

    /// Revokes the refresh token family without requiring an active access token.
    pub async fn logout(&self, cmd: CustomerLogoutCommand) -> Result<(), CustomerAuthError> {
        let raw_token = cmd.refresh_token.trim();
        if raw_token.is_empty() {
            return Ok(());
        }

        let token_hash = sha256_hex(raw_token);
        if let Some(resolved) = self.repo.resolve_refresh_token_tenant(&token_hash).await? {
            self.repo
                .revoke_refresh_token_family_by_hash(resolved.tenant_id, &token_hash)
                .await?;
        }
        Ok(())
    }

    /// Returns the authenticated customer's profile, verifying live active/non-deleted state in DB.
    pub async fn get_me(
        &self,
        ctx: &CustomerContext,
    ) -> Result<CustomerAccountView, CustomerAuthError> {
        ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;

        let account = self
            .repo
            .find_account_by_id(ctx.tenant_id, ctx.customer_account_id)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
            .ok_or_else(|| {
                AppError::Unauthorized("Customer account is inactive or deleted".to_string())
            })?;

        let identities = self
            .repo
            .list_identities_for_account(ctx.tenant_id, account.id)
            .await?;

        Ok(CustomerAccountView::from_parts(account, identities))
    }

    /// Updates the authenticated customer's self-service profile fields (`full_name`, `avatar_url`, `metadata`).
    pub async fn update_me(
        &self,
        ctx: &CustomerContext,
        cmd: UpdateCustomerProfileCommand,
    ) -> Result<CustomerAccountView, CustomerAuthError> {
        ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;

        let full_name = cmd.full_name.map(|s| {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        });
        let avatar_url = cmd.avatar_url.map(|s| {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        });

        let account = self
            .repo
            .update_account_profile(
                ctx.tenant_id,
                ctx.customer_account_id,
                UpdateCustomerProfileData {
                    full_name,
                    avatar_url,
                    metadata: cmd.metadata,
                },
            )
            .await?
            .ok_or_else(|| {
                AppError::Unauthorized("Customer account is inactive or deleted".to_string())
            })?;

        let identities = self
            .repo
            .list_identities_for_account(ctx.tenant_id, account.id)
            .await?;

        Ok(CustomerAccountView::from_parts(account, identities))
    }

    /// Soft-deletes the authenticated customer's account and revokes all active refresh tokens.
    pub async fn delete_me(&self, ctx: &CustomerContext) -> Result<(), CustomerAuthError> {
        ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;

        let deleted = self
            .repo
            .soft_delete_account(ctx.tenant_id, ctx.customer_account_id)
            .await?;
        if !deleted {
            return Err(AppError::Unauthorized(
                "Customer account is inactive or deleted".to_string(),
            )
            .into());
        }
        Ok(())
    }
}
