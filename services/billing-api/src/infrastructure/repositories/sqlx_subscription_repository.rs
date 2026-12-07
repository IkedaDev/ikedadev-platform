use crate::domain::models::{GatewayProvider, Subscription, SubscriptionStatus};
use crate::domain::repositories::SubscriptionRepository;
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql::{
    append_subscription_filter, append_subscription_order_by,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct SubscriptionRow {
    id: Uuid,
    tenant_id: Uuid,
    subscription_code: String,
    plan_id: Uuid,
    client_id: Uuid,
    gateway_provider: String,
    external_subscription_id: Option<String>,
    status: String,
    amount_snapshot: i64,
    discount_amount_snapshot: i64,
    currency: String,
    minor_unit_decimals: i16,
    tax_rate_bps: i32,
    tax_included: bool,
    applied_offer_id: Option<Uuid>,
    current_period_start: DateTime<Utc>,
    current_period_end: DateTime<Utc>,
    grace_period_ends_at: Option<DateTime<Utc>>,
    cancel_at_period_end: bool,
    canceled_at: Option<DateTime<Utc>>,
    paused_at: Option<DateTime<Utc>>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<SubscriptionRow> for Subscription {
    type Error = AppError;

    fn try_from(row: SubscriptionRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            subscription_code: row.subscription_code,
            plan_id: row.plan_id,
            client_id: row.client_id,
            gateway_provider: GatewayProvider::from_str(&row.gateway_provider)?,
            external_subscription_id: row.external_subscription_id,
            status: SubscriptionStatus::from_str(&row.status)?,
            amount_snapshot: row.amount_snapshot,
            discount_amount_snapshot: row.discount_amount_snapshot,
            currency: row.currency,
            minor_unit_decimals: row.minor_unit_decimals,
            tax_rate_bps: row.tax_rate_bps,
            tax_included: row.tax_included,
            applied_offer_id: row.applied_offer_id,
            current_period_start: row.current_period_start,
            current_period_end: row.current_period_end,
            grace_period_ends_at: row.grace_period_ends_at,
            cancel_at_period_end: row.cancel_at_period_end,
            canceled_at: row.canceled_at,
            paused_at: row.paused_at,
            metadata: row.metadata,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        })
    }
}

pub struct SqlxSubscriptionRepository {
    pool: PgPool,
}

impl SqlxSubscriptionRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const SELECT_COLS: &str = "id, tenant_id, subscription_code, plan_id, client_id, gateway_provider, external_subscription_id, status, amount_snapshot, discount_amount_snapshot, currency, minor_unit_decimals, tax_rate_bps, tax_included, applied_offer_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, canceled_at, paused_at, metadata, created_at, updated_at, deleted_at";

#[async_trait]
impl SubscriptionRepository for SqlxSubscriptionRepository {
    async fn create(&self, tenant_id: Uuid, sub: &Subscription) -> Result<Subscription, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "INSERT INTO subscriptions (
                id, tenant_id, subscription_code, plan_id, client_id, gateway_provider,
                external_subscription_id, status, amount_snapshot, discount_amount_snapshot,
                currency, minor_unit_decimals, tax_rate_bps, tax_included, applied_offer_id,
                current_period_start, current_period_end, grace_period_ends_at,
                cancel_at_period_end, canceled_at, paused_at, metadata, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
            RETURNING {SELECT_COLS}"
        ))
        .bind(sub.id)
        .bind(tenant_id)
        .bind(&sub.subscription_code)
        .bind(sub.plan_id)
        .bind(sub.client_id)
        .bind(sub.gateway_provider.as_str())
        .bind(&sub.external_subscription_id)
        .bind(sub.status.as_str())
        .bind(sub.amount_snapshot)
        .bind(sub.discount_amount_snapshot)
        .bind(&sub.currency)
        .bind(sub.minor_unit_decimals)
        .bind(sub.tax_rate_bps)
        .bind(sub.tax_included)
        .bind(sub.applied_offer_id)
        .bind(sub.current_period_start)
        .bind(sub.current_period_end)
        .bind(sub.grace_period_ends_at)
        .bind(sub.cancel_at_period_end)
        .bind(sub.canceled_at)
        .bind(sub.paused_at)
        .bind(&sub.metadata)
        .bind(sub.created_at)
        .bind(sub.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to create subscription: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<Subscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "SELECT {SELECT_COLS} FROM subscriptions WHERE id = $1 AND deleted_at IS NULL"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch subscription: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Subscription>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM subscriptions WHERE deleted_at IS NULL");
        if let Some(ref filters) = criteria.filter {
            count_qb.push(" AND ");
            append_subscription_filter(&mut count_qb, filters)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count subscriptions: {e}")))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(format!(
            "SELECT {SELECT_COLS} FROM subscriptions WHERE deleted_at IS NULL"
        ));
        if let Some(ref filters) = criteria.filter {
            data_qb.push(" AND ");
            append_subscription_filter(&mut data_qb, filters)?;
        }
        append_subscription_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;
        let pagination = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pagination.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pagination.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows = data_qb
            .build_query_as::<SubscriptionRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to search subscriptions: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        let subs = rows
            .into_iter()
            .map(TryInto::try_into)
            .collect::<Result<Vec<_>, _>>()?;
        Ok((subs, u64::try_from(total.max(0)).unwrap_or(0)))
    }

    async fn update(&self, tenant_id: Uuid, sub: &Subscription) -> Result<Subscription, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "UPDATE subscriptions
             SET status = $2,
                 external_subscription_id = $3,
                 current_period_start = $4,
                 current_period_end = $5,
                 grace_period_ends_at = $6,
                 cancel_at_period_end = $7,
                 canceled_at = $8,
                 paused_at = $9,
                 metadata = $10,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {SELECT_COLS}"
        ))
        .bind(sub.id)
        .bind(sub.status.as_str())
        .bind(&sub.external_subscription_id)
        .bind(sub.current_period_start)
        .bind(sub.current_period_end)
        .bind(sub.grace_period_ends_at)
        .bind(sub.cancel_at_period_end)
        .bind(sub.canceled_at)
        .bind(sub.paused_at)
        .bind(&sub.metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update subscription: {e}")))?
        .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn find_due_for_processing(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "SELECT {SELECT_COLS}
             FROM subscriptions
             WHERE deleted_at IS NULL
               AND (
                   (status IN ('TRIALING', 'ACTIVE') AND current_period_end <= $1)
                   OR (status = 'PAST_DUE' AND grace_period_ends_at IS NOT NULL AND grace_period_ends_at <= $1)
               )
             ORDER BY current_period_end ASC"
        ))
        .bind(now)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find due subscriptions: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn find_expiring_soon(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
        cutoff: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "SELECT {SELECT_COLS}
             FROM subscriptions
             WHERE deleted_at IS NULL
               AND status IN ('TRIALING', 'ACTIVE')
               AND cancel_at_period_end = false
               AND current_period_end > $1
               AND current_period_end <= $2
             ORDER BY current_period_end ASC"
        ))
        .bind(now)
        .bind(cutoff)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to find expiring subscriptions: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn update_status_from_payment(
        &self,
        tenant_id: Uuid,
        subscription_id: Uuid,
        new_status: SubscriptionStatus,
        period_start: Option<DateTime<Utc>>,
        period_end: Option<DateTime<Utc>>,
    ) -> Result<Option<Subscription>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, SubscriptionRow>(&format!(
            "UPDATE subscriptions
             SET status = $2,
                 current_period_start = COALESCE($3, current_period_start),
                 current_period_end = COALESCE($4, current_period_end),
                 grace_period_ends_at = CASE WHEN $2 = 'ACTIVE' THEN NULL ELSE grace_period_ends_at END,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {SELECT_COLS}"
        ))
        .bind(subscription_id)
        .bind(new_status.as_str())
        .bind(period_start)
        .bind(period_end)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to update subscription from payment: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }
}
