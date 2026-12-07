use crate::domain::models::{EmailTemplate, NotificationScope};
use crate::domain::ports::EmailTemplateRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct TemplateRow {
    id: Uuid,
    tenant_id: Uuid,
    scope: String,
    key: String,
    name: String,
    subject: String,
    html_body: String,
    text_body: Option<String>,
    is_active: bool,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<TemplateRow> for EmailTemplate {
    type Error = AppError;

    fn try_from(row: TemplateRow) -> Result<Self, Self::Error> {
        let scope = NotificationScope::parse(&row.scope).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid template scope in DB: {}", row.scope))
        })?;
        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            scope,
            key: row.key,
            name: row.name,
            subject: row.subject,
            html_body: row.html_body,
            text_body: row.text_body,
            is_active: row.is_active,
            metadata: row.metadata,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub struct SqlxEmailTemplateRepository {
    pool: PgPool,
}

impl SqlxEmailTemplateRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl EmailTemplateRepository for SqlxEmailTemplateRepository {
    async fn list_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Vec<EmailTemplate>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, TemplateRow>(
            r#"
            SELECT id, tenant_id, scope, key, name, subject, html_body, text_body,
                   is_active, metadata, created_at, updated_at
            FROM email_templates
            WHERE tenant_id = $1 AND scope = $2 AND deleted_at IS NULL
            ORDER BY created_at DESC
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to list email templates: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailTemplate>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, TemplateRow>(
            r#"
            SELECT id, tenant_id, scope, key, name, subject, html_body, text_body,
                   is_active, metadata, created_at, updated_at
            FROM email_templates
            WHERE tenant_id = $1 AND scope = $2 AND id = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find email template: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        key: &str,
    ) -> Result<Option<EmailTemplate>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, TemplateRow>(
            r#"
            SELECT id, tenant_id, scope, key, name, subject, html_body, text_body,
                   is_active, metadata, created_at, updated_at
            FROM email_templates
            WHERE tenant_id = $1 AND scope = $2 AND key = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to find email template by key: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn create(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, template.tenant_id).await?;
        let row = sqlx::query_as::<_, TemplateRow>(
            r#"
            INSERT INTO email_templates (
                id, tenant_id, scope, key, name, subject, html_body, text_body,
                is_active, metadata, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            RETURNING id, tenant_id, scope, key, name, subject, html_body, text_body,
                      is_active, metadata, created_at, updated_at
            "#,
        )
        .bind(template.id)
        .bind(template.tenant_id)
        .bind(template.scope.as_str())
        .bind(&template.key)
        .bind(&template.name)
        .bind(&template.subject)
        .bind(&template.html_body)
        .bind(&template.text_body)
        .bind(template.is_active)
        .bind(&template.metadata)
        .bind(template.created_at)
        .bind(template.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            if let sqlx::Error::Database(db_err) = &e {
                if db_err.code().as_deref() == Some("23505") {
                    return AppError::Conflict(format!(
                        "Template key '{}' already exists",
                        template.key
                    ));
                }
            }
            AppError::DatabaseError(format!("Failed to create email template: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.try_into()
    }

    async fn update(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, template.tenant_id).await?;
        let row = sqlx::query_as::<_, TemplateRow>(
            r#"
            UPDATE email_templates
            SET name = $4,
                subject = $5,
                html_body = $6,
                text_body = $7,
                is_active = $8,
                metadata = $9,
                updated_at = $10
            WHERE tenant_id = $1 AND scope = $2 AND id = $3 AND deleted_at IS NULL
            RETURNING id, tenant_id, scope, key, name, subject, html_body, text_body,
                      is_active, metadata, created_at, updated_at
            "#,
        )
        .bind(template.tenant_id)
        .bind(template.scope.as_str())
        .bind(template.id)
        .bind(&template.name)
        .bind(&template.subject)
        .bind(&template.html_body)
        .bind(&template.text_body)
        .bind(template.is_active)
        .bind(&template.metadata)
        .bind(template.updated_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update email template: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        let Some(row) = row else {
            return Err(AppError::NotFound("Email template not found".to_string()));
        };
        row.try_into()
    }

    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<bool, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let res = sqlx::query(
            r#"
            UPDATE email_templates
            SET deleted_at = NOW(), updated_at = NOW()
            WHERE tenant_id = $1 AND scope = $2 AND id = $3 AND deleted_at IS NULL
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to delete email template: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        Ok(res.rows_affected() > 0)
    }
}
