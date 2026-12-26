use crate::domain::models::{
    ConsumedCustomerOAuthState, CustomerAccount, CustomerAuthConfig, CustomerAuthTokenPurpose,
    CustomerIdentity, CustomerOAuthProviderRecord, ResolvedCustomerOAuthStateTenant,
    ResolvedCustomerRefreshTenant, ResolvedCustomerTenant, RotateCustomerRefreshOutcome,
    VerifyCustomerAuthTokenOutcome,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Filter & pagination parameters for admin listing of `customer_accounts`.
#[derive(Debug, Clone, Default)]
pub struct CustomerAccountListFilter {
    pub search: Option<String>,
    pub is_active: Option<bool>,
    pub crm_client_id: Option<Uuid>,
    pub page: u64,
    pub limit: u64,
}

/// Input for creating or updating a per-tenant `customer_auth_configs` row.
#[derive(Debug, Clone)]
pub struct UpsertCustomerAuthConfigData {
    pub allow_self_registration: bool,
    pub password_enabled: bool,
    pub otp_enabled: bool,
    pub require_email_verification: bool,
    pub allowed_redirect_origins: Vec<String>,
    pub access_token_ttl_seconds: i32,
    pub refresh_token_ttl_days: i32,
}

/// Input for upserting a per-tenant `customer_oauth_providers` row.
#[derive(Debug, Clone)]
pub struct UpsertCustomerOAuthProviderData {
    pub provider: String,
    pub is_enabled: bool,
    pub client_id: String,
    pub client_secret_encrypted: Option<serde_json::Value>,
    pub scopes: Vec<String>,
    pub extra_config: serde_json::Value,
}

/// Input for creating a new `customer_accounts` row.
#[derive(Debug, Clone)]
pub struct CreateCustomerAccountData {
    pub email: String,
    pub password_hash: Option<String>,
    pub full_name: Option<String>,
    pub avatar_url: Option<String>,
    pub email_verified_at: Option<DateTime<Utc>>,
    pub crm_client_id: Option<Uuid>,
    pub metadata: serde_json::Value,
}

/// Optional initial single-use auth token created atomically alongside a customer account.
#[derive(Debug, Clone)]
pub struct InitialAuthTokenData {
    pub purpose: CustomerAuthTokenPurpose,
    pub code_hash: String,
    pub expires_at: DateTime<Utc>,
    pub max_attempts: i32,
}

/// Input for updating customer profile (`/me`).
#[derive(Debug, Clone, Default)]
pub struct UpdateCustomerProfileData {
    pub full_name: Option<Option<String>>,
    pub avatar_url: Option<Option<String>>,
    pub metadata: Option<serde_json::Value>,
}

/// Input for admin patch of a customer account.
#[derive(Debug, Clone, Default)]
pub struct AdminUpdateCustomerAccountData {
    pub is_active: Option<bool>,
    pub crm_client_id: Option<Option<Uuid>>,
    pub full_name: Option<Option<String>>,
    pub metadata: Option<serde_json::Value>,
}

/// Input for persisting a single-use OAuth PKCE state.
#[derive(Debug, Clone)]
pub struct InsertCustomerOAuthStateData {
    pub state_hash: String,
    pub provider: String,
    pub pkce_verifier_encrypted: serde_json::Value,
    pub nonce: String,
    pub redirect_uri: String,
    pub expires_at: DateTime<Utc>,
}

/// Repository port for all B2C Customer Auth persistence (RLS-scoped per `tenant_id`).
#[async_trait]
pub trait CustomerAuthRepository: Send + Sync {
    // ── Pre-RLS SECURITY DEFINER Lookups ──────────────────────────────────────
    async fn resolve_tenant_by_slug(
        &self,
        tenant_slug: &str,
    ) -> Result<Option<ResolvedCustomerTenant>, AppError>;

    async fn resolve_refresh_token_tenant(
        &self,
        token_hash: &str,
    ) -> Result<Option<ResolvedCustomerRefreshTenant>, AppError>;

    async fn resolve_oauth_state_tenant(
        &self,
        state_hash: &str,
    ) -> Result<Option<ResolvedCustomerOAuthStateTenant>, AppError>;

    // ── Tenant B2C Config & OAuth Providers ───────────────────────────────────
    async fn get_config(&self, tenant_id: Uuid) -> Result<Option<CustomerAuthConfig>, AppError>;

    async fn upsert_config(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerAuthConfigData,
    ) -> Result<CustomerAuthConfig, AppError>;

    async fn list_oauth_providers(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<CustomerOAuthProviderRecord>, AppError>;

    async fn get_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<Option<CustomerOAuthProviderRecord>, AppError>;

    async fn upsert_oauth_provider(
        &self,
        tenant_id: Uuid,
        data: UpsertCustomerOAuthProviderData,
    ) -> Result<CustomerOAuthProviderRecord, AppError>;

    async fn delete_oauth_provider(
        &self,
        tenant_id: Uuid,
        provider: &str,
    ) -> Result<bool, AppError>;

    // ── Customer Accounts & Linked Identities ─────────────────────────────────
    async fn create_account(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
    ) -> Result<CustomerAccount, AppError>;

    /// Atomically creates a customer account (verifying `crm_client_id` uniqueness among active
    /// accounts in the same tenant) and optionally invalidates prior tokens and inserts an
    /// initial single-use auth token within the same RLS transaction.
    async fn create_account_with_optional_token(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
        initial_token: Option<InitialAuthTokenData>,
    ) -> Result<CustomerAccount, AppError>;

    async fn find_account_by_id(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Option<CustomerAccount>, AppError>;

    async fn find_account_by_email(
        &self,
        tenant_id: Uuid,
        email: &str,
    ) -> Result<Option<CustomerAccount>, AppError>;

    async fn find_account_by_identity(
        &self,
        tenant_id: Uuid,
        provider: &str,
        provider_subject: &str,
    ) -> Result<Option<CustomerAccount>, AppError>;

    async fn list_identities_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Vec<CustomerIdentity>, AppError>;

    async fn link_identity(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        provider: &str,
        provider_subject: &str,
        provider_email: Option<&str>,
        email_verified: bool,
    ) -> Result<CustomerIdentity, AppError>;

    async fn update_account_profile(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: UpdateCustomerProfileData,
    ) -> Result<Option<CustomerAccount>, AppError>;

    async fn admin_update_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: AdminUpdateCustomerAccountData,
    ) -> Result<Option<CustomerAccount>, AppError>;

    async fn list_accounts(
        &self,
        tenant_id: Uuid,
        filter: &CustomerAccountListFilter,
    ) -> Result<(Vec<(CustomerAccount, Vec<CustomerIdentity>)>, u64), AppError>;

    async fn mark_email_verified(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError>;

    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        password_hash: &str,
    ) -> Result<(), AppError>;

    async fn touch_last_login(&self, tenant_id: Uuid, account_id: Uuid) -> Result<(), AppError>;

    async fn soft_delete_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<bool, AppError>;

    // ── Refresh Tokens (Rotation + Family Reuse Detection) ────────────────────
    async fn insert_refresh_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        token_family_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<Uuid, AppError>;

    async fn rotate_refresh_token(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<RotateCustomerRefreshOutcome, AppError>;

    async fn revoke_refresh_token_family_by_hash(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
    ) -> Result<u64, AppError>;

    async fn revoke_all_refresh_tokens_for_account(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<u64, AppError>;

    // ── Single-Use Auth Tokens (OTP, Reset Password, Verify Email) ────────────
    /// Atomically invalidates any prior unconsumed tokens of the same `(account_id, purpose)`
    /// and inserts the newly issued hashed token.
    async fn replace_auth_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
        expires_at: DateTime<Utc>,
        max_attempts: i32,
    ) -> Result<Uuid, AppError>;

    /// Atomically verifies `code_hash` against the latest active token for `(account_id, purpose)`:
    /// increments `attempts` on mismatch (locking at `max_attempts`), or sets `consumed_at = NOW()`
    /// on match.
    async fn verify_and_consume_auth_token(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
    ) -> Result<VerifyCustomerAuthTokenOutcome, AppError>;

    // ── Single-Use OAuth PKCE States ──────────────────────────────────────────
    async fn insert_oauth_state(
        &self,
        tenant_id: Uuid,
        data: InsertCustomerOAuthStateData,
    ) -> Result<Uuid, AppError>;

    /// Atomically consumes an unexpired, unconsumed OAuth state matching `(state_hash, tenant_id, provider)`.
    async fn consume_oauth_state(
        &self,
        tenant_id: Uuid,
        provider: &str,
        state_hash: &str,
    ) -> Result<Option<ConsumedCustomerOAuthState>, AppError>;
}
