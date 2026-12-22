use crate::domain::models::{SiteSettingFieldDefinition, SiteSettings};
use crate::domain::ports::{SiteSettingsRepository, UpsertSiteSettingsData};
use crate::infrastructure::database::{begin_tenant_tx, map_sqlx_error};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct SiteSettingsRow {
    tenant_id: Uuid,
    template_id: String,
    schema_version: i32,
    settings_schema: serde_json::Value,
    values: serde_json::Value,
    updated_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<SiteSettingsRow> for SiteSettings {
    type Error = AppError;

    fn try_from(r: SiteSettingsRow) -> Result<Self, Self::Error> {
        let settings_schema: Vec<SiteSettingFieldDefinition> =
            serde_json::from_value(r.settings_schema).map_err(|e| {
                AppError::InternalServerError(format!(
                    "Failed to deserialize site_settings.settings_schema: {e}"
                ))
            })?;

        Ok(Self {
            tenant_id: r.tenant_id,
            template_id: Some(r.template_id),
            schema_version: r.schema_version,
            settings_schema,
            values: r.values,
            updated_by: r.updated_by,
            created_at: Some(r.created_at),
            updated_at: Some(r.updated_at),
        })
    }
}

pub struct SqlxSiteSettingsRepository {
    pool: PgPool,
}

impl SqlxSiteSettingsRepository {
    #[must_use]
    pub const fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl SiteSettingsRepository for SqlxSiteSettingsRepository {
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Option<SiteSettings>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, SiteSettingsRow>(
            r#"
            SELECT tenant_id, template_id, schema_version, settings_schema, "values",
                   updated_by, created_at, updated_at
            FROM site_settings
            WHERE tenant_id = $1
            "#,
        )
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "find_site_settings"))?;

        tx.commit()
            .await
            .map_err(|e| map_sqlx_error(e, "commit_find_site_settings"))?;
        row.map(SiteSettings::try_from).transpose()
    }

    async fn upsert(&self, data: UpsertSiteSettingsData) -> Result<SiteSettings, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, data.tenant_id).await?;

        let schema_json = serde_json::to_value(&data.settings_schema).map_err(|e| {
            AppError::InternalServerError(format!(
                "Failed to serialize site_settings.settings_schema: {e}"
            ))
        })?;

        let row = sqlx::query_as::<_, SiteSettingsRow>(
            r#"
            INSERT INTO site_settings (
                tenant_id, template_id, schema_version, settings_schema, "values", updated_by
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (tenant_id) DO UPDATE SET
                template_id = EXCLUDED.template_id,
                schema_version = EXCLUDED.schema_version,
                settings_schema = EXCLUDED.settings_schema,
                "values" = EXCLUDED."values",
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
            WHERE site_settings.tenant_id = $1
            RETURNING tenant_id, template_id, schema_version, settings_schema, "values",
                      updated_by, created_at, updated_at
            "#,
        )
        .bind(data.tenant_id)
        .bind(&data.template_id)
        .bind(data.schema_version)
        .bind(&schema_json)
        .bind(&data.values)
        .bind(data.updated_by)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "upsert_site_settings"))?;

        tx.commit()
            .await
            .map_err(|e| map_sqlx_error(e, "commit_upsert_site_settings"))?;
        SiteSettings::try_from(row)
    }

    async fn update_values(
        &self,
        tenant_id: Uuid,
        values: serde_json::Value,
        updated_by: Option<Uuid>,
    ) -> Result<SiteSettings, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let row = sqlx::query_as::<_, SiteSettingsRow>(
            r#"
            UPDATE site_settings
            SET "values" = $2,
                updated_by = $3,
                updated_at = NOW()
            WHERE tenant_id = $1
            RETURNING tenant_id, template_id, schema_version, settings_schema, "values",
                      updated_by, created_at, updated_at
            "#,
        )
        .bind(tenant_id)
        .bind(&values)
        .bind(updated_by)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| map_sqlx_error(e, "update_site_settings_values"))?
        .ok_or_else(|| AppError::UnprocessableEntity {
            message: "No site_settings schema is configured for this tenant".to_string(),
            errors: Vec::new(),
        })?;

        tx.commit()
            .await
            .map_err(|e| map_sqlx_error(e, "commit_update_site_settings_values"))?;
        SiteSettings::try_from(row)
    }
}
