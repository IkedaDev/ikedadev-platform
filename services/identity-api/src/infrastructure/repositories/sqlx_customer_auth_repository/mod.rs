mod accounts_and_identities;
mod config_and_providers;
mod tokens_and_states;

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
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{PgPool, Row};
use uuid::Uuid;

/// PostgreSQL + SQLx implementation of [`CustomerAuthRepository`] with strict RLS enforcement.
#[derive(Clone)]
pub struct SqlxCustomerAuthRepository {
    pub(crate) pool: PgPool,
}

impl SqlxCustomerAuthRepository {
    #[must_use]
    pub const fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl CustomerAuthRepository for SqlxCustomerAuthRepository {
    async fn resolve_tenant_by_slug(
        &self,
        tenant_slug: &str,
    ) -> Result<Option<ResolvedCustomerTenant>, AppError> {
        let row = sqlx::query(
            "SELECT tenant_id, tenant_slug, tenant_name, tenant_features, customer_auth_enabled
             FROM public.customer_auth_resolve_tenant_by_slug($1)",
        )
        .bind(tenant_slug)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to resolve customer auth tenant by slug: {e}"
            ))
        })?;

        Ok(row.map(|r| ResolvedCustomerTenant {
            tenant_id: r.get("tenant_id"),
            tenant_slug: r.get("tenant_slug"),
            tenant_name: r.get("tenant_name"),
            tenant_features: r.get("tenant_features"),
            customer_auth_enabled: r.get("customer_auth_enabled"),
        }))
    }

    async fn resolve_refresh_token_tenant(
        &self,
        token_hash: &str,
    ) -> Result<Option<ResolvedCustomerRefreshTenant>, AppError> {
        let row = sqlx::query(
            "SELECT tenant_id, tenant_features
             FROM public.customer_auth_resolve_refresh_token($1)",
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to resolve customer refresh token tenant: {e}"
            ))
        })?;

        Ok(row.map(|r| ResolvedCustomerRefreshTenant {
            tenant_id: r.get("tenant_id"),
            tenant_features: r.get("tenant_features"),
        }))
    }

    async fn resolve_oauth_state_tenant(
        &self,
        state_hash: &str,
    ) -> Result<Option<ResolvedCustomerOAuthStateTenant>, AppError> {
        let row = sqlx::query(
            "SELECT tenant_id, provider, tenant_features
             FROM public.customer_auth_resolve_oauth_state($1)",
        )
        .bind(state_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to resolve customer OAuth state tenant: {e}"
            ))
        })?;

        Ok(row.map(|r| ResolvedCustomerOAuthStateTenant {
            tenant_id: r.get("tenant_id"),
            provider: r.get("provider"),
            tenant_features: r.get("tenant_features"),
        }))
    }

    async fn get_config(&self, tenant_id: Uuid) -> Result<Option<CustomerAuthConfig>, AppError> {
        self.get_config_impl(tenant_id).await
    }

    async fn upsert_config(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerAuthConfigData,
    ) -> Result<CustomerAuthConfig, AppError> {
        self.upsert_config_impl(tenant_id, data).await
    }

    async fn list_oauth_providers(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<CustomerOAuthProviderRecord>, AppError> {
        self.list_oauth_providers_impl(tenant_id).await
    }

    async fn get_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<Option<CustomerOAuthProviderRecord>, AppError> {
        self.get_oauth_provider_impl(tenant_id, provider).await
    }

    async fn upsert_oauth_provider(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerOAuthProviderData,
    ) -> Result<CustomerOAuthProviderRecord, AppError> {
        self.upsert_oauth_provider_impl(tenant_id, data).await
    }

    async fn delete_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<bool, AppError> {
        self.delete_oauth_provider_impl(tenant_id, provider).await
    }

    async fn create_account(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
    ) -> Result<CustomerAccount, AppError> {
        self.create_account_impl(tenant_id, data).await
    }

    async fn create_account_with_optional_token(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
        initial_token: Option<InitialAuthTokenData>,
    ) -> Result<CustomerAccount, AppError> {
        self.create_account_with_optional_token_impl(tenant_id, data, initial_token)
            .await
    }

    async fn find_account_by_id(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Option<CustomerAccount>, AppError> {
        self.find_account_by_id_impl(tenant_id, account_id).await
    }

    async fn find_account_by_email(
        &self,
        tenant_id: Uuid,
        email: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        self.find_account_by_email_impl(tenant_id, email).await
    }

    async fn find_account_by_identity(
        &self,
        tenant_id: Uuid,
        provider: &str,
        provider_subject: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        self.find_account_by_identity_impl(tenant_id, provider, provider_subject)
            .await
    }

    async fn list_identities_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Vec<CustomerIdentity>, AppError> {
        self.list_identities_for_account_impl(tenant_id, account_id)
            .await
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
        self.link_identity_impl(
            tenant_id,
            account_id,
            provider,
            provider_subject,
            provider_email,
            email_verified,
        )
        .await
    }

    async fn update_account_profile(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: UpdateCustomerProfileData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        self.update_account_profile_impl(tenant_id, account_id, data)
            .await
    }

    async fn admin_update_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: AdminUpdateCustomerAccountData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        self.admin_update_account_impl(tenant_id, account_id, data)
            .await
    }

    async fn list_accounts(
        &self,
        tenant_id: Uuid,
        filter: &CustomerAccountListFilter,
    ) -> Result<(Vec<(CustomerAccount, Vec<CustomerIdentity>)>, u64), AppError> {
        self.list_accounts_impl(tenant_id, filter).await
    }

    async fn mark_email_verified(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError> {
        self.mark_email_verified_impl(tenant_id, account_id).await
    }

    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        password_hash: &str,
    ) -> Result<(), AppError> {
        self.update_password_hash_impl(tenant_id, account_id, password_hash)
            .await
    }

    async fn touch_last_login(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError> {
        self.touch_last_login_impl(tenant_id, account_id).await
    }

    async fn soft_delete_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<bool, AppError> {
        self.soft_delete_account_impl(tenant_id, account_id).await
    }

    async fn insert_refresh_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        token_family_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<Uuid, AppError> {
        self.insert_refresh_token_impl(
            tenant_id,
            account_id,
            token_family_id,
            token_hash,
            expires_at,
            device_info,
        )
        .await
    }

    async fn rotate_refresh_token(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<RotateCustomerRefreshOutcome, AppError> {
        self.rotate_refresh_token_impl(
            tenant_id,
            old_token_hash,
            new_token_hash,
            new_expires_at,
            device_info,
        )
        .await
    }

    async fn revoke_refresh_token_family_by_hash(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
    ) -> Result<u64, AppError> {
        self.revoke_refresh_token_family_by_hash_impl(tenant_id, token_hash)
            .await
    }

    async fn revoke_all_refresh_tokens_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<u64, AppError> {
        self.revoke_all_refresh_tokens_for_account_impl(tenant_id, account_id)
            .await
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
        self.replace_auth_token_impl(
            tenant_id,
            account_id,
            purpose,
            code_hash,
            expires_at,
            max_attempts,
        )
        .await
    }

    async fn verify_and_consume_auth_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
    ) -> Result<VerifyCustomerAuthTokenOutcome, AppError> {
        self.verify_and_consume_auth_token_impl(tenant_id, account_id, purpose, code_hash)
            .await
    }

    async fn insert_oauth_state(
        &self,
        tenant_id: Uuid,
        data: InsertCustomerOAuthStateData,
    ) -> Result<Uuid, AppError> {
        self.insert_oauth_state_impl(tenant_id, data).await
    }

    async fn consume_oauth_state(
        &self,
        tenant_id: Uuid,
        provider: &str,
        state_hash: &str,
    ) -> Result<Option<ConsumedCustomerOAuthState>, AppError> {
        self.consume_oauth_state_impl(tenant_id, provider, state_hash)
            .await
    }
}
