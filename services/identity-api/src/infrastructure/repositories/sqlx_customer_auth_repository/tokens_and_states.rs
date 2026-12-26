use super::SqlxCustomerAuthRepository;
use crate::domain::models::{
    ConsumedCustomerOAuthState, CustomerAuthTokenPurpose, RotateCustomerRefreshOutcome,
    VerifyCustomerAuthTokenOutcome,
};
use crate::domain::repositories::InsertCustomerOAuthStateData;
use crate::infrastructure::database::begin_tenant_tx;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::Row;
use uuid::Uuid;

fn constant_time_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

impl SqlxCustomerAuthRepository {
    pub(crate) async fn insert_refresh_token_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        token_family_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<Uuid, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO customer_refresh_tokens (
                tenant_id, customer_account_id, token_family_id, token_hash, expires_at, device_info
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(token_family_id)
        .bind(token_hash)
        .bind(expires_at)
        .bind(device_info)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to insert customer refresh token: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit insert_refresh_token tx: {e}"))
        })?;
        Ok(id)
    }

    pub(crate) async fn rotate_refresh_token_impl(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        device_info: serde_json::Value,
    ) -> Result<RotateCustomerRefreshOutcome, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query(
            "SELECT id, customer_account_id, token_family_id, expires_at, revoked_at
             FROM customer_refresh_tokens
             WHERE tenant_id = $1 AND token_hash = $2
             FOR UPDATE",
        )
        .bind(tenant_id)
        .bind(old_token_hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to lock customer refresh token: {e}"))
        })?;

        let Some(r) = row else {
            tx.commit().await.ok();
            return Ok(RotateCustomerRefreshOutcome::InvalidOrExpired);
        };

        let old_id: Uuid = r.get("id");
        let account_id: Uuid = r.get("customer_account_id");
        let family_id: Uuid = r.get("token_family_id");
        let expires_at: DateTime<Utc> = r.get("expires_at");
        let revoked_at: Option<DateTime<Utc>> = r.get("revoked_at");

        if revoked_at.is_some() {
            // Token reuse detected -> revoke entire token family immediately!
            sqlx::query(
                "UPDATE customer_refresh_tokens
                 SET revoked_at = COALESCE(revoked_at, NOW())
                 WHERE tenant_id = $1 AND token_family_id = $2",
            )
            .bind(tenant_id)
            .bind(family_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to revoke compromised customer refresh family: {e}"
                ))
            })?;

            tx.commit().await.map_err(|e| {
                AppError::DatabaseError(format!("Failed to commit family revocation tx: {e}"))
            })?;

            return Ok(RotateCustomerRefreshOutcome::ReuseDetected {
                token_family_id: family_id,
            });
        }

        if expires_at <= Utc::now() {
            tx.commit().await.ok();
            return Ok(RotateCustomerRefreshOutcome::InvalidOrExpired);
        }

        let new_id: Uuid = sqlx::query_scalar(
            "INSERT INTO customer_refresh_tokens (
                tenant_id, customer_account_id, token_family_id, token_hash, expires_at, device_info
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(family_id)
        .bind(new_token_hash)
        .bind(new_expires_at)
        .bind(device_info)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to insert rotated customer refresh token: {e}"
            ))
        })?;

        sqlx::query(
            "UPDATE customer_refresh_tokens
             SET revoked_at = NOW(), replaced_by_id = $3
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(tenant_id)
        .bind(old_id)
        .bind(new_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to revoke rotated customer refresh token: {e}"
            ))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit refresh rotation tx: {e}"))
        })?;

        Ok(RotateCustomerRefreshOutcome::Rotated {
            customer_account_id: account_id,
            token_family_id: family_id,
        })
    }

    pub(crate) async fn revoke_refresh_token_family_by_hash_impl(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
    ) -> Result<u64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let family_id: Option<Uuid> = sqlx::query_scalar(
            "SELECT token_family_id
             FROM customer_refresh_tokens
             WHERE tenant_id = $1 AND token_hash = $2",
        )
        .bind(tenant_id)
        .bind(token_hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to lookup customer refresh family: {e}"))
        })?;

        let affected = if let Some(fid) = family_id {
            sqlx::query(
                "UPDATE customer_refresh_tokens
                 SET revoked_at = NOW()
                 WHERE tenant_id = $1 AND token_family_id = $2 AND revoked_at IS NULL",
            )
            .bind(tenant_id)
            .bind(fid)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to revoke customer refresh family: {e}"))
            })?
            .rows_affected()
        } else {
            0
        };

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit revoke family tx: {e}"))
        })?;
        Ok(affected)
    }

    pub(crate) async fn revoke_all_refresh_tokens_for_account_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
    ) -> Result<u64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE customer_refresh_tokens
             SET revoked_at = NOW()
             WHERE tenant_id = $1 AND customer_account_id = $2 AND revoked_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to revoke all customer refresh tokens: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit revoke all tokens tx: {e}"))
        })?;
        Ok(res.rows_affected())
    }

    pub(crate) async fn replace_auth_token_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
        expires_at: DateTime<Utc>,
        max_attempts: i32,
    ) -> Result<Uuid, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // Atomically invalidate any previous unconsumed tokens for the same (account_id, purpose)
        sqlx::query(
            "UPDATE customer_auth_tokens
             SET consumed_at = NOW()
             WHERE tenant_id = $1
               AND customer_account_id = $2
               AND purpose = $3
               AND consumed_at IS NULL",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(purpose.as_str())
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to invalidate prior customer auth tokens: {e}"
            ))
        })?;

        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO customer_auth_tokens (
                tenant_id, customer_account_id, purpose, code_hash, expires_at, max_attempts
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(purpose.as_str())
        .bind(code_hash)
        .bind(expires_at)
        .bind(max_attempts)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to insert customer auth token: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit replace_auth_token tx: {e}"))
        })?;
        Ok(id)
    }

    pub(crate) async fn verify_and_consume_auth_token_impl(
        &self,
        tenant_id: Uuid,
        account_id: Uuid,
        purpose: CustomerAuthTokenPurpose,
        code_hash: &str,
    ) -> Result<VerifyCustomerAuthTokenOutcome, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query(
            "SELECT id, code_hash, expires_at, attempts, max_attempts
             FROM customer_auth_tokens
             WHERE tenant_id = $1
               AND customer_account_id = $2
               AND purpose = $3
               AND consumed_at IS NULL
             ORDER BY created_at DESC
             LIMIT 1
             FOR UPDATE",
        )
        .bind(tenant_id)
        .bind(account_id)
        .bind(purpose.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock customer auth token: {e}")))?;

        let Some(r) = row else {
            tx.commit().await.ok();
            return Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired);
        };

        let token_id: Uuid = r.get("id");
        let stored_hash: String = r.get("code_hash");
        let expires_at: DateTime<Utc> = r.get("expires_at");
        let attempts: i32 = r.get("attempts");
        let max_attempts: i32 = r.get("max_attempts");

        if expires_at <= Utc::now() {
            sqlx::query(
                "UPDATE customer_auth_tokens SET consumed_at = NOW() WHERE tenant_id = $1 AND id = $2",
            )
            .bind(tenant_id)
            .bind(token_id)
            .execute(&mut *tx)
            .await
            .ok();
            tx.commit().await.ok();
            return Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired);
        }

        if attempts >= max_attempts {
            sqlx::query(
                "UPDATE customer_auth_tokens SET consumed_at = NOW() WHERE tenant_id = $1 AND id = $2",
            )
            .bind(tenant_id)
            .bind(token_id)
            .execute(&mut *tx)
            .await
            .ok();
            tx.commit().await.ok();
            return Ok(VerifyCustomerAuthTokenOutcome::AttemptsExhausted);
        }

        if constant_time_eq_bytes(stored_hash.as_bytes(), code_hash.as_bytes()) {
            let consumed = sqlx::query(
                "UPDATE customer_auth_tokens
                 SET consumed_at = NOW()
                 WHERE tenant_id = $1
                   AND id = $2
                   AND consumed_at IS NULL
                   AND expires_at > NOW()
                   AND attempts < max_attempts",
            )
            .bind(tenant_id)
            .bind(token_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to consume customer auth token: {e}"))
            })?;

            if consumed.rows_affected() == 0 {
                tx.commit().await.ok();
                return Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired);
            }

            if purpose == CustomerAuthTokenPurpose::VerifyEmail {
                sqlx::query(
                    "UPDATE customer_accounts
                     SET email_verified_at = COALESCE(email_verified_at, NOW()),
                         updated_at = NOW()
                     WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL",
                )
                .bind(tenant_id)
                .bind(account_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!(
                        "Failed to stamp email_verified_at atomically: {e}"
                    ))
                })?;
            }

            tx.commit().await.map_err(|e| {
                AppError::DatabaseError(format!("Failed to commit token consumption tx: {e}"))
            })?;

            return Ok(VerifyCustomerAuthTokenOutcome::Consumed {
                customer_account_id: account_id,
            });
        }

        // Mismatch: atomically increment attempts and lock token if max_attempts reached.
        // MUST commit before returning so failed attempts are never rolled back on Drop.
        let new_attempts = attempts.saturating_add(1);
        sqlx::query(
            "UPDATE customer_auth_tokens
             SET attempts = attempts + 1,
                 consumed_at = CASE WHEN attempts + 1 >= max_attempts THEN NOW() ELSE NULL END
             WHERE tenant_id = $1
               AND id = $2
               AND consumed_at IS NULL",
        )
        .bind(tenant_id)
        .bind(token_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to increment customer auth token attempts: {e}"
            ))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit attempt increment tx: {e}"))
        })?;

        if new_attempts >= max_attempts {
            Ok(VerifyCustomerAuthTokenOutcome::AttemptsExhausted)
        } else {
            Ok(VerifyCustomerAuthTokenOutcome::InvalidOrExpired)
        }
    }

    pub(crate) async fn insert_oauth_state_impl(
        &self,
        tenant_id: Uuid,
        data: InsertCustomerOAuthStateData,
    ) -> Result<Uuid, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO customer_oauth_states (
                state_hash, tenant_id, provider, pkce_verifier_encrypted, nonce, redirect_uri, expires_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id",
        )
        .bind(&data.state_hash)
        .bind(tenant_id)
        .bind(data.provider.trim().to_ascii_lowercase())
        .bind(&data.pkce_verifier_encrypted)
        .bind(&data.nonce)
        .bind(&data.redirect_uri)
        .bind(data.expires_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to insert customer OAuth state: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit insert_oauth_state tx: {e}"))
        })?;
        Ok(id)
    }

    pub(crate) async fn consume_oauth_state_impl(
        &self,
        tenant_id: Uuid,
        provider: &str,
        state_hash: &str,
    ) -> Result<Option<ConsumedCustomerOAuthState>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query(
            "UPDATE customer_oauth_states
             SET consumed_at = NOW()
             WHERE state_hash = $1
               AND tenant_id = $2
               AND provider = $3
               AND consumed_at IS NULL
               AND expires_at > NOW()
             RETURNING id, tenant_id, provider, pkce_verifier_encrypted, nonce, redirect_uri",
        )
        .bind(state_hash)
        .bind(tenant_id)
        .bind(provider.trim().to_ascii_lowercase())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to consume customer OAuth state: {e}"))
        })?;

        tx.commit().await.map_err(|e| {
            AppError::DatabaseError(format!("Failed to commit consume_oauth_state tx: {e}"))
        })?;

        Ok(row.map(|r| ConsumedCustomerOAuthState {
            id: r.get("id"),
            tenant_id: r.get("tenant_id"),
            provider: r.get("provider"),
            pkce_verifier_encrypted: r.get("pkce_verifier_encrypted"),
            nonce: r.get("nonce"),
            redirect_uri: r.get("redirect_uri"),
        }))
    }
}
