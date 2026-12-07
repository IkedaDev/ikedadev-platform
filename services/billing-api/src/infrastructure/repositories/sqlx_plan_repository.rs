use crate::domain::models::{BillingInterval, SubscriptionPlan};
use crate::domain::repositories::PlanRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct PlanRow {
    id: Uuid,
    tenant_id: Uuid,
    catalog_item_id: Option<Uuid>,
    code: String,
    name: String,
    description: Option<String>,
    billing_interval: String,
    interval_count: i32,
    trial_days: i32,
    grace_period_days: i32,
    amount: i64,
    currency: String,
    minor_unit_decimals: i16,
    tax_rate_bps: i32,
    tax_included: bool,
    is_active: bool,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<PlanRow> for SubscriptionPlan {
    type Error = AppError;

    fn try_from(row: PlanRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            catalog_item_id: row.catalog_item_id,
            code: row.code,
            name: row.name,
            description: row.description,
            billing_interval: BillingInterval::from_str(&row.billing_interval)?,
            interval_count: row.interval_count,
            trial_days: row.trial_days,
            grace_period_days: row.grace_period_days,
            amount: row.amount,
            currency: row.currency,
            minor_unit_decimals: row.minor_unit_decimals,
            tax_rate_bps: row.tax_rate_bps,
            tax_included: row.tax_included,
            is_active: row.is_active,
            metadata: row.metadata,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        })
    }
}

pub struct SqlxPlanRepository {
    pool: PgPool,
}

impl SqlxPlanRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

fn map_db_err(err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "A subscription plan with that code already exists".to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("Plan repository error: {err}"))
}

#[async_trait]
impl PlanRepository for SqlxPlanRepository {
    async fn create(
        &self,
        tenant_id: Uuid,
        plan: &SubscriptionPlan,
    ) -> Result<SubscriptionPlan, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlanRow>(
            r#"
            INSERT INTO subscription_plans (
                id, tenant_id, catalog_item_id, code, name, description,
                billing_interval, interval_count, trial_days, grace_period_days,
                amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                is_active, metadata, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
            RETURNING id, tenant_id, catalog_item_id, code, name, description,
                      billing_interval, interval_count, trial_days, grace_period_days,
                      amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                      is_active, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(plan.id)
        .bind(tenant_id)
        .bind(plan.catalog_item_id)
        .bind(&plan.code)
        .bind(&plan.name)
        .bind(&plan.description)
        .bind(plan.billing_interval.as_str())
        .bind(plan.interval_count)
        .bind(plan.trial_days)
        .bind(plan.grace_period_days)
        .bind(plan.amount)
        .bind(&plan.currency)
        .bind(plan.minor_unit_decimals)
        .bind(plan.tax_rate_bps)
        .bind(plan.tax_included)
        .bind(plan.is_active)
        .bind(&plan.metadata)
        .bind(plan.created_at)
        .bind(plan.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<SubscriptionPlan>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, PlanRow>(
            r#"
            SELECT id, tenant_id, catalog_item_id, code, name, description,
                   billing_interval, interval_count, trial_days, grace_period_days,
                   amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                   is_active, metadata, created_at, updated_at, deleted_at
            FROM subscription_plans
            WHERE deleted_at IS NULL
            ORDER BY created_at DESC
            "#,
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<SubscriptionPlan>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlanRow>(
            r#"
            SELECT id, tenant_id, catalog_item_id, code, name, description,
                   billing_interval, interval_count, trial_days, grace_period_days,
                   amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                   is_active, metadata, created_at, updated_at, deleted_at
            FROM subscription_plans
            WHERE id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        plan: &SubscriptionPlan,
    ) -> Result<SubscriptionPlan, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PlanRow>(
            r#"
            UPDATE subscription_plans
            SET name = $2,
                description = $3,
                trial_days = $4,
                grace_period_days = $5,
                amount = $6,
                currency = $7,
                minor_unit_decimals = $8,
                tax_rate_bps = $9,
                tax_included = $10,
                is_active = $11,
                metadata = $12,
                updated_at = NOW()
            WHERE id = $1 AND deleted_at IS NULL
            RETURNING id, tenant_id, catalog_item_id, code, name, description,
                      billing_interval, interval_count, trial_days, grace_period_days,
                      amount, currency, minor_unit_decimals, tax_rate_bps, tax_included,
                      is_active, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(plan.id)
        .bind(&plan.name)
        .bind(&plan.description)
        .bind(plan.trial_days)
        .bind(plan.grace_period_days)
        .bind(plan.amount)
        .bind(&plan.currency)
        .bind(plan.minor_unit_decimals)
        .bind(plan.tax_rate_bps)
        .bind(plan.tax_included)
        .bind(plan.is_active)
        .bind(&plan.metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_db_err)?
        .ok_or_else(|| AppError::NotFound("Subscription plan not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            "UPDATE subscription_plans SET deleted_at = NOW(), is_active = false, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(map_db_err)?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
