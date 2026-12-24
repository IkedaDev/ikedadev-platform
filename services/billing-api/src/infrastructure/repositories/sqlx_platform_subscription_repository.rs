use crate::domain::models::{
    BillingInterval, GatewayProvider, PlatformBillingMode, PlatformSubscription,
    PlatformSubscriptionStatus,
};
use crate::domain::repositories::PlatformSubscriptionRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct PlatformSubRow {
    id: Uuid,
    tenant_id: Uuid,
    plan_code: String,
    plan_name: String,
    status: String,
    billing_interval: String,
    interval_count: i32,
    amount: i64,
    currency: String,
    minor_unit_decimals: i16,
    tax_rate_bps: i32,
    tax_included: bool,
    gateway_provider: String,
    billing_mode: String,
    external_subscription_id: Option<String>,
    external_subscription_status: Option<String>,
    current_period_start: DateTime<Utc>,
    current_period_end: DateTime<Utc>,
    grace_period_ends_at: Option<DateTime<Utc>>,
    entitlements_snapshot: serde_json::Value,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<PlatformSubRow> for PlatformSubscription {
    type Error = AppError;

    fn try_from(row: PlatformSubRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            plan_code: row.plan_code,
            plan_name: row.plan_name,
            status: PlatformSubscriptionStatus::from_str(&row.status)?,
            billing_interval: BillingInterval::from_str(&row.billing_interval)?,
            interval_count: row.interval_count,
            amount: row.amount,
            currency: row.currency,
            minor_unit_decimals: row.minor_unit_decimals,
            tax_rate_bps: row.tax_rate_bps,
            tax_included: row.tax_included,
            gateway_provider: GatewayProvider::from_str(&row.gateway_provider)?,
            billing_mode: PlatformBillingMode::from_str(&row.billing_mode)?,
            external_subscription_id: row.external_subscription_id,
            external_subscription_status: row.external_subscription_status,
            current_period_start: row.current_period_start,
            current_period_end: row.current_period_end,
            grace_period_ends_at: row.grace_period_ends_at,
            entitlements_snapshot: row.entitlements_snapshot,
            metadata: row.metadata,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub struct SqlxPlatformSubscriptionRepository {
    pool: PgPool,
}

impl SqlxPlatformSubscriptionRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const SELECT_COLS: &str = "id, tenant_id, plan_code, plan_name, status, billing_interval, interval_count, amount, currency, minor_unit_decimals, tax_rate_bps, tax_included, gateway_provider, billing_mode, external_subscription_id, external_subscription_status, current_period_start, current_period_end, grace_period_ends_at, entitlements_snapshot, metadata, created_at, updated_at";

#[async_trait]
impl PlatformSubscriptionRepository for SqlxPlatformSubscriptionRepository {
    async fn create(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "INSERT INTO platform_subscriptions (
                id, tenant_id, plan_code, plan_name, status, billing_interval, interval_count,
                amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                gateway_provider, billing_mode, external_subscription_id, external_subscription_status,
                current_period_start, current_period_end, grace_period_ends_at,
                entitlements_snapshot, metadata, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
            RETURNING {SELECT_COLS}"
        ))
        .bind(sub.id)
        .bind(tenant_id)
        .bind(&sub.plan_code)
        .bind(&sub.plan_name)
        .bind(sub.status.as_str())
        .bind(sub.billing_interval.as_str())
        .bind(sub.interval_count)
        .bind(sub.amount)
        .bind(&sub.currency)
        .bind(sub.minor_unit_decimals)
        .bind(sub.tax_rate_bps)
        .bind(sub.tax_included)
        .bind(sub.gateway_provider.as_str())
        .bind(sub.billing_mode.as_str())
        .bind(&sub.external_subscription_id)
        .bind(&sub.external_subscription_status)
        .bind(sub.current_period_start)
        .bind(sub.current_period_end)
        .bind(sub.grace_period_ends_at)
        .bind(&sub.entitlements_snapshot)
        .bind(&sub.metadata)
        .bind(sub.created_at)
        .bind(sub.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to create platform subscription: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn find_current(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "SELECT {SELECT_COLS} FROM platform_subscriptions ORDER BY created_at DESC LIMIT 1"
        ))
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch platform subscription: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "SELECT {SELECT_COLS} FROM platform_subscriptions WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch platform subscription: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "UPDATE platform_subscriptions
             SET plan_code = $2,
                 plan_name = $3,
                 status = $4,
                 amount = $5,
                 currency = $6,
                 minor_unit_decimals = $7,
                 tax_rate_bps = $8,
                 tax_included = $9,
                 external_subscription_id = $10,
                 current_period_start = $11,
                 current_period_end = $12,
                 grace_period_ends_at = $13,
                 entitlements_snapshot = $14,
                 metadata = $15,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {SELECT_COLS}"
        ))
        .bind(sub.id)
        .bind(&sub.plan_code)
        .bind(&sub.plan_name)
        .bind(sub.status.as_str())
        .bind(sub.amount)
        .bind(&sub.currency)
        .bind(sub.minor_unit_decimals)
        .bind(sub.tax_rate_bps)
        .bind(sub.tax_included)
        .bind(&sub.external_subscription_id)
        .bind(sub.current_period_start)
        .bind(sub.current_period_end)
        .bind(sub.grace_period_ends_at)
        .bind(&sub.entitlements_snapshot)
        .bind(&sub.metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to update platform subscription: {e}"))
        })?
        .ok_or_else(|| AppError::NotFound("Platform subscription not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: PlatformSubscriptionStatus,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "UPDATE platform_subscriptions
             SET status = $2, updated_at = NOW()
             WHERE id = $1
             RETURNING {SELECT_COLS}"
        ))
        .bind(id)
        .bind(status.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to update platform subscription status: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn activate_and_extend_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        new_period_end: DateTime<Utc>,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "UPDATE platform_subscriptions
             SET status = 'ACTIVE',
                 current_period_end = $2,
                 grace_period_ends_at = NULL,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {SELECT_COLS}"
        ))
        .bind(id)
        .bind(new_period_end)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to activate and extend platform subscription from payment: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn update_recurring_state(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        gateway_provider: GatewayProvider,
        billing_mode: PlatformBillingMode,
        external_subscription_id: Option<&str>,
        external_subscription_status: Option<&str>,
        next_status: Option<PlatformSubscriptionStatus>,
        clear_grace_period: bool,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "UPDATE platform_subscriptions
             SET gateway_provider = $2,
                 billing_mode = $3,
                 external_subscription_id = COALESCE($4, external_subscription_id),
                 external_subscription_status = $5,
                 status = COALESCE($6, status),
                 grace_period_ends_at = CASE WHEN $7 THEN NULL ELSE grace_period_ends_at END,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {SELECT_COLS}"
        ))
        .bind(id)
        .bind(gateway_provider.as_str())
        .bind(billing_mode.as_str())
        .bind(external_subscription_id)
        .bind(external_subscription_status)
        .bind(next_status.map(|s| s.as_str()))
        .bind(clear_grace_period)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to update platform subscription recurring state: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn mark_past_due_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        grace_period_ends_at: DateTime<Utc>,
        external_subscription_status: Option<&str>,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "UPDATE platform_subscriptions
             SET status = 'PAST_DUE',
                 grace_period_ends_at = COALESCE(grace_period_ends_at, $2),
                 external_subscription_status = COALESCE($3, external_subscription_status),
                 updated_at = NOW()
             WHERE id = $1 AND tenant_id = $4
             RETURNING {SELECT_COLS}"
        ))
        .bind(id)
        .bind(grace_period_ends_at)
        .bind(external_subscription_status)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to mark platform subscription past_due: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn list_all(&self) -> Result<Vec<PlatformSubscription>, AppError> {
        let rows = sqlx::query_as::<_, PlatformSubRow>(&format!(
            "SELECT {SELECT_COLS} FROM list_all_platform_subscriptions()"
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to list all platform subscriptions: {e}"))
        })?;

        rows.into_iter().map(TryInto::try_into).collect()
    }
}
