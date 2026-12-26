use super::*;
use crate::domain::models::{
    ConsumedCustomerOAuthState, CustomerAccount, CustomerAuthConfig, CustomerAuthTokenPurpose,
    CustomerIdentity, CustomerOAuthProviderRecord, ResolvedCustomerOAuthStateTenant,
    ResolvedCustomerRefreshTenant, ResolvedCustomerTenant, RotateCustomerRefreshOutcome,
    VerifyCustomerAuthTokenOutcome,
};
use crate::domain::repositories::{
    AdminUpdateCustomerAccountData, CreateCustomerAccountData, CustomerAccountListFilter,
    CustomerAuthRepository, InitialAuthTokenData, InsertCustomerOAuthStateData,
    UpdateCustomerProfileData, UpsertCustomerAuthConfigData, UpsertCustomerOAuthProviderData,
};
use crate::domain::services::{
    OAuthAuthorizationRequest, OAuthCodeExchangeRequest, OAuthProviderAdapter,
    OAuthProviderRegistry, OAuthUserProfile,
};
use crate::infrastructure::{
    Argon2PasswordHasher, InMemoryAuthRateLimiter, JwtIssuerConfig, KeyRingConfig,
    Rs256TokenIssuer, RsaKeyRing,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{
    AuthSource, CustomerContext, JwksConfig, JwksJwtValidator, JwtValidator, TenantContext,
};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct InMemoryDb {
    tenants_by_slug: HashMap<String, ResolvedCustomerTenant>,
    configs: HashMap<Uuid, CustomerAuthConfig>,
    providers: HashMap<(Uuid, String), CustomerOAuthProviderRecord>,
    accounts: HashMap<Uuid, CustomerAccount>,
    identities: Vec<CustomerIdentity>,
    refresh_tokens: Vec<StoredRefresh>,
    auth_tokens: Vec<StoredAuthToken>,
    oauth_states: HashMap<String, StoredOAuthState>,
}

#[derive(Clone)]
struct StoredRefresh {
    tenant_id: Uuid,
    account_id: Uuid,
    family_id: Uuid,
    token_hash: String,
    expires_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
struct StoredAuthToken {
    tenant_id: Uuid,
    account_id: Uuid,
    purpose: CustomerAuthTokenPurpose,
    code_hash: String,
    expires_at: DateTime<Utc>,
    attempts: i32,
    max_attempts: i32,
    consumed_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
struct StoredOAuthState {
    id: Uuid,
    tenant_id: Uuid,
    provider: String,
    pkce_verifier_encrypted: serde_json::Value,
    nonce: String,
    redirect_uri: String,
    expires_at: DateTime<Utc>,
    consumed_at: Option<DateTime<Utc>>,
}

struct MockCustomerAuthRepo {
    db: Mutex<InMemoryDb>,
}

impl MockCustomerAuthRepo {
    fn new() -> Self {
        Self {
            db: Mutex::new(InMemoryDb::default()),
        }
    }

    fn seed_tenant(&self, tenant_id: Uuid, slug: &str, customer_auth_enabled: bool) {
        let mut db = self.db.lock().unwrap();
        db.tenants_by_slug.insert(
            slug.to_ascii_lowercase(),
            ResolvedCustomerTenant {
                tenant_id,
                tenant_slug: slug.to_string(),
                tenant_name: format!("Tenant {slug}"),
                tenant_features: serde_json::json!({ "customer_auth": customer_auth_enabled }),
                customer_auth_enabled,
            },
        );
    }
}

#[async_trait]
impl CustomerAuthRepository for MockCustomerAuthRepo {
    async fn resolve_tenant_by_slug(
        &self,
        tenant_slug: &str,
    ) -> Result<Option<ResolvedCustomerTenant>, AppError> {
        let db = self.db.lock().unwrap();
        Ok(db
            .tenants_by_slug
            .get(&tenant_slug.trim().to_ascii_lowercase())
            .cloned())
    }

    async fn resolve_refresh_token_tenant(
        &self,
        token_hash: &str,
    ) -> Result<Option<ResolvedCustomerRefreshTenant>, AppError> {
        let db = self.db.lock().unwrap();
        let Some(rt) = db
            .refresh_tokens
            .iter()
            .find(|r| r.token_hash == token_hash)
        else {
            return Ok(None);
        };
        let Some(t) = db
            .tenants_by_slug
            .values()
            .find(|t| t.tenant_id == rt.tenant_id)
        else {
            return Ok(None);
        };
        if !t.customer_auth_enabled {
            return Ok(None);
        }
        Ok(Some(ResolvedCustomerRefreshTenant {
            tenant_id: t.tenant_id,
            tenant_features: t.tenant_features.clone(),
        }))
    }

    async fn resolve_oauth_state_tenant(
        &self,
        state_hash: &str,
    ) -> Result<Option<ResolvedCustomerOAuthStateTenant>, AppError> {
        let db = self.db.lock().unwrap();
        let Some(st) = db.oauth_states.get(state_hash) else {
            return Ok(None);
        };
        let Some(t) = db
            .tenants_by_slug
            .values()
            .find(|t| t.tenant_id == st.tenant_id)
        else {
            return Ok(None);
        };
        if !t.customer_auth_enabled {
            return Ok(None);
        }
        Ok(Some(ResolvedCustomerOAuthStateTenant {
            tenant_id: st.tenant_id,
            provider: st.provider.clone(),
            tenant_features: t.tenant_features.clone(),
        }))
    }

    async fn get_config(&self, tenant_id: Uuid) -> Result<Option<CustomerAuthConfig>, AppError> {
        Ok(self.db.lock().unwrap().configs.get(&tenant_id).cloned())
    }

    async fn upsert_config(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerAuthConfigData,
    ) -> Result<CustomerAuthConfig, AppError> {
        let mut db = self.db.lock().unwrap();
        let now = Utc::now();
        let cfg = CustomerAuthConfig {
            tenant_id,
            allow_self_registration: data.allow_self_registration,
            password_enabled: data.password_enabled,
            otp_enabled: data.otp_enabled,
            require_email_verification: data.require_email_verification,
            allowed_redirect_origins: data.allowed_redirect_origins,
            access_token_ttl_seconds: data.access_token_ttl_seconds,
            refresh_token_ttl_days: data.refresh_token_ttl_days,
            created_at: now,
            updated_at: now,
        };
        db.configs.insert(tenant_id, cfg.clone());
        Ok(cfg)
    }

    async fn list_oauth_providers(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<CustomerOAuthProviderRecord>, AppError> {
        let db = self.db.lock().unwrap();
        Ok(db
            .providers
            .values()
            .filter(|p| p.tenant_id == tenant_id)
            .cloned()
            .collect())
    }

    async fn get_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<Option<CustomerOAuthProviderRecord>, AppError> {
        let db = self.db.lock().unwrap();
        Ok(db
            .providers
            .get(&(tenant_id, provider.to_ascii_lowercase()))
            .cloned())
    }

    async fn upsert_oauth_provider(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerOAuthProviderData,
    ) -> Result<CustomerOAuthProviderRecord, AppError> {
        let mut db = self.db.lock().unwrap();
        let key = (tenant_id, data.provider.to_ascii_lowercase());
        let secret = match (data.client_secret_encrypted, db.providers.get(&key)) {
            (Some(s), _) => s,
            (None, Some(ex)) => ex.client_secret_encrypted.clone(),
            (None, None) => {
                return Err(AppError::BadRequest(
                    "client_secret is required".to_string(),
                ));
            }
        };
        let now = Utc::now();
        let rec = CustomerOAuthProviderRecord {
            id: Uuid::new_v4(),
            tenant_id,
            provider: data.provider.to_ascii_lowercase(),
            is_enabled: data.is_enabled,
            client_id: data.client_id,
            client_secret_encrypted: secret,
            scopes: data.scopes,
            extra_config: data.extra_config,
            created_at: now,
            updated_at: now,
        };
        db.providers.insert(key, rec.clone());
        Ok(rec)
    }

    async fn delete_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<bool, AppError> {
        let mut db = self.db.lock().unwrap();
        Ok(db
            .providers
            .remove(&(tenant_id, provider.to_ascii_lowercase()))
            .is_some())
    }

    async fn create_account(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
    ) -> Result<CustomerAccount, AppError> {
        let mut db = self.db.lock().unwrap();
        let email = data.email.trim().to_ascii_lowercase();
        if db
            .accounts
            .values()
            .any(|a| a.tenant_id == tenant_id && a.deleted_at.is_none() && a.email == email)
        {
            return Err(AppError::Conflict("Email already exists".to_string()));
        }
        let now = Utc::now();
        let acc = CustomerAccount {
            id: Uuid::new_v4(),
            tenant_id,
            email,
            password_hash: data.password_hash,
            full_name: data.full_name,
            avatar_url: data.avatar_url,
            email_verified_at: data.email_verified_at,
            is_active: true,
            crm_client_id: data.crm_client_id,
            metadata: data.metadata,
            last_login_at: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        db.accounts.insert(acc.id, acc.clone());
        Ok(acc)
    }

    async fn create_account_with_optional_token(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
        initial_token: Option<InitialAuthTokenData>,
    ) -> Result<CustomerAccount, AppError> {
        let mut db = self.db.lock().unwrap();
        let email = data.email.trim().to_ascii_lowercase();
        if let Some(crm_client_id) = data.crm_client_id {
            if db.accounts.values().any(|a| {
                a.tenant_id == tenant_id
                    && a.deleted_at.is_none()
                    && a.crm_client_id == Some(crm_client_id)
            }) {
                return Err(AppError::ConflictWithCode {
                    code: "CRM_CLIENT_ALREADY_LINKED".to_string(),
                    message: "This CRM client is already linked to an active customer account"
                        .to_string(),
                    details: serde_json::json!({ "crm_client_id": crm_client_id }),
                });
            }
        }
        if db
            .accounts
            .values()
            .any(|a| a.tenant_id == tenant_id && a.deleted_at.is_none() && a.email == email)
        {
            return Err(AppError::ConflictWithCode {
                code: "CUSTOMER_ACCOUNT_ALREADY_EXISTS".to_string(),
                message: "A customer account with this email already exists".to_string(),
                details: serde_json::Value::Null,
            });
        }
        let now = Utc::now();
        let acc = CustomerAccount {
            id: Uuid::new_v4(),
            tenant_id,
            email,
            password_hash: data.password_hash,
            full_name: data.full_name,
            avatar_url: data.avatar_url,
            email_verified_at: data.email_verified_at,
            is_active: true,
            crm_client_id: data.crm_client_id,
            metadata: data.metadata,
            last_login_at: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        db.accounts.insert(acc.id, acc.clone());
        if let Some(tok) = initial_token {
            for existing in &mut db.auth_tokens {
                if existing.tenant_id == tenant_id
                    && existing.account_id == acc.id
                    && existing.purpose == tok.purpose
                    && existing.consumed_at.is_none()
                {
                    existing.consumed_at = Some(now);
                }
            }
            db.auth_tokens.push(StoredAuthToken {
                tenant_id,
                account_id: acc.id,
                purpose: tok.purpose,
                code_hash: tok.code_hash,
                expires_at: tok.expires_at,
                attempts: 0,
                max_attempts: tok.max_attempts,
                consumed_at: None,
            });
        }
        Ok(acc)
    }

    async fn find_account_by_id(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let db = self.db.lock().unwrap();
        Ok(db
            .accounts
            .get(&account_id)
            .filter(|a| a.tenant_id == tenant_id && a.deleted_at.is_none())
            .cloned())
    }

    async fn find_account_by_email(
        &self,
        tenant_id: Uuid,
        email: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let db = self.db.lock().unwrap();
        let target = email.trim().to_ascii_lowercase();
        Ok(db
            .accounts
            .values()
            .find(|a| a.tenant_id == tenant_id && a.deleted_at.is_none() && a.email == target)
            .cloned())
    }

    async fn find_account_by_identity(
        &self,
        tenant_id: Uuid,
        provider: &str,
        provider_subject: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let db = self.db.lock().unwrap();
        let prov = provider.to_ascii_lowercase();
        let Some(ident) = db.identities.iter().find(|i| {
            i.tenant_id == tenant_id && i.provider == prov && i.provider_subject == provider_subject
        }) else {
            return Ok(None);
        };
        Ok(db
            .accounts
            .get(&ident.customer_account_id)
            .filter(|a| a.deleted_at.is_none())
            .cloned())
    }

    async fn list_identities_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Vec<CustomerIdentity>, AppError> {
        let db = self.db.lock().unwrap();
        Ok(db
            .identities
            .iter()
            .filter(|i| i.tenant_id == tenant_id && i.customer_account_id == account_id)
            .cloned()
            .collect())
    }

    async fn link_identity(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        provider: &str,
        provider_subject: &str,
        provider_email: Option<&str>,
        email_verified: bool,
    ) -> Result<CustomerIdentity, AppError> {
        let mut db = self.db.lock().unwrap();
        let ident = CustomerIdentity {
            id: Uuid::new_v4(),
            tenant_id,
            customer_account_id: account_id,
            provider: provider.to_ascii_lowercase(),
            provider_subject: provider_subject.to_string(),
            provider_email: provider_email.map(ToString::to_string),
            email_verified,
            linked_at: Utc::now(),
        };
        db.identities.push(ident.clone());
        Ok(ident)
    }

    async fn update_account_profile(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: UpdateCustomerProfileData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(acc) = db
            .accounts
            .get_mut(&account_id)
            .filter(|a| a.tenant_id == tenant_id && a.deleted_at.is_none() && a.is_active)
        else {
            return Ok(None);
        };
        if let Some(name) = data.full_name {
            acc.full_name = name;
        }
        if let Some(avatar) = data.avatar_url {
            acc.avatar_url = avatar;
        }
        if let Some(meta) = data.metadata {
            acc.metadata = meta;
        }
        acc.updated_at = Utc::now();
        Ok(Some(acc.clone()))
    }

    async fn admin_update_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: AdminUpdateCustomerAccountData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut db = self.db.lock().unwrap();
        let updated = {
            let Some(acc) = db
                .accounts
                .get_mut(&account_id)
                .filter(|a| a.tenant_id == tenant_id && a.deleted_at.is_none())
            else {
                return Ok(None);
            };
            if let Some(active) = data.is_active {
                acc.is_active = active;
            }
            if let Some(cid) = data.crm_client_id {
                acc.crm_client_id = cid;
            }
            if let Some(name) = data.full_name {
                acc.full_name = name;
            }
            if let Some(meta) = data.metadata {
                acc.metadata = meta;
            }
            acc.updated_at = Utc::now();
            acc.clone()
        };
        if !updated.is_active {
            for rt in &mut db.refresh_tokens {
                if rt.tenant_id == tenant_id
                    && rt.account_id == account_id
                    && rt.revoked_at.is_none()
                {
                    rt.revoked_at = Some(Utc::now());
                }
            }
        }
        Ok(Some(updated))
    }

    async fn list_accounts(
        &self,
        tenant_id: Uuid,
        _filter: &CustomerAccountListFilter,
    ) -> Result<(Vec<(CustomerAccount, Vec<CustomerIdentity>)>, u64), AppError> {
        let db = self.db.lock().unwrap();
        let items: Vec<_> = db
            .accounts
            .values()
            .filter(|a| a.tenant_id == tenant_id && a.deleted_at.is_none())
            .map(|a| {
                let idents = db
                    .identities
                    .iter()
                    .filter(|i| i.customer_account_id == a.id)
                    .cloned()
                    .collect();
                (a.clone(), idents)
            })
            .collect();
        let total = items.len() as u64;
        Ok((items, total))
    }

    async fn mark_email_verified(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError> {
        let mut db = self.db.lock().unwrap();
        if let Some(acc) = db
            .accounts
            .get_mut(&account_id)
            .filter(|a| a.tenant_id == tenant_id)
        {
            acc.email_verified_at = Some(Utc::now());
        }
        Ok(())
    }

    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        password_hash: &str,
    ) -> Result<(), AppError> {
        let mut db = self.db.lock().unwrap();
        if let Some(acc) = db
            .accounts
            .get_mut(&account_id)
            .filter(|a| a.tenant_id == tenant_id)
        {
            acc.password_hash = Some(password_hash.to_string());
        }
        Ok(())
    }

    async fn touch_last_login(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError> {
        let mut db = self.db.lock().unwrap();
        if let Some(acc) = db
            .accounts
            .get_mut(&account_id)
            .filter(|a| a.tenant_id == tenant_id)
        {
            acc.last_login_at = Some(Utc::now());
        }
        Ok(())
    }

    async fn soft_delete_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(acc) = db
            .accounts
            .get_mut(&account_id)
            .filter(|a| a.tenant_id == tenant_id && a.deleted_at.is_none())
        else {
            return Ok(false);
        };
        acc.is_active = false;
        acc.deleted_at = Some(Utc::now());
        for rt in &mut db.refresh_tokens {
            if rt.tenant_id == tenant_id && rt.account_id == account_id && rt.revoked_at.is_none() {
                rt.revoked_at = Some(Utc::now());
            }
        }
        Ok(true)
    }

    async fn insert_refresh_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        token_family_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
        _device_info: serde_json::Value,
    ) -> Result<Uuid, AppError> {
        let mut db = self.db.lock().unwrap();
        db.refresh_tokens.push(StoredRefresh {
            tenant_id,
            account_id,
            family_id: token_family_id,
            token_hash: token_hash.to_string(),
            expires_at,
            revoked_at: None,
        });
        Ok(Uuid::new_v4())
    }

    async fn rotate_refresh_token(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        _device_info: serde_json::Value,
    ) -> Result<RotateCustomerRefreshOutcome, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(idx) = db
            .refresh_tokens
            .iter()
            .position(|r| r.tenant_id == tenant_id && r.token_hash == old_token_hash)
        else {
            return Ok(RotateCustomerRefreshOutcome::InvalidOrExpired);
        };

        let existing = db.refresh_tokens[idx].clone();
        if existing.revoked_at.is_some() {
            for rt in &mut db.refresh_tokens {
                if rt.tenant_id == tenant_id && rt.family_id == existing.family_id {
                    rt.revoked_at = rt.revoked_at.or_else(|| Some(Utc::now()));
                }
            }
            return Ok(RotateCustomerRefreshOutcome::ReuseDetected {
                token_family_id: existing.family_id,
            });
        }

        if existing.expires_at <= Utc::now() {
            return Ok(RotateCustomerRefreshOutcome::InvalidOrExpired);
        }

        db.refresh_tokens[idx].revoked_at = Some(Utc::now());
        db.refresh_tokens.push(StoredRefresh {
            tenant_id,
            account_id: existing.account_id,
            family_id: existing.family_id,
            token_hash: new_token_hash.to_string(),
            expires_at: new_expires_at,
            revoked_at: None,
        });

        Ok(RotateCustomerRefreshOutcome::Rotated {
            customer_account_id: existing.account_id,
            token_family_id: existing.family_id,
        })
    }

    async fn revoke_refresh_token_family_by_hash(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
    ) -> Result<u64, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(fid) = db
            .refresh_tokens
            .iter()
            .find(|r| r.tenant_id == tenant_id && r.token_hash == token_hash)
            .map(|r| r.family_id)
        else {
            return Ok(0);
        };
        let mut count = 0;
        for rt in &mut db.refresh_tokens {
            if rt.tenant_id == tenant_id && rt.family_id == fid && rt.revoked_at.is_none() {
                rt.revoked_at = Some(Utc::now());
                count += 1;
            }
        }
        Ok(count)
    }

    async fn revoke_all_refresh_tokens_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<u64, AppError> {
        let mut db = self.db.lock().unwrap();
        let mut count = 0;
        for rt in &mut db.refresh_tokens {
            if rt.tenant_id == tenant_id && rt.account_id == account_id && rt.revoked_at.is_none() {
                rt.revoked_at = Some(Utc::now());
                count += 1;
            }
        }
        Ok(count)
    }

    async fn replace_auth_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
        expires_at: DateTime<Utc>,
        max_attempts: i32,
    ) -> Result<Uuid, AppError> {
        let mut db = self.db.lock().unwrap();
        for t in &mut db.auth_tokens {
            if t.tenant_id == tenant_id
                && t.account_id == account_id
                && t.purpose == purpose
                && t.consumed_at.is_none()
            {
                t.consumed_at = Some(Utc::now());
            }
        }
        db.auth_tokens.push(StoredAuthToken {
            tenant_id,
            account_id,
            purpose,
            code_hash: code_hash.to_string(),
            expires_at,
            attempts: 0,
            max_attempts,
            consumed_at: None,
        });
        Ok(Uuid::new_v4())
    }

    async fn verify_and_consume_auth_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
    ) -> Result<VerifyCustomerAuthTokenOutcome, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(tok) = db.auth_tokens.iter_mut().rev().find(|t| {
            t.tenant_id == tenant_id
                && t.account_id == account_id
                && t.purpose == purpose
                && t.consumed_at.is_none()
        }) else {
            return Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired);
        };

        if tok.expires_at <= Utc::now() {
            tok.consumed_at = Some(Utc::now());
            return Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired);
        }
        if tok.attempts >= tok.max_attempts {
            tok.consumed_at = Some(Utc::now());
            return Ok(VerifyCustomerAuthTokenOutcome::AttemptsExhausted);
        }
        if tok.code_hash == code_hash {
            tok.consumed_at = Some(Utc::now());
            return Ok(VerifyCustomerAuthTokenOutcome::Consumed {
                customer_account_id: account_id,
            });
        }
        tok.attempts += 1;
        if tok.attempts >= tok.max_attempts {
            tok.consumed_at = Some(Utc::now());
            Ok(VerifyCustomerAuthTokenOutcome::AttemptsExhausted)
        } else {
            Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired)
        }
    }

    async fn insert_oauth_state(
        &self,
        tenant_id: Uuid,
        data: InsertCustomerOAuthStateData,
    ) -> Result<Uuid, AppError> {
        let mut db = self.db.lock().unwrap();
        let id = Uuid::new_v4();
        db.oauth_states.insert(
            data.state_hash,
            StoredOAuthState {
                id,
                tenant_id,
                provider: data.provider,
                pkce_verifier_encrypted: data.pkce_verifier_encrypted,
                nonce: data.nonce,
                redirect_uri: data.redirect_uri,
                expires_at: data.expires_at,
                consumed_at: None,
            },
        );
        Ok(id)
    }

    async fn consume_oauth_state(
        &self,
        tenant_id: Uuid,
        provider: &str,
        state_hash: &str,
    ) -> Result<Option<ConsumedCustomerOAuthState>, AppError> {
        let mut db = self.db.lock().unwrap();
        let Some(st) = db.oauth_states.get_mut(state_hash) else {
            return Ok(None);
        };
        if st.tenant_id != tenant_id
            || st.provider != provider.to_ascii_lowercase()
            || st.consumed_at.is_some()
            || st.expires_at <= Utc::now()
        {
            return Ok(None);
        }
        st.consumed_at = Some(Utc::now());
        Ok(Some(ConsumedCustomerOAuthState {
            id: st.id,
            tenant_id: st.tenant_id,
            provider: st.provider.clone(),
            pkce_verifier_encrypted: st.pkce_verifier_encrypted.clone(),
            nonce: st.nonce.clone(),
            redirect_uri: st.redirect_uri.clone(),
        }))
    }
}

struct StubOAuthAdapter {
    id: &'static str,
    profile: OAuthUserProfile,
}

#[async_trait]
impl OAuthProviderAdapter for StubOAuthAdapter {
    fn provider_id(&self) -> &'static str {
        self.id
    }

    fn default_scopes(&self) -> &'static [&'static str] {
        &["openid", "email"]
    }

    fn build_authorization_url(
        &self,
        req: &OAuthAuthorizationRequest<'_>,
    ) -> Result<String, AppError> {
        Ok(format!(
            "https://stub.oauth.local/{}/auth?state={}&code_challenge={}",
            self.id, req.state, req.code_challenge
        ))
    }

    async fn exchange_code_for_profile(
        &self,
        _req: &OAuthCodeExchangeRequest<'_>,
    ) -> Result<OAuthUserProfile, AppError> {
        Ok(self.profile.clone())
    }
}

fn build_test_service(
    repo: Arc<MockCustomerAuthRepo>,
    oauth_registry: OAuthProviderRegistry,
    allow_insecure_http_urls: bool,
) -> (CustomerAuthService, Arc<JwksJwtValidator>) {
    let key_ring = RsaKeyRing::from_config(&KeyRingConfig {
        primary_kid: "test-kid".to_string(),
        private_key_pem: None,
        private_key_file: None,
        previous_kid: None,
        previous_public_key_pem: None,
        previous_public_key_file: None,
        allow_dev_ephemeral_key: true,
        app_env: "test".to_string(),
    })
    .unwrap();
    let jwks = key_ring.jwk_set();
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));
    let validator = Arc::new(
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", "ikeda-identity"), jwks).unwrap(),
    );
    let hasher = Arc::new(Argon2PasswordHasher::new().unwrap());
    let limiter = Arc::new(InMemoryAuthRateLimiter::default());
    let cipher = Arc::new(
        AesGcmSecretCipher::from_passphrase(
            "test-identity-encryption-key-0123456789",
            "IDENTITY_ENCRYPTION_KEY",
        )
        .unwrap(),
    );

    let svc = CustomerAuthService::new(
        repo,
        hasher,
        issuer,
        limiter,
        cipher,
        oauth_registry,
        allow_insecure_http_urls,
    );
    (svc, validator)
}

fn api_key_ctx(tenant_id: Uuid, scopes: &[&str], feature_enabled: bool) -> TenantContext {
    let mut features = HashSet::new();
    if feature_enabled {
        features.insert("customer_auth".to_string());
    }
    TenantContext {
        tenant_id,
        user_id: None,
        scopes: scopes.iter().map(|s| (*s).to_string()).collect(),
        auth_source: AuthSource::ApiKey,
        enabled_features: Some(features),
    }
}

#[tokio::test]
async fn test_module_disabled_blocks_all_b2c_and_admin_endpoints() {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "disabled-shop", false);

    let (svc, _) = build_test_service(repo, OAuthProviderRegistry::new(), false);
    let meta = ClientMeta::default();

    assert!(matches!(
        svc.get_public_config("disabled-shop").await,
        Err(CustomerAuthError::App(AppError::ModuleDisabled(_)))
    ));
    assert!(matches!(
        svc.register(
            "disabled-shop",
            CustomerRegisterCommand {
                email: "a@b.com".into(),
                password: "Password123!".into(),
                full_name: None,
                metadata: None,
            },
            &meta
        )
        .await,
        Err(CustomerAuthError::App(AppError::ModuleDisabled(_)))
    ));

    let disabled_ctx = api_key_ctx(tenant_id, &["customer_auth:write"], false);
    assert!(matches!(
        svc.admin_get_config(&disabled_ctx).await,
        Err(CustomerAuthError::App(AppError::ModuleDisabled(_)))
    ));
}

#[tokio::test]
async fn test_email_verification_gate_and_single_use_consumption() {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "verified-shop", true);

    let (svc, _) = build_test_service(repo, OAuthProviderRegistry::new(), false);
    let admin_ctx = api_key_ctx(tenant_id, &["customer_auth:write"], true);
    let meta = ClientMeta::default();

    svc.admin_upsert_config(
        &admin_ctx,
        UpsertCustomerAuthConfigCommand {
            allow_self_registration: true,
            password_enabled: true,
            otp_enabled: true,
            require_email_verification: true,
            allowed_redirect_origins: vec![],
            access_token_ttl_seconds: 900,
            refresh_token_ttl_days: 30,
        },
    )
    .await
    .unwrap();

    svc.register(
        "verified-shop",
        CustomerRegisterCommand {
            email: "alice@example.com".into(),
            password: "Password123!".into(),
            full_name: Some("Alice".into()),
            metadata: None,
        },
        &meta,
    )
    .await
    .unwrap();

    // Login before email verification -> 403 EMAIL_NOT_VERIFIED
    let err = svc
        .login(
            "verified-shop",
            CustomerLoginCommand {
                email: "alice@example.com".into(),
                password: "Password123!".into(),
            },
            &meta,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        CustomerAuthError::ForbiddenWithCode {
            code: "EMAIL_NOT_VERIFIED",
            ..
        }
    ));

    // Request verification with JWT (non-API-key) -> 403 Forbidden
    let jwt_ctx = TenantContext {
        tenant_id,
        user_id: Some(Uuid::new_v4()),
        scopes: vec!["tenant:admin".into()],
        auth_source: AuthSource::Jwt,
        enabled_features: Some(HashSet::from(["customer_auth".to_string()])),
    };
    assert!(matches!(
        svc.request_email_verification(
            &jwt_ctx,
            "verified-shop",
            CustomerEmailVerificationRequestCommand {
                email: "alice@example.com".into(),
            },
            &meta
        )
        .await,
        Err(CustomerAuthError::App(AppError::Forbidden(_)))
    ));

    // Request verification with valid API Key -> returns 6-digit code (15m TTL) for BFF email delivery
    let issued = svc
        .request_email_verification(
            &admin_ctx,
            "verified-shop",
            CustomerEmailVerificationRequestCommand {
                email: "alice@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap();
    assert!(issued.issued);
    let delivery = issued.delivery.unwrap();
    let code = delivery.code;
    assert!(
        is_valid_numeric_code_6(&code),
        "expected 6-digit code, got {code}"
    );
    let ttl_secs = (delivery.expires_at - Utc::now()).num_seconds();
    assert!(
        (850..=905).contains(&ttl_secs),
        "expected ~15m (900s) TTL, got {ttl_secs}s"
    );

    // Verify email consumes 6-digit code atomically
    svc.verify_email(
        "verified-shop",
        CustomerEmailVerifyCommand {
            email: "alice@example.com".into(),
            code: code.clone(),
        },
        &meta,
    )
    .await
    .unwrap();

    // Replay of the same code fails with 401
    assert!(matches!(
        svc.verify_email(
            "verified-shop",
            CustomerEmailVerifyCommand {
                email: "alice@example.com".into(),
                code,
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // Requesting verification again for an already-verified account returns issued: false
    let already_verified = svc
        .request_email_verification(
            &admin_ctx,
            "verified-shop",
            CustomerEmailVerificationRequestCommand {
                email: "alice@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap();
    assert!(!already_verified.issued);
    assert!(already_verified.delivery.is_none());

    // Now login succeeds!
    let tokens = svc
        .login(
            "verified-shop",
            CustomerLoginCommand {
                email: "alice@example.com".into(),
                password: "Password123!".into(),
            },
            &meta,
        )
        .await
        .unwrap();
    assert!(!tokens.access_token.is_empty());
}

#[tokio::test]
async fn test_otp_max_attempts_lockout_and_refresh_reuse_family_revocation() {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "otp-shop", true);

    let (svc, jwt_validator) = build_test_service(repo, OAuthProviderRegistry::new(), false);
    let admin_ctx = api_key_ctx(tenant_id, &["customer_auth:write"], true);
    let meta = ClientMeta::default();

    svc.admin_upsert_config(
        &admin_ctx,
        UpsertCustomerAuthConfigCommand {
            allow_self_registration: true,
            password_enabled: true,
            otp_enabled: true,
            require_email_verification: false,
            allowed_redirect_origins: vec![],
            access_token_ttl_seconds: 900,
            refresh_token_ttl_days: 30,
        },
    )
    .await
    .unwrap();

    let reg = svc
        .register(
            "otp-shop",
            CustomerRegisterCommand {
                email: "bob@example.com".into(),
                password: "Password123!".into(),
                full_name: Some("Bob".into()),
                metadata: None,
            },
            &meta,
        )
        .await
        .unwrap();

    // Request OTP via API Key
    let otp = svc
        .request_otp(
            &admin_ctx,
            "otp-shop",
            CustomerOtpRequestCommand {
                email: "bob@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap();
    let valid_code = otp.delivery.unwrap().code;

    // 4 wrong attempts -> 401; 5th wrong attempt -> 429 AttemptsExhausted (locks token)
    for i in 0..5 {
        let res = svc
            .verify_otp(
                "otp-shop",
                CustomerOtpVerifyCommand {
                    email: "bob@example.com".into(),
                    code: "000000".into(),
                },
                &meta,
            )
            .await;
        if i < 4 {
            assert!(matches!(
                res,
                Err(CustomerAuthError::App(AppError::Unauthorized(_)))
            ));
        } else {
            assert!(matches!(
                res,
                Err(CustomerAuthError::App(AppError::TooManyRequests(_)))
            ));
        }
    }

    // Even the previously valid code is now locked/consumed (even from a fresh IP)
    let other_ip_meta = ClientMeta {
        ip_address: Some("10.0.0.2".to_string()),
        user_agent: None,
    };
    let locked_res = svc
        .verify_otp(
            "otp-shop",
            CustomerOtpVerifyCommand {
                email: "bob@example.com".into(),
                code: valid_code,
            },
            &other_ip_meta,
        )
        .await;
    assert!(matches!(
        locked_res,
        Err(CustomerAuthError::App(AppError::Unauthorized(_))
            | CustomerAuthError::RateLimited { .. })
    ));

    // Link crm_client_id as admin, then refresh -> new JWT carries fresh crm_client_id
    let crm_id = Uuid::new_v4();
    svc.admin_update_account(
        &admin_ctx,
        reg.customer.id,
        AdminUpdateCustomerAccountCommand {
            is_active: None,
            crm_client_id: Some(Some(crm_id)),
            full_name: None,
            metadata: None,
        },
    )
    .await
    .unwrap();

    let rotated = svc
        .refresh(
            CustomerRefreshCommand {
                refresh_token: reg.refresh_token.clone(),
            },
            &meta,
        )
        .await
        .unwrap();
    let claims = jwt_validator
        .validate_token(&rotated.access_token)
        .await
        .unwrap();
    assert_eq!(claims.crm_client_id, Some(crm_id));

    // Reuse old refresh token -> triggers family revocation
    assert!(matches!(
        svc.refresh(
            CustomerRefreshCommand {
                refresh_token: reg.refresh_token,
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // Newest token from the compromised family is also revoked!
    assert!(matches!(
        svc.refresh(
            CustomerRefreshCommand {
                refresh_token: rotated.refresh_token,
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // Deactivating account cuts off /me immediately
    svc.admin_update_account(
        &admin_ctx,
        reg.customer.id,
        AdminUpdateCustomerAccountCommand {
            is_active: Some(false),
            crm_client_id: None,
            full_name: None,
            metadata: None,
        },
    )
    .await
    .unwrap();
    let customer_ctx = CustomerContext {
        tenant_id,
        customer_account_id: reg.customer.id,
        crm_client_id: Some(crm_id),
        scopes: vec!["customer:self".into()],
        enabled_features: Some(HashSet::from(["customer_auth".to_string()])),
    };
    assert!(matches!(
        svc.get_me(&customer_ctx).await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));
}

#[tokio::test]
async fn test_oauth_redirect_allowlist_anti_ato_and_self_registration_disabled() {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "oauth-shop", true);

    let mut registry = OAuthProviderRegistry::new();
    registry.register(Arc::new(StubOAuthAdapter {
        id: "facebook",
        profile: OAuthUserProfile {
            provider_subject: "fb-123".into(),
            email: "victim@example.com".into(),
            email_verified: false,
            full_name: Some("Victim FB".into()),
            avatar_url: None,
        },
    }));
    registry.register(Arc::new(StubOAuthAdapter {
        id: "google",
        profile: OAuthUserProfile {
            provider_subject: "goog-999".into(),
            email: "brandnew@example.com".into(),
            email_verified: true,
            full_name: Some("New User".into()),
            avatar_url: None,
        },
    }));

    let (svc, _) = build_test_service(repo, registry, false);
    let admin_ctx = api_key_ctx(tenant_id, &["customer_auth:write"], true);
    let meta = ClientMeta::default();

    svc.admin_upsert_config(
        &admin_ctx,
        UpsertCustomerAuthConfigCommand {
            allow_self_registration: true,
            password_enabled: true,
            otp_enabled: false,
            require_email_verification: false,
            allowed_redirect_origins: vec!["https://shop.example.com".into()],
            access_token_ttl_seconds: 900,
            refresh_token_ttl_days: 30,
        },
    )
    .await
    .unwrap();

    let fb_view = svc
        .admin_upsert_provider(
            &admin_ctx,
            "facebook",
            UpsertCustomerOAuthProviderCommand {
                is_enabled: true,
                client_id: "fb-client-id".into(),
                client_secret: Some("super-secret-fb".into()),
                scopes: vec!["email".into()],
                extra_config: None,
            },
        )
        .await
        .unwrap();
    assert!(fb_view.has_client_secret);

    svc.admin_upsert_provider(
        &admin_ctx,
        "google",
        UpsertCustomerOAuthProviderCommand {
            is_enabled: true,
            client_id: "goog-client-id".into(),
            client_secret: Some("super-secret-goog".into()),
            scopes: vec!["openid".into(), "email".into()],
            extra_config: None,
        },
    )
    .await
    .unwrap();

    // 1. Redirect URI prefix-spoofing attack MUST be rejected
    assert!(matches!(
        svc.oauth_start(
            "oauth-shop",
            "facebook",
            CustomerOAuthStartCommand {
                redirect_uri: "https://shop.example.com.evil.com/cb".into(),
            },
        )
        .await,
        Err(CustomerAuthError::App(AppError::BadRequest(_)))
    ));

    // 2. Register victim with password, then attempt Facebook OAuth (email_verified=false) -> 409 ACCOUNT_LINK_REQUIRED
    svc.register(
        "oauth-shop",
        CustomerRegisterCommand {
            email: "victim@example.com".into(),
            password: "Password123!".into(),
            full_name: Some("Victim".into()),
            metadata: None,
        },
        &meta,
    )
    .await
    .unwrap();

    let fb_start = svc
        .oauth_start(
            "oauth-shop",
            "facebook",
            CustomerOAuthStartCommand {
                redirect_uri: "https://shop.example.com/auth/callback".into(),
            },
        )
        .await
        .unwrap();

    let ato_err = svc
        .oauth_exchange(
            "oauth-shop",
            "facebook",
            CustomerOAuthExchangeCommand {
                code: "fb-auth-code".into(),
                state: fb_start.state.clone(),
            },
            &meta,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        ato_err,
        CustomerAuthError::App(AppError::ConflictWithCode { ref code, .. })
            if code == "ACCOUNT_LINK_REQUIRED"
    ));

    // Replaying consumed OAuth state fails with 401
    assert!(matches!(
        svc.oauth_exchange(
            "oauth-shop",
            "facebook",
            CustomerOAuthExchangeCommand {
                code: "fb-auth-code".into(),
                state: fb_start.state,
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // 3. Disable self-registration -> brand new Google OAuth user gets 403 SELF_REGISTRATION_DISABLED
    svc.admin_upsert_config(
        &admin_ctx,
        UpsertCustomerAuthConfigCommand {
            allow_self_registration: false,
            password_enabled: true,
            otp_enabled: false,
            require_email_verification: false,
            allowed_redirect_origins: vec!["https://shop.example.com".into()],
            access_token_ttl_seconds: 900,
            refresh_token_ttl_days: 30,
        },
    )
    .await
    .unwrap();

    let g_start = svc
        .oauth_start(
            "oauth-shop",
            "google",
            CustomerOAuthStartCommand {
                redirect_uri: "https://shop.example.com/auth/callback".into(),
            },
        )
        .await
        .unwrap();

    let self_reg_err = svc
        .oauth_exchange(
            "oauth-shop",
            "google",
            CustomerOAuthExchangeCommand {
                code: "google-code".into(),
                state: g_start.state,
            },
            &meta,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        self_reg_err,
        CustomerAuthError::ForbiddenWithCode {
            code: "SELF_REGISTRATION_DISABLED",
            ..
        }
    ));
}

#[tokio::test]
async fn test_verify_email_6_digit_attempts_lockout_expiration_invalidation_and_cross_account_isolation(
) {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let (svc, _validator) =
        build_test_service(repo.clone(), OAuthProviderRegistry::default(), false);
    let tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "verify-sec", true);
    let admin_ctx = api_key_ctx(tenant_id, &["customer_auth:write"], true);
    let meta = ClientMeta {
        ip_address: Some("10.10.0.1".into()),
        user_agent: Some("security-test".into()),
    };

    // 1. Register two distinct accounts (User A and User B)
    for email in ["alice@example.com", "bob@example.com", "carol@example.com"] {
        svc.register(
            "verify-sec",
            CustomerRegisterCommand {
                email: email.into(),
                password: "Password123!".into(),
                full_name: Some("Test User".into()),
                metadata: None,
            },
            &meta,
        )
        .await
        .unwrap();
    }

    // 2. Cross-account isolation: code issued for Alice MUST be rejected for Bob
    let alice_code = svc
        .request_email_verification(
            &admin_ctx,
            "verify-sec",
            CustomerEmailVerificationRequestCommand {
                email: "alice@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap()
        .delivery
        .unwrap()
        .code;
    assert!(is_valid_numeric_code_6(&alice_code));

    assert!(matches!(
        svc.verify_email(
            "verify-sec",
            CustomerEmailVerifyCommand {
                email: "bob@example.com".into(),
                code: alice_code.clone(),
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // Bob remains unverified; Alice can still verify with her own code
    let bob_acc = repo
        .find_account_by_email(tenant_id, "bob@example.com")
        .await
        .unwrap()
        .unwrap();
    assert!(bob_acc.email_verified_at.is_none());

    svc.verify_email(
        "verify-sec",
        CustomerEmailVerifyCommand {
            email: "alice@example.com".into(),
            code: alice_code,
        },
        &meta,
    )
    .await
    .unwrap();
    let alice_acc = repo
        .find_account_by_email(tenant_id, "alice@example.com")
        .await
        .unwrap()
        .unwrap();
    assert!(alice_acc.email_verified_at.is_some());

    // 3. Re-sending invalidates prior code atomically
    let bob_code_1 = svc
        .request_email_verification(
            &admin_ctx,
            "verify-sec",
            CustomerEmailVerificationRequestCommand {
                email: "bob@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap()
        .delivery
        .unwrap()
        .code;
    let bob_code_2 = svc
        .request_email_verification(
            &admin_ctx,
            "verify-sec",
            CustomerEmailVerificationRequestCommand {
                email: "bob@example.com".into(),
            },
            &meta,
        )
        .await
        .unwrap()
        .delivery
        .unwrap()
        .code;

    // Reject non-6-digit formats cleanly with 401
    for bad_fmt in ["", "12345", "1234567", "abcdef", "123 456"] {
        assert!(matches!(
            svc.verify_email(
                "verify-sec",
                CustomerEmailVerifyCommand {
                    email: "carol@example.com".into(),
                    code: bad_fmt.into(),
                },
                &ClientMeta {
                    ip_address: Some("10.10.0.99".into()),
                    user_agent: None,
                },
            )
            .await,
            Err(CustomerAuthError::App(AppError::Unauthorized(_)))
        ));
    }

    if bob_code_1 != bob_code_2 {
        assert!(matches!(
            svc.verify_email(
                "verify-sec",
                CustomerEmailVerifyCommand {
                    email: "bob@example.com".into(),
                    code: bob_code_1,
                },
                &meta,
            )
            .await,
            Err(CustomerAuthError::App(AppError::Unauthorized(_)))
        ));
    }

    // 4. Expiration after 15 minutes -> rejected with 401
    {
        let mut db = repo.db.lock().unwrap();
        for t in &mut db.auth_tokens {
            if t.account_id == bob_acc.id
                && t.purpose == CustomerAuthTokenPurpose::VerifyEmail
                && t.consumed_at.is_none()
            {
                t.expires_at = Utc::now() - chrono::Duration::seconds(1);
            }
        }
    }
    assert!(matches!(
        svc.verify_email(
            "verify-sec",
            CustomerEmailVerifyCommand {
                email: "bob@example.com".into(),
                code: bob_code_2,
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // 5. Attempts increment & lockout on 5th failed attempt (even with correct code afterwards)
    let fresh_meta = ClientMeta {
        ip_address: Some("10.10.0.2".into()),
        user_agent: None,
    };
    svc.register(
        "verify-sec",
        CustomerRegisterCommand {
            email: "dave@example.com".into(),
            password: "Password123!".into(),
            full_name: Some("Dave".into()),
            metadata: None,
        },
        &fresh_meta,
    )
    .await
    .unwrap();
    let dave_acc = repo
        .find_account_by_email(tenant_id, "dave@example.com")
        .await
        .unwrap()
        .unwrap();
    let dave_code = svc
        .request_email_verification(
            &admin_ctx,
            "verify-sec",
            CustomerEmailVerificationRequestCommand {
                email: "dave@example.com".into(),
            },
            &fresh_meta,
        )
        .await
        .unwrap()
        .delivery
        .unwrap()
        .code;
    let dave_wrong = if dave_code == "111111" {
        "222222"
    } else {
        "111111"
    };

    for attempt in 1..=5 {
        let res = svc
            .verify_email(
                "verify-sec",
                CustomerEmailVerifyCommand {
                    email: "dave@example.com".into(),
                    code: dave_wrong.into(),
                },
                &fresh_meta,
            )
            .await;
        assert!(
            matches!(res, Err(CustomerAuthError::App(AppError::Unauthorized(_)))),
            "attempt {attempt} should return neutral 401"
        );
    }

    // Verify stored token has attempts == 5 and consumed_at IS SOME (locked)
    {
        let db = repo.db.lock().unwrap();
        let tok = db
            .auth_tokens
            .iter()
            .rev()
            .find(|t| {
                t.account_id == dave_acc.id && t.purpose == CustomerAuthTokenPurpose::VerifyEmail
            })
            .unwrap();
        assert_eq!(tok.attempts, 5);
        assert!(tok.consumed_at.is_some());
    }

    // 6th attempt triggers uniform 429 RateLimited even with the real code
    assert!(matches!(
        svc.verify_email(
            "verify-sec",
            CustomerEmailVerifyCommand {
                email: "dave@example.com".into(),
                code: dave_code.clone(),
            },
            &fresh_meta,
        )
        .await,
        Err(CustomerAuthError::RateLimited { .. })
    ));

    // Anti-enumeration: non-existent email gets the exact same 401 for 5 attempts and 429 on 6th
    let ghost_meta = ClientMeta {
        ip_address: Some("10.10.0.3".into()),
        user_agent: None,
    };
    for _ in 0..5 {
        assert!(matches!(
            svc.verify_email(
                "verify-sec",
                CustomerEmailVerifyCommand {
                    email: "ghost@example.com".into(),
                    code: "123456".into(),
                },
                &ghost_meta,
            )
            .await,
            Err(CustomerAuthError::App(AppError::Unauthorized(_)))
        ));
    }
    assert!(matches!(
        svc.verify_email(
            "verify-sec",
            CustomerEmailVerifyCommand {
                email: "ghost@example.com".into(),
                code: "123456".into(),
            },
            &ghost_meta,
        )
        .await,
        Err(CustomerAuthError::RateLimited { .. })
    ));

    // 6. Rate limiting on email/verification/request per (tenant, email)
    let spam_meta = ClientMeta {
        ip_address: Some("10.10.0.4".into()),
        user_agent: None,
    };
    for _ in 0..5 {
        let _ = svc
            .request_email_verification(
                &admin_ctx,
                "verify-sec",
                CustomerEmailVerificationRequestCommand {
                    email: "carol@example.com".into(),
                },
                &spam_meta,
            )
            .await
            .unwrap();
    }
    assert!(matches!(
        svc.request_email_verification(
            &admin_ctx,
            "verify-sec",
            CustomerEmailVerificationRequestCommand {
                email: "carol@example.com".into(),
            },
            &spam_meta,
        )
        .await,
        Err(CustomerAuthError::RateLimited { .. })
    ));
}

#[tokio::test]
async fn admin_create_account_and_activation_token_security_and_lifecycle() {
    let repo = Arc::new(MockCustomerAuthRepo::new());
    let tenant_id = Uuid::new_v4();
    let other_tenant_id = Uuid::new_v4();
    repo.seed_tenant(tenant_id, "anami", true);
    repo.seed_tenant(other_tenant_id, "otro-negocio", true);
    let (svc, _) = build_test_service(repo.clone(), OAuthProviderRegistry::new(), false);

    let make_ctx = |tid: Uuid, scopes: &[&str], feature_on: bool| TenantContext {
        tenant_id: tid,
        scopes: scopes.iter().map(|s| (*s).to_string()).collect(),
        enabled_features: if feature_on {
            Some(HashSet::from([FEATURE_CUSTOMER_AUTH.to_string()]))
        } else {
            Some(HashSet::new())
        },
        auth_source: AuthSource::Jwt,
        user_id: Some(Uuid::new_v4()),
    };

    // 1. 403 MODULE_DISABLED when feature is off
    let disabled_ctx = make_ctx(tenant_id, &["tenant:admin"], false);
    assert!(matches!(
        svc.admin_create_account(
            &disabled_ctx,
            AdminCreateCustomerAccountCommand {
                email: "clienta@anami.cl".into(),
                full_name: Some("Camila".into()),
                crm_client_id: None,
                mark_email_verified: true,
                issue_activation_token: false,
            }
        )
        .await,
        Err(CustomerAuthError::App(AppError::ModuleDisabled(_)))
    ));
    assert!(matches!(
        svc.admin_issue_activation_token(&disabled_ctx, Uuid::new_v4())
            .await,
        Err(CustomerAuthError::App(AppError::ModuleDisabled(_)))
    ));

    // 2. 403 Forbidden RBAC when caller only has customer_auth:read
    let reader_ctx = make_ctx(tenant_id, &["customer_auth:read"], true);
    assert!(matches!(
        svc.admin_create_account(
            &reader_ctx,
            AdminCreateCustomerAccountCommand {
                email: "clienta@anami.cl".into(),
                full_name: None,
                crm_client_id: None,
                mark_email_verified: true,
                issue_activation_token: false,
            }
        )
        .await,
        Err(CustomerAuthError::App(AppError::Forbidden(_)))
    ));
    assert!(matches!(
        svc.admin_issue_activation_token(&reader_ctx, Uuid::new_v4())
            .await,
        Err(CustomerAuthError::App(AppError::Forbidden(_)))
    ));

    // 3. Create account with customer_auth:write + atomic activation token + mark_email_verified = false
    let writer_ctx = make_ctx(tenant_id, &["customer_auth:write"], true);
    let crm_id = Uuid::new_v4();
    let created = svc
        .admin_create_account(
            &writer_ctx,
            AdminCreateCustomerAccountCommand {
                email: "  Camila.Soto@Anami.cl ".into(),
                full_name: Some("  Camila Soto  ".into()),
                crm_client_id: Some(crm_id),
                mark_email_verified: false,
                issue_activation_token: true,
            },
        )
        .await
        .expect("admin create should succeed");

    assert_eq!(created.account.email, "camila.soto@anami.cl");
    assert_eq!(created.account.full_name.as_deref(), Some("Camila Soto"));
    assert!(!created.account.has_password);
    assert!(created.account.email_verified_at.is_none());
    assert_eq!(created.account.crm_client_id, Some(crm_id));
    let first_activation = created
        .activation
        .expect("activation token should be returned");
    assert!(!first_activation.token.is_empty());

    // 4. 409 CUSTOMER_ACCOUNT_ALREADY_EXISTS on duplicate email (case-insensitive)
    let dup_email_err = svc
        .admin_create_account(
            &writer_ctx,
            AdminCreateCustomerAccountCommand {
                email: "CAMILA.SOTO@ANAMI.CL".into(),
                full_name: None,
                crm_client_id: None,
                mark_email_verified: true,
                issue_activation_token: false,
            },
        )
        .await
        .unwrap_err();
    match dup_email_err {
        CustomerAuthError::App(AppError::ConflictWithCode { code, .. }) => {
            assert_eq!(code, "CUSTOMER_ACCOUNT_ALREADY_EXISTS");
        }
        other => panic!("expected ConflictWithCode CUSTOMER_ACCOUNT_ALREADY_EXISTS, got {other:?}"),
    }

    // 5. 409 CRM_CLIENT_ALREADY_LINKED on duplicate active crm_client_id in same tenant
    let dup_crm_err = svc
        .admin_create_account(
            &writer_ctx,
            AdminCreateCustomerAccountCommand {
                email: "otra@anami.cl".into(),
                full_name: None,
                crm_client_id: Some(crm_id),
                mark_email_verified: true,
                issue_activation_token: false,
            },
        )
        .await
        .unwrap_err();
    match dup_crm_err {
        CustomerAuthError::App(AppError::ConflictWithCode { code, .. }) => {
            assert_eq!(code, "CRM_CLIENT_ALREADY_LINKED");
        }
        other => panic!("expected ConflictWithCode CRM_CLIENT_ALREADY_LINKED, got {other:?}"),
    }

    // 6. Re-issuing activation token invalidates the first token
    let reissued = svc
        .admin_issue_activation_token(&writer_ctx, created.account.id)
        .await
        .expect("reissue should succeed");
    assert_ne!(reissued.token, first_activation.token);
    assert_eq!(reissued.email, "camila.soto@anami.cl");

    let meta = ClientMeta {
        ip_address: Some("10.20.0.1".into()),
        user_agent: None,
    };
    // Old token must fail
    assert!(matches!(
        svc.reset_password(
            "anami",
            CustomerPasswordResetCommand {
                email: "camila.soto@anami.cl".into(),
                token: first_activation.token,
                new_password: "NewPassword123!".into(),
            },
            &meta,
        )
        .await,
        Err(CustomerAuthError::App(AppError::Unauthorized(_)))
    ));

    // New token succeeds on passwordless account AND stamps email_verified_at
    svc.reset_password(
        "anami",
        CustomerPasswordResetCommand {
            email: "camila.soto@anami.cl".into(),
            token: reissued.token,
            new_password: "NewPassword123!".into(),
        },
        &meta,
    )
    .await
    .expect("password activation reset should succeed");

    let after_reset = repo
        .find_account_by_id(tenant_id, created.account.id)
        .await
        .unwrap()
        .unwrap();
    assert!(after_reset.password_hash.is_some());
    assert!(
        after_reset.email_verified_at.is_some(),
        "password activation must stamp email_verified_at"
    );

    // 7. Re-issuing activation token on a suspended account returns 422
    svc.admin_update_account(
        &writer_ctx,
        created.account.id,
        AdminUpdateCustomerAccountCommand {
            is_active: Some(false),
            crm_client_id: None,
            full_name: None,
            metadata: None,
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        svc.admin_issue_activation_token(&writer_ctx, created.account.id)
            .await,
        Err(CustomerAuthError::App(AppError::UnprocessableEntity { .. }))
    ));
}
