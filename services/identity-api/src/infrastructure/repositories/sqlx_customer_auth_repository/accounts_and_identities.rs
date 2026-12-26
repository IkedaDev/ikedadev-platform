use super::SqlxCustomerAuthRepository;
use crate::domain::models::{CustomerAccount, CustomerIdentity};
use crate::domain::repositories::{
    AdminUpdateCustomerAccountData, CreateCustomerAccountData, CustomerAccountListFilter,
    InitialAuthTokenData, UpdateCustomerProfileData,
};
use crate::infrastructure::database::begin_tenant_tx;
use ikeda_core::error::AppError;
use sqlx::{postgres::PgRow, QueryBuilder, Row};
use std::collections::HashMap;
use uuid::Uuid;

fn map_account_row(row: &PgRow) -> CustomerAccount {
    CustomerAccount {
        id: row.get("id"),
        tenant_id: row.get("tenant_id"),
        email: row.get("email"),
        password_hash: row.get("password_hash"),
        full_name: row.get("full_name"),
        avatar_url: row.get("avatar_url"),
        email_verified_at: row.get("email_verified_at"),
        is_active: row.get("is_active"),
        crm_client_id: row.get("crm_client_id"),
        metadata: row.get("metadata"),
        last_login_at: row.get("last_login_at"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
        deleted_at: row.get("deleted_at"),
    }
}

fn map_identity_row(row: &PgRow) -> CustomerIdentity {
    CustomerIdentity {
        id: row.get("id"),
        tenant_id: row.get("tenant_id"),
        customer_account_id: row.get("customer_account_id"),
        provider: row.get("provider"),
        provider_subject: row.get("provider_subject"),
        provider_email: row.get("provider_email"),
        email_verified: row.get("email_verified"),
        linked_at: row.get("linked_at"),
    }
}

impl SqlxCustomerAuthRepository {
    pub(crate) async fn create_account_impl(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
    ) -> Result<CustomerAccount, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let email = data.email.trim().to_ascii_lowercase();

        let row = sqlx::query(
            "INSERT INTO customer_accounts (
                tenant_id, email, password_hash, full_name, avatar_url,
                email_verified_at, crm_client_id, metadata
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id, tenant_id, email, password_hash, full_name, avatar_url,
                       email_verified_at, is_active, crm_client_id, metadata,
                       last_login_at, created_at, updated_at, deleted_at",
        )
        .bind(tenant_id)
        .bind(&email)
        .bind(data.password_hash)
        .bind(data.full_name)
        .bind(data.avatar_url)
        .bind(data.email_verified_at)
        .bind(data.crm_client_id)
        .bind(data.metadata)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            if let Some(db_err) = e.as_database_error() {
                if db_err.code().as_deref() == Some("23505") {
                    return AppError::Conflict(
                        "A customer account with this email already exists".to_string(),
                    );
                }
            }
            AppError::DatabaseError(format!("Failed to create customer_account: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit create_account tx: {e}"))
        })?;
        Ok(map_account_row(&row))
    }

    pub(crate) async fn create_account_with_optional_token_impl(
        &self,
        tenant_id: Uuid,
        data: CreateCustomerAccountData,
        initial_token: Option<InitialAuthTokenData>,
    ) -> Result<CustomerAccount, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let email = data.email.trim().to_ascii_lowercase();

        if let Some(crm_client_id) = data.crm_client_id {
            let existing_link: Option<Uuid> = sqlx::query_scalar(
                "SELECT id
                 FROM customer_accounts
                 WHERE tenant_id = $1
                   AND crm_client_id = $2
                   AND deleted_at IS NULL
                 LIMIT 1",
            )
            .bind(tenant_id)
            .bind(crm_client_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to check existing crm_client_id link: {e}"))
            })?;

            if existing_link.is_some() {
                return Err(AppError::ConflictWithCode {
                    code: "CRM_CLIENT_ALREADY_LINKED".to_string(),
                    message: "This CRM client is already linked to an active customer account"
                        .to_string(),
                    details: serde_json::json!({ "crm_client_id": crm_client_id }),
                });
            }
        }

        let row = sqlx::query(
            "INSERT INTO customer_accounts (
                tenant_id, email, password_hash, full_name, avatar_url,
                email_verified_at, crm_client_id, metadata
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id, tenant_id, email, password_hash, full_name, avatar_url,
                       email_verified_at, is_active, crm_client_id, metadata,
                       last_login_at, created_at, updated_at, deleted_at",
        )
        .bind(tenant_id)
        .bind(&email)
        .bind(data.password_hash)
        .bind(data.full_name)
        .bind(data.avatar_url)
        .bind(data.email_verified_at)
        .bind(data.crm_client_id)
        .bind(data.metadata)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            if let Some(db_err) = e.as_database_error() {
                if db_err.code().as_deref() == Some("23505") {
                    return AppError::ConflictWithCode {
                        code: "CUSTOMER_ACCOUNT_ALREADY_EXISTS".to_string(),
                        message: "A customer account with this email already exists".to_string(),
                        details: serde_json::Value::Null,
                    };
                }
            }
            AppError::DatabaseError(format!("Failed to create customer_account: {e}"))
        })?;

        let account = map_account_row(&row);

        if let Some(tok) = initial_token {
            sqlx::query(
                "UPDATE customer_auth_tokens
                 SET consumed_at = NOW()
                 WHERE tenant_id = $1
                   AND customer_account_id = $2
                   AND purpose = $3
                   AND consumed_at IS NULL",
            )
            .bind(tenant_id)
            .bind(account.id)
            .bind(tok.purpose.as_str())
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to invalidate prior customer auth tokens: {e}"
                ))
            })?;

            sqlx::query(
                "INSERT INTO customer_auth_tokens (
                    tenant_id, customer_account_id, purpose, code_hash, expires_at, max_attempts
                 )
                 VALUES ($1, $2, $3, $4, $5, $6)",
            )
            .bind(tenant_id)
            .bind(account.id)
            .bind(tok.purpose.as_str())
            .bind(&tok.code_hash)
            .bind(tok.expires_at)
            .bind(tok.max_attempts)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to insert activation auth token: {e}"))
            })?;
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to commit create_account_with_optional_token tx: {e}"
            ))
        })?;
        Ok(account)
    }

    pub(crate) async fn find_account_by_id_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "SELECT id, tenant_id, email, password_hash, full_name, avatar_url,
                    email_verified_at, is_active, crm_client_id, metadata,
                    last_login_at, created_at, updated_at, deleted_at
             FROM customer_accounts
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch customer_account: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_account_by_id tx: {e}"))
        })?;
        Ok(row.as_ref().map(map_account_row))
    }

    pub(crate) async fn find_account_by_email_impl(
        &self,
        tenant_id: Uuid,
        email: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "SELECT id, tenant_id, email, password_hash, full_name, avatar_url,
                    email_verified_at, is_active, crm_client_id, metadata,
                    last_login_at, created_at, updated_at, deleted_at
             FROM customer_accounts
             WHERE tenant_id = $1 AND LOWER(email) = LOWER(TRIM($2)) AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(email)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch customer_account by email: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_account_by_email tx: {e}"))
        })?;
        Ok(row.as_ref().map(map_account_row))
    }

    pub(crate) async fn find_account_by_identity_impl(
        &self,
        tenant_id: Uuid,
        provider: &str,
        provider_subject: &str,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "SELECT a.id, a.tenant_id, a.email, a.password_hash, a.full_name, a.avatar_url,
                    a.email_verified_at, a.is_active, a.crm_client_id, a.metadata,
                    a.last_login_at, a.created_at, a.updated_at, a.deleted_at
             FROM customer_accounts a
             INNER JOIN customer_identities i
                ON i.customer_account_id = a.id AND i.tenant_id = a.tenant_id
             WHERE i.tenant_id = $1
               AND i.provider = $2
               AND i.provider_subject = $3
               AND a.deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(provider.trim().to_ascii_lowercase())
        .bind(provider_subject)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch customer_account by identity: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit find_account_by_identity tx: {e}"))
        })?;
        Ok(row.as_ref().map(map_account_row))
    }

    pub(crate) async fn list_identities_for_account_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<Vec<CustomerIdentity>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query(
            "SELECT id, tenant_id, customer_account_id, provider, provider_subject,
                    provider_email, email_verified, linked_at
             FROM customer_identities
             WHERE tenant_id = $1 AND customer_account_id = $2
             ORDER BY linked_at ASC",
        )
        .bind(tenant_id)
        .bind(account_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list customer_identities: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit list_identities tx: {e}"))
        })?;
        Ok(rows.iter().map(map_identity_row).collect())
    }

    pub(crate) async fn link_identity_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        provider: &str,
        provider_subject: &str,
        provider_email: Option<&str>,
        email_verified: bool,
    ) -> Result<CustomerIdentity, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "INSERT INTO customer_identities (
                tenant_id, customer_account_id, provider, provider_subject,
                provider_email, email_verified
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (tenant_id, provider, provider_subject) DO UPDATE SET
                provider_email = EXCLUDED.provider_email,
                email_verified = EXCLUDED.email_verified
             RETURNING id, tenant_id, customer_account_id, provider, provider_subject,
                       provider_email, email_verified, linked_at",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(provider.trim().to_ascii_lowercase())
        .bind(provider_subject)
        .bind(provider_email)
        .bind(email_verified)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to link customer_identity: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit link_identity tx: {e}"))
        })?;
        Ok(map_identity_row(&row))
    }

    pub(crate) async fn update_account_profile_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: UpdateCustomerProfileData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let existing = sqlx::query(
            "SELECT id, tenant_id, email, password_hash, full_name, avatar_url,
                    email_verified_at, is_active, crm_client_id, metadata,
                    last_login_at, created_at, updated_at, deleted_at
             FROM customer_accounts
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL AND is_active = true
             FOR UPDATE",
        )
        .bind(tenant_id)
        .bind(account_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock customer_account: {e}")))?;

        let Some(existing_row) = existing else {
            tx.commit().await.ok();
            return Ok(None);
        };
        let current = map_account_row(&existing_row);
        let full_name = data.full_name.unwrap_or(current.full_name);
        let avatar_url = data.avatar_url.unwrap_or(current.avatar_url);
        let metadata = data.metadata.unwrap_or(current.metadata);

        let updated = sqlx::query(
            "UPDATE customer_accounts
             SET full_name = $3, avatar_url = $4, metadata = $5, updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
             RETURNING id, tenant_id, email, password_hash, full_name, avatar_url,
                       email_verified_at, is_active, crm_client_id, metadata,
                       last_login_at, created_at, updated_at, deleted_at",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(full_name)
        .bind(avatar_url)
        .bind(metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update customer profile: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update_account_profile tx: {e}"))
        })?;
        Ok(updated.as_ref().map(map_account_row))
    }

    pub(crate) async fn admin_update_account_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        data: AdminUpdateCustomerAccountData,
    ) -> Result<Option<CustomerAccount>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let existing = sqlx::query(
            "SELECT id, tenant_id, email, password_hash, full_name, avatar_url,
                    email_verified_at, is_active, crm_client_id, metadata,
                    last_login_at, created_at, updated_at, deleted_at
             FROM customer_accounts
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
             FOR UPDATE",
        )
        .bind(tenant_id)
        .bind(account_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock customer_account: {e}")))?;

        let Some(existing_row) = existing else {
            tx.commit().await.ok();
            return Ok(None);
        };
        let current = map_account_row(&existing_row);
        let is_active = data.is_active.unwrap_or(current.is_active);
        let crm_client_id = data.crm_client_id.unwrap_or(current.crm_client_id);
        let full_name = data.full_name.unwrap_or(current.full_name);
        let metadata = data.metadata.unwrap_or(current.metadata);

        let updated = sqlx::query(
            "UPDATE customer_accounts
             SET is_active = $3, crm_client_id = $4, full_name = $5, metadata = $6, updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
             RETURNING id, tenant_id, email, password_hash, full_name, avatar_url,
                       email_verified_at, is_active, crm_client_id, metadata,
                       last_login_at, created_at, updated_at, deleted_at",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(is_active)
        .bind(crm_client_id)
        .bind(full_name)
        .bind(metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to admin-update account: {e}")))?;

        // If account was deactivated, revoke all active refresh tokens immediately.
        if !is_active {
            sqlx::query(
                "UPDATE customer_refresh_tokens
                 SET revoked_at = NOW()
                 WHERE tenant_id = $1 AND customer_account_id = $2 AND revoked_at IS NULL",
            )
            .bind(tenant_id)
            .bind(account_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to revoke tokens on account deactivation: {e}"
                ))
            })?;
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit admin_update_account tx: {e}"))
        })?;
        Ok(updated.as_ref().map(map_account_row))
    }

    pub(crate) async fn list_accounts_impl(
        &self,
        tenant_id: Uuid,
        filter: &CustomerAccountListFilter,
    ) -> Result<(Vec<(CustomerAccount, Vec<CustomerIdentity>)>, u64), AppError> {
        let page = filter.page.max(1);
        let limit = filter.limit.clamp(1, 100);
        let offset = (page - 1).saturating_mul(limit);

        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb = QueryBuilder::<sqlx::Postgres>::new(
            "SELECT COUNT(*) FROM customer_accounts WHERE tenant_id = ",
        );
        count_qb.push_bind(tenant_id);
        count_qb.push(" AND deleted_at IS NULL");
        apply_account_filters(&mut count_qb, filter);

        let total_i64: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to count customer_accounts: {e}"))
            })?;
        let total = u64::try_from(total_i64).unwrap_or(0);

        let mut data_qb = QueryBuilder::<sqlx::Postgres>::new(
            "SELECT id, tenant_id, email, password_hash, full_name, avatar_url,
                    email_verified_at, is_active, crm_client_id, metadata,
                    last_login_at, created_at, updated_at, deleted_at
             FROM customer_accounts WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        data_qb.push(" AND deleted_at IS NULL");
        apply_account_filters(&mut data_qb, filter);
        data_qb.push(" ORDER BY created_at DESC LIMIT ");
        data_qb.push_bind(i64::try_from(limit).unwrap_or(20));
        data_qb.push(" OFFSET ");
        data_qb.push_bind(i64::try_from(offset).unwrap_or(0));

        let rows = data_qb.build().fetch_all(&mut *tx).await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to list customer_accounts: {e}"))
        })?;

        let accounts: Vec<CustomerAccount> = rows.iter().map(map_account_row).collect();
        let account_ids: Vec<Uuid> = accounts.iter().map(|a| a.id).collect();

        let mut identities_map: HashMap<Uuid, Vec<CustomerIdentity>> = HashMap::new();
        if !account_ids.is_empty() {
            let id_rows = sqlx::query(
                "SELECT id, tenant_id, customer_account_id, provider, provider_subject,
                        provider_email, email_verified, linked_at
                 FROM customer_identities
                 WHERE tenant_id = $1 AND customer_account_id = ANY($2)
                 ORDER BY linked_at ASC",
            )
            .bind(tenant_id)
            .bind(&account_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to batch-load customer_identities: {e}"))
            })?;

            for r in &id_rows {
                let ident = map_identity_row(r);
                identities_map
                    .entry(ident.customer_account_id)
                    .or_default()
                    .push(ident);
            }
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit list_accounts tx: {e}"))
        })?;

        let items = accounts
            .into_iter()
            .map(|acc| {
                let idents = identities_map.remove(&acc.id).unwrap_or_default();
                (acc, idents)
            })
            .collect();

        Ok((items, total))
    }

    pub(crate) async fn mark_email_verified_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            "UPDATE customer_accounts
             SET email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to mark email verified: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit mark_email_verified tx: {e}"))
        })?;
        Ok(())
    }

    pub(crate) async fn update_password_hash_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        password_hash: &str,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            "UPDATE customer_accounts
             SET password_hash = $3, updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(password_hash)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update customer password: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit update_password_hash tx: {e}"))
        })?;
        Ok(())
    }

    pub(crate) async fn touch_last_login_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<(), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        sqlx::query(
            "UPDATE customer_accounts
             SET last_login_at = NOW(), updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update last_login_at: {e}")))?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit touch_last_login tx: {e}"))
        })?;
        Ok(())
    }

    pub(crate) async fn soft_delete_account_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE customer_accounts
             SET is_active = false, deleted_at = NOW(), updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to soft-delete customer_account: {e}"))
        })?;

        if res.rows_affected() > 0 {
            sqlx::query(
                "UPDATE customer_refresh_tokens
                 SET revoked_at = NOW()
                 WHERE tenant_id = $1 AND customer_account_id = $2 AND revoked_at IS NULL",
            )
            .bind(tenant_id)
            .bind(account_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to revoke refresh tokens on soft delete: {e}"
                ))
            })?;
        }

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit soft_delete_account tx: {e}"))
        })?;
        Ok(res.rows_affected() > 0)
    }
}

fn apply_account_filters<'a>(
    qb: &mut QueryBuilder<'a, sqlx::Postgres>,
    filter: &'a CustomerAccountListFilter,
) {
    if let Some(ref q) = filter.search {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            let pattern = format!("%{trimmed}%");
            qb.push(" AND (email ILIKE ");
            qb.push_bind(pattern.clone());
            qb.push(" OR COALESCE(full_name, '') ILIKE ");
            qb.push_bind(pattern);
            qb.push(")");
        }
    }
    if let Some(active) = filter.is_active {
        qb.push(" AND is_active = ");
        qb.push_bind(active);
    }
    if let Some(crm_id) = filter.crm_client_id {
        qb.push(" AND crm_client_id = ");
        qb.push_bind(crm_id);
    }
}
