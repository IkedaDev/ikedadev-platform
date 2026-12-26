use super::{
    generate_numeric_code_6, generate_opaque_token, is_valid_numeric_code_6,
    normalize_and_validate_email, sha256_hex, validate_password_policy, CustomerAuthError,
    CustomerAuthService,
};
use crate::domain::models::{
    ClientMeta, CustomerAuthCodeRequestResponse, CustomerAuthTokenPurpose,
    CustomerAuthTokenResponse, IssuedCustomerAuthDelivery, VerifyCustomerAuthTokenOutcome,
    DEFAULT_TOKEN_MAX_ATTEMPTS, EMAIL_VERIFICATION_TTL_SECS, FEATURE_CUSTOMER_AUTH,
    OTP_CODE_TTL_SECS, PASSWORD_RESET_TTL_SECS,
};
use chrono::{Duration, Utc};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{AuthSource, TenantContext};
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

pub const SCOPE_CUSTOMER_AUTH_WRITE: &str = "customer_auth:write";
const SCOPE_TENANT_ADMIN: &str = "tenant:admin";
const SCOPE_PLATFORM_ADMIN: &str = "platform:admin";

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerOtpRequestCommand {
    pub email: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerOtpVerifyCommand {
    pub email: String,
    pub code: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerPasswordForgotCommand {
    pub email: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerPasswordResetCommand {
    pub email: String,
    pub token: String,
    pub new_password: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerEmailVerificationRequestCommand {
    pub email: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CustomerEmailVerifyCommand {
    pub email: String,
    pub code: String,
}

/// Authorizes server-to-server token issuance (OTP, password forgot, email verification).
///
/// Strictly requires:
/// - `AuthSource::ApiKey` (never an anonymous public caller)
/// - `features.customer_auth == true`
/// - API key bound to the exact target `tenant_id` (or `platform:admin`)
/// - Scope `customer_auth:write`, `tenant:admin`, or `platform:admin`
fn authorize_server_to_server_delivery(
    ctx: &TenantContext,
    target_tenant_id: Uuid,
) -> Result<(), AppError> {
    if ctx.auth_source != AuthSource::ApiKey {
        return Err(AppError::Forbidden(
            "This endpoint requires server-to-server X-Api-Key authentication".to_string(),
        ));
    }
    ctx.require_feature(FEATURE_CUSTOMER_AUTH)?;

    let is_platform = ctx.has_scope(SCOPE_PLATFORM_ADMIN);
    if !is_platform && ctx.tenant_id != target_tenant_id {
        return Err(AppError::Forbidden(
            "API key is not authorized for the specified tenant_slug".to_string(),
        ));
    }

    if !is_platform
        && !ctx.has_scope(SCOPE_TENANT_ADMIN)
        && !ctx.has_scope(SCOPE_CUSTOMER_AUTH_WRITE)
    {
        return Err(AppError::Forbidden(format!(
            "Missing required scope: '{SCOPE_CUSTOMER_AUTH_WRITE}'"
        )));
    }

    Ok(())
}

impl CustomerAuthService {
    /// Issues a single-use 6-digit `LOGIN_OTP` code for an active customer account.
    /// Strictly restricted to server-to-server API key callers so the tenant BFF can deliver
    /// the code via `notifications-api` without ever exposing it to public anonymous callers.
    pub async fn request_otp(
        &self,
        ctx: &TenantContext,
        tenant_slug: &str,
        cmd: CustomerOtpRequestCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthCodeRequestResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        authorize_server_to_server_delivery(ctx, tenant.tenant_id)?;

        let cfg = self.load_effective_config(tenant.tenant_id).await?;
        if !cfg.otp_enabled {
            return Err(AppError::Forbidden(
                "OTP authentication is disabled for this tenant".to_string(),
            )
            .into());
        }

        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:otp-req:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
        else {
            return Ok(CustomerAuthCodeRequestResponse {
                issued: false,
                delivery: None,
            });
        };

        let raw_code = generate_numeric_code_6();
        let code_hash = sha256_hex(&raw_code);
        let expires_at = Utc::now() + Duration::seconds(OTP_CODE_TTL_SECS);

        self.repo
            .replace_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::LoginOtp,
                &code_hash,
                expires_at,
                DEFAULT_TOKEN_MAX_ATTEMPTS,
            )
            .await?;

        Ok(CustomerAuthCodeRequestResponse {
            issued: true,
            delivery: Some(IssuedCustomerAuthDelivery {
                customer_account_id: account.id,
                email: account.email,
                full_name: account.full_name,
                code: raw_code,
                purpose: CustomerAuthTokenPurpose::LoginOtp,
                expires_at,
            }),
        })
    }

    /// Verifies a single-use `LOGIN_OTP` code atomically and issues customer JWT + refresh tokens.
    pub async fn verify_otp(
        &self,
        tenant_slug: &str,
        cmd: CustomerOtpVerifyCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthTokenResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let cfg = self.load_effective_config(tenant.tenant_id).await?;
        if !cfg.otp_enabled {
            return Err(AppError::Forbidden(
                "OTP authentication is disabled for this tenant".to_string(),
            )
            .into());
        }

        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:otp-verify:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let code = cmd.code.trim();
        if code.is_empty() {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid or expired OTP code".to_string()).into());
        }

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
        else {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(AppError::Unauthorized("Invalid or expired OTP code".to_string()).into());
        };

        let code_hash = sha256_hex(code);
        match self
            .repo
            .verify_and_consume_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::LoginOtp,
                &code_hash,
            )
            .await?
        {
            VerifyCustomerAuthTokenOutcome::Consumed { .. } => {
                // Successful OTP proves email ownership -> mark verified if not yet verified
                if account.email_verified_at.is_none() {
                    self.repo
                        .mark_email_verified(tenant.tenant_id, account.id)
                        .await?;
                }
                self.record_rate_limit_success(&rate_key);
                let fresh_account = self
                    .repo
                    .find_account_by_id(tenant.tenant_id, account.id)
                    .await?
                    .unwrap_or(account);
                self.issue_session_tokens(
                    tenant.tenant_id,
                    &tenant.tenant_features,
                    &cfg,
                    fresh_account,
                    meta,
                )
                .await
            }
            VerifyCustomerAuthTokenOutcome::AttemptsExhausted => {
                self.record_rate_limit_failure(meta, &rate_key);
                Err(AppError::TooManyRequests(
                    "Maximum verification attempts exceeded; request a new OTP code".to_string(),
                )
                .into())
            }
            VerifyCustomerAuthTokenOutcome::InvalidOrExpired => {
                self.record_rate_limit_failure(meta, &rate_key);
                Err(AppError::Unauthorized("Invalid or expired OTP code".to_string()).into())
            }
        }
    }

    /// Issues a single-use `RESET_PASSWORD` token (server-to-server API Key only).
    pub async fn request_password_reset(
        &self,
        ctx: &TenantContext,
        tenant_slug: &str,
        cmd: CustomerPasswordForgotCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthCodeRequestResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        authorize_server_to_server_delivery(ctx, tenant.tenant_id)?;

        let cfg = self.load_effective_config(tenant.tenant_id).await?;
        if !cfg.password_enabled {
            return Err(AppError::Forbidden(
                "Password authentication is disabled for this tenant".to_string(),
            )
            .into());
        }

        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:pw-forgot:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
        else {
            return Ok(CustomerAuthCodeRequestResponse {
                issued: false,
                delivery: None,
            });
        };

        let raw_token = generate_opaque_token(32);
        let code_hash = sha256_hex(&raw_token);
        let expires_at = Utc::now() + Duration::seconds(PASSWORD_RESET_TTL_SECS);

        self.repo
            .replace_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::ResetPassword,
                &code_hash,
                expires_at,
                DEFAULT_TOKEN_MAX_ATTEMPTS,
            )
            .await?;

        Ok(CustomerAuthCodeRequestResponse {
            issued: true,
            delivery: Some(IssuedCustomerAuthDelivery {
                customer_account_id: account.id,
                email: account.email,
                full_name: account.full_name,
                code: raw_token,
                purpose: CustomerAuthTokenPurpose::ResetPassword,
                expires_at,
            }),
        })
    }

    /// Consumes a single-use `RESET_PASSWORD` token, updates password (Argon2id), and revokes
    /// all active refresh tokens for the account.
    pub async fn reset_password(
        &self,
        tenant_slug: &str,
        cmd: CustomerPasswordResetCommand,
        meta: &ClientMeta,
    ) -> Result<(), CustomerAuthError> {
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
        validate_password_policy(&cmd.new_password)?;

        let rate_key = format!("cust:pw-reset:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let token = cmd.token.trim();
        if token.is_empty() {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(
                AppError::Unauthorized("Invalid or expired reset token".to_string()).into(),
            );
        }

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
        else {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(
                AppError::Unauthorized("Invalid or expired reset token".to_string()).into(),
            );
        };

        let code_hash = sha256_hex(token);
        match self
            .repo
            .verify_and_consume_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::ResetPassword,
                &code_hash,
            )
            .await?
        {
            VerifyCustomerAuthTokenOutcome::Consumed { .. } => {
                let new_hash = self.hasher.hash_password(&cmd.new_password).await?;
                self.repo
                    .update_password_hash(tenant.tenant_id, account.id, &new_hash)
                    .await?;
                if account.email_verified_at.is_none() {
                    self.repo
                        .mark_email_verified(tenant.tenant_id, account.id)
                        .await?;
                }
                self.repo
                    .revoke_all_refresh_tokens_for_account(tenant.tenant_id, account.id)
                    .await?;
                self.record_rate_limit_success(&rate_key);
                Ok(())
            }
            VerifyCustomerAuthTokenOutcome::AttemptsExhausted => {
                self.record_rate_limit_failure(meta, &rate_key);
                Err(AppError::TooManyRequests(
                    "Maximum verification attempts exceeded; request a new reset token".to_string(),
                )
                .into())
            }
            VerifyCustomerAuthTokenOutcome::InvalidOrExpired => {
                self.record_rate_limit_failure(meta, &rate_key);
                Err(AppError::Unauthorized("Invalid or expired reset token".to_string()).into())
            }
        }
    }

    /// Issues a single-use 6-digit `VERIFY_EMAIL` numeric code (15-minute TTL, server-to-server API Key only).
    pub async fn request_email_verification(
        &self,
        ctx: &TenantContext,
        tenant_slug: &str,
        cmd: CustomerEmailVerificationRequestCommand,
        meta: &ClientMeta,
    ) -> Result<CustomerAuthCodeRequestResponse, CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        authorize_server_to_server_delivery(ctx, tenant.tenant_id)?;

        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:email-ver-req:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;
        // Track every request per (tenant, email) to prevent spam and continuous code rotation.
        self.record_rate_limit_failure(meta, &rate_key);

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none() && a.email_verified_at.is_none())
        else {
            return Ok(CustomerAuthCodeRequestResponse {
                issued: false,
                delivery: None,
            });
        };

        let raw_code = generate_numeric_code_6();
        let code_hash = sha256_hex(&raw_code);
        let expires_at = Utc::now() + Duration::seconds(EMAIL_VERIFICATION_TTL_SECS);

        self.repo
            .replace_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::VerifyEmail,
                &code_hash,
                expires_at,
                DEFAULT_TOKEN_MAX_ATTEMPTS,
            )
            .await?;

        Ok(CustomerAuthCodeRequestResponse {
            issued: true,
            delivery: Some(IssuedCustomerAuthDelivery {
                customer_account_id: account.id,
                email: account.email,
                full_name: account.full_name,
                code: raw_code,
                purpose: CustomerAuthTokenPurpose::VerifyEmail,
                expires_at,
            }),
        })
    }

    /// Consumes a single-use 6-digit `VERIFY_EMAIL` code atomically (scoped by account email)
    /// and stamps `email_verified_at`.
    pub async fn verify_email(
        &self,
        tenant_slug: &str,
        cmd: CustomerEmailVerifyCommand,
        meta: &ClientMeta,
    ) -> Result<(), CustomerAuthError> {
        let tenant = self
            .resolve_active_customer_auth_tenant(tenant_slug)
            .await?;
        let email = normalize_and_validate_email(&cmd.email)?;
        let rate_key = format!("cust:email-verify:{}:{email}", tenant.tenant_id);
        self.check_rate_limit(meta, &rate_key)?;

        let code = cmd.code.trim();
        if !is_valid_numeric_code_6(code) {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(
                AppError::Unauthorized("Invalid or expired verification code".to_string()).into(),
            );
        }

        let Some(account) = self
            .repo
            .find_account_by_email(tenant.tenant_id, &email)
            .await?
            .filter(|a| a.is_active && a.deleted_at.is_none())
        else {
            self.record_rate_limit_failure(meta, &rate_key);
            return Err(
                AppError::Unauthorized("Invalid or expired verification code".to_string()).into(),
            );
        };

        let code_hash = sha256_hex(code);
        match self
            .repo
            .verify_and_consume_auth_token(
                tenant.tenant_id,
                account.id,
                CustomerAuthTokenPurpose::VerifyEmail,
                &code_hash,
            )
            .await?
        {
            VerifyCustomerAuthTokenOutcome::Consumed { .. } => {
                // Idempotent fallback alongside the atomic SQL update inside verify_and_consume_auth_token.
                self.repo
                    .mark_email_verified(tenant.tenant_id, account.id)
                    .await?;
                self.record_rate_limit_success(&rate_key);
                Ok(())
            }
            VerifyCustomerAuthTokenOutcome::AttemptsExhausted
            | VerifyCustomerAuthTokenOutcome::InvalidOrExpired => {
                // Anti-enumeration: always return the exact same 401 regardless of account existence
                // or remaining attempts; the rate limiter enforces 429 uniformly across all emails.
                self.record_rate_limit_failure(meta, &rate_key);
                Err(
                    AppError::Unauthorized("Invalid or expired verification code".to_string())
                        .into(),
                )
            }
        }
    }
}
