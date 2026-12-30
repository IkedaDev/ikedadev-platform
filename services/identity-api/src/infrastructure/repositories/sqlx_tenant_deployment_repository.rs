use crate::domain::models::{
    CustomDomainStatus, DeploymentMode, ProvisioningStatus, RuntimeMode, SiteTier, TenantDeployment,
};
use crate::domain::repositories::{
    PatchTenantDeploymentData, TenantDeploymentRepository, UpsertTenantDeploymentData,
};
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct TenantDeploymentRow {
    id: Uuid,
    tenant_id: Uuid,
    deployment_mode: String,
    template_id: String,
    site_tier: String,
    runtime_mode: String,
    worker_name: String,
    site_theme: String,
    default_domain: String,
    custom_domain: Option<String>,
    custom_domain_status: String,
    custom_hostname_id: Option<String>,
    custom_domain_verification: Option<serde_json::Value>,
    cloudflare_trigger_uuid: Option<String>,
    provisioned_api_key_id: Option<Uuid>,
    provisioning_status: String,
    last_provisioned_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

impl TryFrom<TenantDeploymentRow> for TenantDeployment {
    type Error = AppError;

    fn try_from(r: TenantDeploymentRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            deployment_mode: DeploymentMode::try_from(r.deployment_mode.as_str())?,
            template_id: r.template_id,
            site_tier: SiteTier::try_from(r.site_tier.as_str())?,
            runtime_mode: RuntimeMode::try_from(r.runtime_mode.as_str())?,
            worker_name: r.worker_name,
            site_theme: r.site_theme,
            default_domain: r.default_domain,
            custom_domain: r.custom_domain,
            custom_domain_status: CustomDomainStatus::try_from(r.custom_domain_status.as_str())?,
            custom_hostname_id: r.custom_hostname_id,
            custom_domain_verification: r.custom_domain_verification,
            cloudflare_trigger_uuid: r.cloudflare_trigger_uuid,
            provisioned_api_key_id: r.provisioned_api_key_id,
            provisioning_status: ProvisioningStatus::try_from(r.provisioning_status.as_str())?,
            last_provisioned_at: r.last_provisioned_at,
            last_error: r.last_error,
            metadata: r.metadata,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        })
    }
}

/// Maps PostgreSQL `23505` unique-constraint violations on `tenant_deployments`
/// into actionable `409 Conflict` domain errors (anti-hijack protection).
pub(crate) fn map_unique_violation_constraint(constraint: Option<&str>) -> AppError {
    match constraint {
        Some("uq_tenant_deployments_worker_name_active") => AppError::Conflict(
            "worker_name is already assigned to another active tenant deployment".to_string(),
        ),
        Some("uq_tenant_deployments_default_domain_active") => AppError::Conflict(
            "default_domain is already assigned to another active tenant deployment".to_string(),
        ),
        Some("uq_tenant_deployments_custom_domain_active") => AppError::Conflict(
            "custom_domain is already assigned to another active tenant deployment".to_string(),
        ),
        Some("uq_tenant_deployments_tenant_active") => AppError::Conflict(
            "An active deployment record already exists for this tenant".to_string(),
        ),
        _ => AppError::Conflict(
            "Deployment conflicts with an existing worker_name or domain".to_string(),
        ),
    }
}

fn map_sqlx_deployment_error(err: sqlx::Error, operation: &str) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return map_unique_violation_constraint(db_err.constraint());
        }
    }
    AppError::DatabaseError(format!("Failed to {operation} tenant deployment: {err}"))
}

/// PostgreSQL + RLS implementation of [`TenantDeploymentRepository`].
pub struct SqlxTenantDeploymentRepository {
    pool: PgPool,
}

impl SqlxTenantDeploymentRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl TenantDeploymentRepository for SqlxTenantDeploymentRepository {
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Option<TenantDeployment>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, TenantDeploymentRow>(
            r#"
            SELECT
                id, tenant_id, deployment_mode, template_id, site_tier, runtime_mode,
                worker_name, site_theme, default_domain, custom_domain, custom_domain_status,
                custom_hostname_id, custom_domain_verification, cloudflare_trigger_uuid,
                provisioned_api_key_id, provisioning_status, last_provisioned_at,
                last_error, metadata, created_at, updated_at, deleted_at
            FROM tenant_deployments
            WHERE tenant_id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_deployment_error(e, "fetch"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TenantDeployment::try_from).transpose()
    }

    async fn upsert(&self, data: UpsertTenantDeploymentData) -> Result<TenantDeployment, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;

        let row = sqlx::query_as::<_, TenantDeploymentRow>(
            r#"
            INSERT INTO tenant_deployments (
                tenant_id,
                deployment_mode,
                template_id,
                site_tier,
                runtime_mode,
                worker_name,
                site_theme,
                default_domain,
                custom_domain,
                custom_domain_status,
                custom_hostname_id,
                custom_domain_verification,
                cloudflare_trigger_uuid,
                provisioned_api_key_id,
                provisioning_status,
                last_provisioned_at,
                last_error,
                metadata
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                $11, $12, $13, $14, $15, $16, $17, $18
            )
            ON CONFLICT (tenant_id) WHERE deleted_at IS NULL
            DO UPDATE SET
                deployment_mode = EXCLUDED.deployment_mode,
                template_id = EXCLUDED.template_id,
                site_tier = EXCLUDED.site_tier,
                runtime_mode = EXCLUDED.runtime_mode,
                worker_name = EXCLUDED.worker_name,
                site_theme = EXCLUDED.site_theme,
                default_domain = EXCLUDED.default_domain,
                custom_domain = EXCLUDED.custom_domain,
                custom_domain_status = EXCLUDED.custom_domain_status,
                custom_hostname_id = EXCLUDED.custom_hostname_id,
                custom_domain_verification = EXCLUDED.custom_domain_verification,
                cloudflare_trigger_uuid = EXCLUDED.cloudflare_trigger_uuid,
                provisioned_api_key_id = EXCLUDED.provisioned_api_key_id,
                provisioning_status = EXCLUDED.provisioning_status,
                last_provisioned_at = EXCLUDED.last_provisioned_at,
                last_error = EXCLUDED.last_error,
                metadata = EXCLUDED.metadata,
                updated_at = NOW()
            RETURNING
                id, tenant_id, deployment_mode, template_id, site_tier, runtime_mode,
                worker_name, site_theme, default_domain, custom_domain, custom_domain_status,
                custom_hostname_id, custom_domain_verification, cloudflare_trigger_uuid,
                provisioned_api_key_id, provisioning_status, last_provisioned_at,
                last_error, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(data.tenant_id)
        .bind(data.deployment_mode.as_str())
        .bind(&data.template_id)
        .bind(data.site_tier.as_str())
        .bind(data.runtime_mode.as_str())
        .bind(&data.worker_name)
        .bind(&data.site_theme)
        .bind(&data.default_domain)
        .bind(&data.custom_domain)
        .bind(data.custom_domain_status.as_str())
        .bind(&data.custom_hostname_id)
        .bind(&data.custom_domain_verification)
        .bind(&data.cloudflare_trigger_uuid)
        .bind(data.provisioned_api_key_id)
        .bind(data.provisioning_status.as_str())
        .bind(data.last_provisioned_at)
        .bind(&data.last_error)
        .bind(&data.metadata)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_deployment_error(e, "upsert"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        TenantDeployment::try_from(row)
    }

    async fn patch(
        &self,
        tenant_id: Uuid,
        data: PatchTenantDeploymentData,
    ) -> Result<Option<TenantDeployment>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let existing = sqlx::query_as::<_, TenantDeploymentRow>(
            r#"
            SELECT
                id, tenant_id, deployment_mode, template_id, site_tier, runtime_mode,
                worker_name, site_theme, default_domain, custom_domain, custom_domain_status,
                custom_hostname_id, custom_domain_verification, cloudflare_trigger_uuid,
                provisioned_api_key_id, provisioning_status, last_provisioned_at,
                last_error, metadata, created_at, updated_at, deleted_at
            FROM tenant_deployments
            WHERE tenant_id = $1 AND deleted_at IS NULL
            FOR UPDATE
            "#,
        )
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_deployment_error(e, "lock"))?;

        let Some(current) = existing else {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;
            return Ok(None);
        };

        let deployment_mode = data
            .deployment_mode
            .map(|v| v.as_str().to_string())
            .unwrap_or(current.deployment_mode);
        let template_id = data.template_id.unwrap_or(current.template_id);
        let site_tier = data
            .site_tier
            .map(|v| v.as_str().to_string())
            .unwrap_or(current.site_tier);
        let runtime_mode = data
            .runtime_mode
            .map(|v| v.as_str().to_string())
            .unwrap_or(current.runtime_mode);
        let worker_name = data.worker_name.unwrap_or(current.worker_name);
        let site_theme = data.site_theme.unwrap_or(current.site_theme);
        let default_domain = data.default_domain.unwrap_or(current.default_domain);
        let custom_domain = data.custom_domain.unwrap_or(current.custom_domain);
        let custom_domain_status = data
            .custom_domain_status
            .map(|v| v.as_str().to_string())
            .unwrap_or(current.custom_domain_status);
        let custom_hostname_id = data
            .custom_hostname_id
            .unwrap_or(current.custom_hostname_id);
        let custom_domain_verification = data
            .custom_domain_verification
            .unwrap_or(current.custom_domain_verification);
        let cloudflare_trigger_uuid = data
            .cloudflare_trigger_uuid
            .unwrap_or(current.cloudflare_trigger_uuid);
        let provisioned_api_key_id = data
            .provisioned_api_key_id
            .unwrap_or(current.provisioned_api_key_id);
        let provisioning_status = data
            .provisioning_status
            .map(|v| v.as_str().to_string())
            .unwrap_or(current.provisioning_status);
        let last_provisioned_at = data
            .last_provisioned_at
            .unwrap_or(current.last_provisioned_at);
        let last_error = data.last_error.unwrap_or(current.last_error);
        let metadata = data.metadata.unwrap_or(current.metadata);

        let updated = sqlx::query_as::<_, TenantDeploymentRow>(
            r#"
            UPDATE tenant_deployments
            SET
                deployment_mode = $2,
                template_id = $3,
                site_tier = $4,
                runtime_mode = $5,
                worker_name = $6,
                site_theme = $7,
                default_domain = $8,
                custom_domain = $9,
                custom_domain_status = $10,
                custom_hostname_id = $11,
                custom_domain_verification = $12,
                cloudflare_trigger_uuid = $13,
                provisioned_api_key_id = $14,
                provisioning_status = $15,
                last_provisioned_at = $16,
                last_error = $17,
                metadata = $18,
                updated_at = NOW()
            WHERE id = $1 AND tenant_id = $19 AND deleted_at IS NULL
            RETURNING
                id, tenant_id, deployment_mode, template_id, site_tier, runtime_mode,
                worker_name, site_theme, default_domain, custom_domain, custom_domain_status,
                custom_hostname_id, custom_domain_verification, cloudflare_trigger_uuid,
                provisioned_api_key_id, provisioning_status, last_provisioned_at,
                last_error, metadata, created_at, updated_at, deleted_at
            "#,
        )
        .bind(current.id)
        .bind(&deployment_mode)
        .bind(&template_id)
        .bind(&site_tier)
        .bind(&runtime_mode)
        .bind(&worker_name)
        .bind(&site_theme)
        .bind(&default_domain)
        .bind(&custom_domain)
        .bind(&custom_domain_status)
        .bind(&custom_hostname_id)
        .bind(&custom_domain_verification)
        .bind(&cloudflare_trigger_uuid)
        .bind(provisioned_api_key_id)
        .bind(&provisioning_status)
        .bind(last_provisioned_at)
        .bind(&last_error)
        .bind(&metadata)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_deployment_error(e, "update"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        updated.map(TenantDeployment::try_from).transpose()
    }

    async fn soft_delete(&self, tenant_id: Uuid) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let result = sqlx::query(
            r#"
            UPDATE tenant_deployments
            SET deleted_at = NOW(), updated_at = NOW(), provisioning_status = 'DEPROVISIONED'
            WHERE tenant_id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_sqlx_deployment_error(e, "soft-delete"))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(result.rows_affected() > 0)
    }
}
