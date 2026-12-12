use super::argon2_hasher::{MAX_PASSWORD_LEN, MIN_PASSWORD_LEN};
use crate::domain::models::{
    AuthError, AuthTokenResponse, AuthUserInfo, ClientMeta, IssuedPasswordResetToken, LoginOutcome,
    PasswordResetRequestResponse, RateLimitDecision, RefreshTokenRecord, TenantFeatures,
    TenantSelectionOption,
};
use crate::domain::repositories::{
    ConsumePasswordResetOutcome, CredentialRepository, NoopPasswordResetTokenRepository,
    PasswordResetTokenRepository, RefreshTokenRepository, RotateRefreshOutcome, TenantRepository,
    TenantUserRepository,
};
use crate::domain::services::{
    AuthRateLimiterPort, CreateIdpUserInput, IdentityProviderPort, PasswordHasherPort,
    ProvisionedIdpUser, TokenIssuerPort,
};
use async_trait::async_trait;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{Duration, Utc};
use ikeda_core::error::AppError;
use jsonwebtoken::jwk::JwkSet;
use rand::{rngs::OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

const GENERATED_PASSWORD_ALPHABET: &[u8] =
    b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";

/// Default lifetime of a single-use password reset token (45 minutes).
pub const DEFAULT_PASSWORD_RESET_TTL_SECS: u64 = 45 * 60;

/// Native Identity Provider implementing `IdentityProviderPort` with:
/// - Argon2id password hashing (on `spawn_blocking` with bounded concurrency)
/// - RS256 JWT access tokens with `kid` rotation and `/.well-known/jwks.json`
/// - Opaque SHA-256 refresh tokens with family-based reuse/theft detection
/// - Sliding-window rate limiting and constant-time anti-enumeration login
pub struct NativeIdentityProvider {
    cred_repo: Arc<dyn CredentialRepository>,
    refresh_repo: Arc<dyn RefreshTokenRepository>,
    password_reset_repo: Arc<dyn PasswordResetTokenRepository>,
    user_repo: Arc<dyn TenantUserRepository>,
    tenant_repo: Arc<dyn TenantRepository>,
    hasher: Arc<dyn PasswordHasherPort>,
    token_issuer: Arc<dyn TokenIssuerPort>,
    rate_limiter: Arc<dyn AuthRateLimiterPort>,
}

impl NativeIdentityProvider {
    /// Creates a new `NativeIdentityProvider` wired to its domain ports.
    #[must_use]
    pub fn new(
        cred_repo: Arc<dyn CredentialRepository>,
        refresh_repo: Arc<dyn RefreshTokenRepository>,
        user_repo: Arc<dyn TenantUserRepository>,
        tenant_repo: Arc<dyn TenantRepository>,
        hasher: Arc<dyn PasswordHasherPort>,
        token_issuer: Arc<dyn TokenIssuerPort>,
        rate_limiter: Arc<dyn AuthRateLimiterPort>,
    ) -> Self {
        Self {
            cred_repo,
            refresh_repo,
            password_reset_repo: Arc::new(NoopPasswordResetTokenRepository),
            user_repo,
            tenant_repo,
            hasher,
            token_issuer,
            rate_limiter,
        }
    }

    /// Attaches the RLS-scoped password reset token repository.
    #[must_use]
    pub fn with_password_reset_repo(
        mut self,
        password_reset_repo: Arc<dyn PasswordResetTokenRepository>,
    ) -> Self {
        self.password_reset_repo = password_reset_repo;
        self
    }

    async fn resolve_tenant_context(
        &self,
        tenant_id: Uuid,
    ) -> Result<(Vec<String>, String, Vec<String>), AppError> {
        let tenant = self.tenant_repo.find_by_id(tenant_id).await?;
        Ok(match tenant {
            Some(t) => {
                let features = t.enabled_feature_keys();
                let reasons = if t.status.eq_ignore_ascii_case("ACTIVE") {
                    Vec::new()
                } else {
                    t.suspension_reasons
                };
                (features, t.status, reasons)
            }
            None => (
                TenantFeatures::enabled_keys_from_config(&serde_json::json!({})),
                "ACTIVE".to_string(),
                Vec::new(),
            ),
        })
    }
}

/// Generates a 32-byte cryptographically random opaque refresh token encoded as base64url.
pub fn generate_opaque_refresh_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Computes the lowercase SHA-256 hex digest of a raw refresh token.
#[must_use]
pub fn hash_refresh_token(raw_token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw_token.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generates a 16-character cryptographically random initial password.
pub fn generate_initial_password() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes
        .iter()
        .map(|b| {
            let idx = usize::from(*b) % GENERATED_PASSWORD_ALPHABET.len();
            char::from(GENERATED_PASSWORD_ALPHABET[idx])
        })
        .collect()
}

#[async_trait]
impl IdentityProviderPort for NativeIdentityProvider {
    async fn create_user(&self, input: CreateIdpUserInput) -> Result<ProvisionedIdpUser, AppError> {
        let (plaintext, generated, default_must_change) = match input.initial_password {
            Some(ref pwd) if !pwd.is_empty() => {
                if pwd.len() < MIN_PASSWORD_LEN || pwd.len() > MAX_PASSWORD_LEN {
                    return Err(AppError::BadRequest(format!(
                        "Password length must be between {MIN_PASSWORD_LEN} and {MAX_PASSWORD_LEN} characters"
                    )));
                }
                (pwd.clone(), None, false)
            }
            _ => {
                let gen = generate_initial_password();
                (gen.clone(), Some(gen), true)
            }
        };

        let password_hash = self.hasher.hash_password(&plaintext).await?;
        let must_change_password = input.must_change_password.unwrap_or(default_must_change);

        Ok(ProvisionedIdpUser {
            user_id: input.user_id,
            password_hash: Some(password_hash),
            generated_password: generated,
            must_change_password,
        })
    }

    async fn disable_user(&self, tenant_id: Uuid, user_id: Uuid) -> Result<(), AppError> {
        self.refresh_repo
            .revoke_all_for_user(tenant_id, user_id, None)
            .await?;
        Ok(())
    }

    async fn authenticate(
        &self,
        email: &str,
        password: &str,
        tenant_slug: Option<&str>,
        meta: &ClientMeta,
    ) -> Result<LoginOutcome, AuthError> {
        let normalized_email = email.trim().to_lowercase();
        let normalized_slug = tenant_slug
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let ip = meta.ip_address.as_deref().unwrap_or("unknown");

        if let RateLimitDecision::Limited { retry_after_secs } =
            self.rate_limiter.check(ip, &normalized_email)
        {
            return Err(AuthError::RateLimited { retry_after_secs });
        }

        if normalized_email.is_empty() || password.is_empty() || password.len() > MAX_PASSWORD_LEN {
            self.hasher.verify_dummy(password).await?;
            self.rate_limiter.record_failure(ip, &normalized_email);
            return Err(AuthError::InvalidCredentials);
        }

        let candidates = self
            .cred_repo
            .find_login_candidates(&normalized_email, normalized_slug.as_deref())
            .await?;

        if candidates.is_empty() {
            // Constant-time anti-enumeration guard
            self.hasher.verify_dummy(password).await?;
            self.rate_limiter.record_failure(ip, &normalized_email);
            return Err(AuthError::InvalidCredentials);
        }

        let mut matched = Vec::new();
        for candidate in candidates {
            if self
                .hasher
                .verify_password(password, &candidate.password_hash)
                .await?
            {
                matched.push(candidate);
            }
        }

        if matched.is_empty() {
            self.rate_limiter.record_failure(ip, &normalized_email);
            return Err(AuthError::InvalidCredentials);
        }

        // Password verified successfully: clear failure counter
        self.rate_limiter.record_success(&normalized_email);

        if matched.len() > 1 {
            let options = matched
                .into_iter()
                .map(|c| TenantSelectionOption {
                    slug: c.tenant_slug,
                    name: c.tenant_name,
                })
                .collect();
            return Ok(LoginOutcome::TenantSelectionRequired(options));
        }

        let Some(chosen) = matched.into_iter().next() else {
            return Err(AuthError::InvalidCredentials);
        };

        let (features, tenant_status, suspension_reasons) =
            self.resolve_tenant_context(chosen.tenant_id).await?;

        let is_admin = chosen
            .roles
            .iter()
            .any(|r| r == "tenant:admin" || r == "platform:admin");
        if tenant_status.eq_ignore_ascii_case("SUSPENDED") && !is_admin {
            return Err(AuthError::InvalidCredentials);
        }
        if !tenant_status.eq_ignore_ascii_case("ACTIVE")
            && !tenant_status.eq_ignore_ascii_case("SUSPENDED")
        {
            return Err(AuthError::InvalidCredentials);
        }

        let user_info = AuthUserInfo {
            id: chosen.user_id,
            tenant_id: chosen.tenant_id,
            tenant_status,
            suspension_reasons,
            email: chosen.email,
            full_name: chosen.full_name,
            roles: chosen.roles,
            features,
            must_change_password: chosen.must_change_password,
        };

        let (access_token, expires_in) = self.token_issuer.issue_access_token(&user_info)?;
        let refresh_ttl_secs = self.token_issuer.refresh_token_ttl_secs();
        let raw_refresh = generate_opaque_refresh_token();
        let refresh_hash = hash_refresh_token(&raw_refresh);
        let now = Utc::now();
        let expires_at =
            now + Duration::seconds(i64::try_from(refresh_ttl_secs).unwrap_or(1_209_600));

        let record = RefreshTokenRecord {
            id: Uuid::new_v4(),
            tenant_id: user_info.tenant_id,
            user_id: user_info.id,
            family_id: Uuid::new_v4(),
            token_hash: refresh_hash,
            expires_at,
            revoked_at: None,
            replaced_by_id: None,
            user_agent: meta.user_agent.clone(),
            ip_address: meta.ip_address.clone(),
            created_at: now,
        };

        self.refresh_repo
            .insert(user_info.tenant_id, &record)
            .await?;
        let _ = self
            .cred_repo
            .touch_last_login(user_info.tenant_id, user_info.id)
            .await;

        Ok(LoginOutcome::Authenticated(AuthTokenResponse {
            access_token,
            refresh_token: raw_refresh,
            token_type: "Bearer".to_string(),
            expires_in,
            refresh_expires_in: refresh_ttl_secs,
            user: user_info,
        }))
    }

    async fn refresh(
        &self,
        refresh_token: &str,
        meta: &ClientMeta,
    ) -> Result<AuthTokenResponse, AuthError> {
        let ip = meta.ip_address.as_deref().unwrap_or("unknown");
        if let RateLimitDecision::Limited { retry_after_secs } = self.rate_limiter.check(ip, "") {
            return Err(AuthError::RateLimited { retry_after_secs });
        }

        let trimmed = refresh_token.trim();
        if trimmed.is_empty() {
            return Err(AuthError::InvalidCredentials);
        }

        let old_hash = hash_refresh_token(trimmed);
        let Some(tenant_id) = self.refresh_repo.resolve_tenant_by_hash(&old_hash).await? else {
            return Err(AuthError::InvalidCredentials);
        };

        let refresh_ttl_secs = self.token_issuer.refresh_token_ttl_secs();
        let new_raw_refresh = generate_opaque_refresh_token();
        let new_hash = hash_refresh_token(&new_raw_refresh);
        let new_expires_at =
            Utc::now() + Duration::seconds(i64::try_from(refresh_ttl_secs).unwrap_or(1_209_600));

        let rotated = self
            .refresh_repo
            .rotate(tenant_id, &old_hash, &new_hash, new_expires_at, meta)
            .await?;

        let user_id = match rotated {
            RotateRefreshOutcome::Rotated { user_id, .. } => user_id,
            RotateRefreshOutcome::ReusedToken { family_id } => {
                tracing::warn!(
                    tenant_id = %tenant_id,
                    family_id = %family_id,
                    "Refresh token reuse detected; entire token family revoked"
                );
                return Err(AuthError::InvalidCredentials);
            }
            RotateRefreshOutcome::InvalidOrExpired => {
                return Err(AuthError::InvalidCredentials);
            }
        };

        let Some(user) = self.user_repo.find_by_id(tenant_id, user_id).await? else {
            let _ = self
                .refresh_repo
                .revoke_all_for_user(tenant_id, user_id, None)
                .await;
            return Err(AuthError::InvalidCredentials);
        };

        if !user.is_active || user.is_deleted() {
            let _ = self
                .refresh_repo
                .revoke_all_for_user(tenant_id, user_id, None)
                .await;
            return Err(AuthError::InvalidCredentials);
        }

        let (features, tenant_status, suspension_reasons) =
            self.resolve_tenant_context(user.tenant_id).await?;

        let is_admin = user
            .roles
            .iter()
            .any(|r| r == "tenant:admin" || r == "platform:admin");
        if (tenant_status.eq_ignore_ascii_case("SUSPENDED") && !is_admin)
            || (!tenant_status.eq_ignore_ascii_case("ACTIVE")
                && !tenant_status.eq_ignore_ascii_case("SUSPENDED"))
        {
            let _ = self
                .refresh_repo
                .revoke_all_for_user(tenant_id, user_id, None)
                .await;
            return Err(AuthError::InvalidCredentials);
        }

        let user_info = AuthUserInfo {
            id: user.id,
            tenant_id: user.tenant_id,
            tenant_status,
            suspension_reasons,
            email: user.email,
            full_name: user.full_name,
            roles: user.roles,
            features,
            must_change_password: user.must_change_password,
        };

        let (access_token, expires_in) = self.token_issuer.issue_access_token(&user_info)?;

        Ok(AuthTokenResponse {
            access_token,
            refresh_token: new_raw_refresh,
            token_type: "Bearer".to_string(),
            expires_in,
            refresh_expires_in: refresh_ttl_secs,
            user: user_info,
        })
    }

    async fn logout(&self, refresh_token: &str) -> Result<(), AppError> {
        let trimmed = refresh_token.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let token_hash = hash_refresh_token(trimmed);
        if let Some(tenant_id) = self
            .refresh_repo
            .resolve_tenant_by_hash(&token_hash)
            .await?
        {
            let _ = self
                .refresh_repo
                .revoke_by_hash(tenant_id, &token_hash)
                .await?;
        }
        Ok(())
    }

    async fn change_password(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        current_password: &str,
        new_password: &str,
        except_refresh_token: Option<&str>,
    ) -> Result<(), AppError> {
        let rate_key = format!("change-pwd:{user_id}");
        if let RateLimitDecision::Limited { retry_after_secs } =
            self.rate_limiter.check("", &rate_key)
        {
            return Err(AppError::TooManyRequests(format!(
                "Too many password change attempts. Retry after {retry_after_secs} seconds."
            )));
        }

        if new_password.len() < MIN_PASSWORD_LEN || new_password.len() > MAX_PASSWORD_LEN {
            return Err(AppError::BadRequest(format!(
                "New password length must be between {MIN_PASSWORD_LEN} and {MAX_PASSWORD_LEN} characters"
            )));
        }

        if new_password == current_password {
            return Err(AppError::BadRequest(
                "New password must differ from the current password".to_string(),
            ));
        }

        let Some((user, maybe_hash)) = self
            .cred_repo
            .find_user_with_password_hash(tenant_id, user_id)
            .await?
        else {
            return Err(AppError::NotFound(format!(
                "Active user '{user_id}' not found"
            )));
        };

        if !user.is_active || user.is_deleted() {
            return Err(AppError::Unauthorized(
                "User account is inactive".to_string(),
            ));
        }

        let Some(existing_hash) = maybe_hash else {
            self.rate_limiter.record_failure("", &rate_key);
            return Err(AppError::Unauthorized(
                "Current password is incorrect".to_string(),
            ));
        };

        let valid = self
            .hasher
            .verify_password(current_password, &existing_hash)
            .await?;
        if !valid {
            self.rate_limiter.record_failure("", &rate_key);
            return Err(AppError::Unauthorized(
                "Current password is incorrect".to_string(),
            ));
        }

        self.rate_limiter.record_success(&rate_key);

        let new_hash = self.hasher.hash_password(new_password).await?;
        let except_hash = except_refresh_token
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(hash_refresh_token);

        match self
            .cred_repo
            .update_password_and_revoke_sessions(
                tenant_id,
                user_id,
                &new_hash,
                false,
                except_hash.as_deref(),
            )
            .await?
        {
            Some(true) => Ok(()),
            Some(false) => Err(AppError::NotFound(format!(
                "Active user '{user_id}' not found"
            ))),
            None => {
                let updated = self
                    .cred_repo
                    .update_password_hash(tenant_id, user_id, &new_hash, false)
                    .await?;
                if !updated {
                    return Err(AppError::NotFound(format!(
                        "Active user '{user_id}' not found"
                    )));
                }
                self.refresh_repo
                    .revoke_all_for_user(tenant_id, user_id, except_hash.as_deref())
                    .await?;
                Ok(())
            }
        }
    }

    fn jwks(&self) -> JwkSet {
        self.token_issuer.jwk_set()
    }

    fn issue_switched_tenant_token(
        &self,
        user_info: &AuthUserInfo,
    ) -> Result<(String, u64), AppError> {
        self.token_issuer.issue_access_token(user_info)
    }

    async fn request_password_reset(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
        meta: &ClientMeta,
    ) -> Result<PasswordResetRequestResponse, AuthError> {
        let normalized_email = email.trim().to_ascii_lowercase();
        if normalized_email.is_empty() || !normalized_email.contains('@') {
            return Err(AuthError::App(AppError::BadRequest(
                "A valid email address is required".to_string(),
            )));
        }

        let ip_key = meta
            .ip_address
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|ip| format!("pwreset_req:{ip}"))
            .unwrap_or_default();
        let email_key = format!("pwreset_req:{normalized_email}");

        if let RateLimitDecision::Limited { retry_after_secs } =
            self.rate_limiter.check(&ip_key, &email_key)
        {
            return Err(AuthError::RateLimited { retry_after_secs });
        }

        // Always record attempt regardless of whether the email exists (anti-enumeration + anti-spam).
        self.rate_limiter.record_failure(&ip_key, &email_key);

        let normalized_slug = tenant_slug.map(str::trim).filter(|s| !s.is_empty());
        let candidates = self
            .password_reset_repo
            .find_reset_candidates(&normalized_email, normalized_slug)
            .await?;

        let expires_at = Utc::now()
            + Duration::seconds(i64::try_from(DEFAULT_PASSWORD_RESET_TTL_SECS).unwrap_or(2700));
        let mut issued = Vec::with_capacity(candidates.len());

        for candidate in candidates {
            let raw_token = generate_opaque_refresh_token();
            let token_hash = hash_refresh_token(&raw_token);
            self.password_reset_repo
                .create_token(
                    candidate.tenant_id,
                    candidate.user_id,
                    &token_hash,
                    expires_at,
                )
                .await?;

            issued.push(IssuedPasswordResetToken {
                tenant_id: candidate.tenant_id,
                tenant_slug: candidate.tenant_slug,
                tenant_name: candidate.tenant_name,
                email: candidate.email,
                full_name: candidate.full_name,
                reset_token: raw_token,
                expires_in_secs: DEFAULT_PASSWORD_RESET_TTL_SECS,
            });
        }

        Ok(PasswordResetRequestResponse { tokens: issued })
    }

    async fn reset_password(
        &self,
        token: &str,
        new_password: &str,
        meta: &ClientMeta,
    ) -> Result<(), AuthError> {
        let ip_key = meta
            .ip_address
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|ip| format!("pwreset_confirm:{ip}"))
            .unwrap_or_default();

        if let RateLimitDecision::Limited { retry_after_secs } =
            self.rate_limiter.check(&ip_key, "")
        {
            return Err(AuthError::RateLimited { retry_after_secs });
        }

        if new_password.len() < MIN_PASSWORD_LEN || new_password.len() > MAX_PASSWORD_LEN {
            return Err(AuthError::App(AppError::BadRequest(format!(
                "Password must be between {MIN_PASSWORD_LEN} and {MAX_PASSWORD_LEN} characters"
            ))));
        }

        let trimmed_token = token.trim();
        if trimmed_token.is_empty() {
            self.rate_limiter.record_failure(&ip_key, "");
            return Err(AuthError::InvalidCredentials);
        }

        let token_hash = hash_refresh_token(trimmed_token);
        let Some(tenant_id) = self
            .password_reset_repo
            .resolve_tenant_by_hash(&token_hash)
            .await?
        else {
            self.rate_limiter.record_failure(&ip_key, "");
            return Err(AuthError::InvalidCredentials);
        };

        let new_hash = self.hasher.hash_password(new_password).await?;
        match self
            .password_reset_repo
            .consume_and_reset_password(tenant_id, &token_hash, &new_hash)
            .await?
        {
            ConsumePasswordResetOutcome::ResetCompleted { .. } => Ok(()),
            ConsumePasswordResetOutcome::InvalidOrExpired => {
                self.rate_limiter.record_failure(&ip_key, "");
                Err(AuthError::InvalidCredentials)
            }
        }
    }
}
