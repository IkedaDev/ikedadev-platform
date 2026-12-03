use crate::domain::models::{CreatedTenantUser, TenantUser};
use crate::domain::repositories::TenantUserRepository;
use crate::domain::services::{CreateIdpUserInput, IdentityProviderPort};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Request payload for provisioning a new tenant user with native Argon2id credentials.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateTenantUserCommand {
    /// User email address (case-insensitively unique per tenant).
    pub email: String,
    /// User full name.
    pub full_name: String,
    /// Optional initial password (8..=128 chars). Accepts legacy alias `temporary_password`.
    /// When omitted, a strong 16-character password is generated and returned once.
    #[serde(default, alias = "temporary_password")]
    pub initial_password: Option<String>,
    /// Roles/scopes assigned to the user.
    #[serde(default)]
    pub roles: Vec<String>,
    /// Optional override for whether the user must change password on first login.
    #[serde(default)]
    pub must_change_password: Option<bool>,
}

/// Use case: provisions a user via `IdentityProviderPort` and saves them in `tenant_users` under RLS.
pub struct CreateTenantUserUseCase {
    user_repo: Arc<dyn TenantUserRepository>,
    idp: Arc<dyn IdentityProviderPort>,
}

impl CreateTenantUserUseCase {
    #[must_use]
    pub fn new(
        user_repo: Arc<dyn TenantUserRepository>,
        idp: Arc<dyn IdentityProviderPort>,
    ) -> Self {
        Self { user_repo, idp }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: CreateTenantUserCommand,
    ) -> Result<CreatedTenantUser, AppError> {
        let email = cmd.email.trim().to_lowercase();
        if email.is_empty() || !email.contains('@') {
            return Err(AppError::BadRequest(
                "User 'email' must be a valid email address".to_string(),
            ));
        }

        let full_name = cmd.full_name.trim().to_string();
        if full_name.is_empty() {
            return Err(AppError::BadRequest(
                "User 'full_name' cannot be empty".to_string(),
            ));
        }

        let user_id = Uuid::new_v4();

        // 1. Provision credentials via IdentityProviderPort (Argon2id hash or external IdP)
        let provisioned = self
            .idp
            .create_user(CreateIdpUserInput {
                tenant_id,
                user_id,
                email: email.clone(),
                full_name: full_name.clone(),
                initial_password: cmd.initial_password,
                roles: cmd.roles.clone(),
                must_change_password: cmd.must_change_password,
            })
            .await?;

        // 2. Persist in tenant_users with PostgreSQL RLS
        let user = TenantUser::new(
            tenant_id,
            provisioned.user_id,
            email,
            full_name,
            cmd.roles,
            provisioned.must_change_password,
        );

        match self
            .user_repo
            .create(tenant_id, &user, provisioned.password_hash.as_deref())
            .await
        {
            Ok(saved) => Ok(CreatedTenantUser {
                user: saved,
                generated_password: provisioned.generated_password,
            }),
            Err(err) => {
                if let Err(idp_err) = self.idp.disable_user(tenant_id, provisioned.user_id).await {
                    tracing::error!(
                        user_id = %provisioned.user_id,
                        error = %idp_err,
                        "Compensating IdP disable failed after DB error"
                    );
                }
                Err(err)
            }
        }
    }
}

/// Use case: lists all active users for the authenticated tenant.
pub struct ListTenantUsersUseCase {
    user_repo: Arc<dyn TenantUserRepository>,
}

impl ListTenantUsersUseCase {
    #[must_use]
    pub fn new(user_repo: Arc<dyn TenantUserRepository>) -> Self {
        Self { user_repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<Vec<TenantUser>, AppError> {
        self.user_repo.find_by_tenant(tenant_id).await
    }
}

/// Use case: revokes active sessions via `IdentityProviderPort` and soft-deletes in `tenant_users`.
pub struct DeleteTenantUserUseCase {
    user_repo: Arc<dyn TenantUserRepository>,
    idp: Arc<dyn IdentityProviderPort>,
}

impl DeleteTenantUserUseCase {
    #[must_use]
    pub fn new(
        user_repo: Arc<dyn TenantUserRepository>,
        idp: Arc<dyn IdentityProviderPort>,
    ) -> Self {
        Self { user_repo, idp }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        caller_is_platform_admin: bool,
    ) -> Result<(), AppError> {
        let Some(existing) = self.user_repo.find_by_id(tenant_id, id).await? else {
            return Err(AppError::NotFound(format!("User with ID '{id}' not found")));
        };

        if !caller_is_platform_admin
            && existing
                .roles
                .iter()
                .any(|r| r.trim().eq_ignore_ascii_case("platform:admin") || r.trim() == "*")
        {
            return Err(AppError::Forbidden(
                "Cannot delete a 'platform:admin' user without 'platform:admin' scope".to_string(),
            ));
        }

        self.idp.disable_user(tenant_id, existing.id).await?;

        let deleted = self.user_repo.soft_delete(tenant_id, id).await?;
        if !deleted {
            return Err(AppError::NotFound(format!("User with ID '{id}' not found")));
        }

        Ok(())
    }
}
