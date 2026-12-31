use crate::domain::models::{PublicTenantBranding, Tenant, TenantSiteStatus};
use crate::domain::repositories::{TenantListFilter, TenantRepository};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

fn escape_like_pattern(input: &str) -> String {
    let mut escaped = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn push_tenant_filters(qb: &mut QueryBuilder<'_, Postgres>, filter: &TenantListFilter) {
    qb.push(" WHERE deleted_at IS NULL");
    if let Some(ref search) = filter.search {
        let pattern = format!("%{}%", escape_like_pattern(search));
        qb.push(" AND (name ILIKE ");
        qb.push_bind(pattern.clone());
        qb.push(" ESCAPE '\\' OR slug ILIKE ");
        qb.push_bind(pattern);
        qb.push(" ESCAPE '\\')");
    }
    if let Some(ref status) = filter.status {
        qb.push(" AND status = ");
        qb.push_bind(status.clone());
    }
    if let Some(created_after) = filter.created_after {
        qb.push(" AND created_at >= ");
        qb.push_bind(created_after);
    }
}

#[derive(Debug, FromRow)]
struct TenantRow {
    id: Uuid,
    slug: String,
    name: String,
    status: String,
    suspension_reasons: Vec<String>,
    config: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
struct TenantSiteStatusRow {
    status: String,
    suspension_reasons: Vec<String>,
}

#[derive(Debug, FromRow)]
struct PublicTenantBrandingRow {
    tenant_name: String,
    branding_config: serde_json::Value,
}

impl From<TenantRow> for Tenant {
    fn from(r: TenantRow) -> Self {
        Self {
            id: r.id,
            slug: r.slug,
            name: r.name,
            status: r.status,
            suspension_reasons: r.suspension_reasons,
            config: r.config,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

/// PostgreSQL implementation of `TenantRepository` (platform-level registry).
pub struct SqlxTenantRepository {
    pool: PgPool,
}

impl SqlxTenantRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl TenantRepository for SqlxTenantRepository {
    async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        let row = sqlx::query_as::<_, TenantRow>(
            r#"
            INSERT INTO tenants (id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at
            "#,
        )
        .bind(tenant.id)
        .bind(&tenant.slug)
        .bind(&tenant.name)
        .bind(&tenant.status)
        .bind(&tenant.suspension_reasons)
        .bind(&tenant.config)
        .bind(tenant.created_at)
        .bind(tenant.updated_at)
        .bind(tenant.deleted_at)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| {
            if let sqlx::Error::Database(ref db_err) = e {
                if db_err.code().as_deref() == Some("23505") {
                    return AppError::Conflict(format!(
                        "Tenant with slug '{}' already exists",
                        tenant.slug
                    ));
                }
            }
            AppError::DatabaseError(format!("Failed to insert tenant: {e}"))
        })?;

        Ok(row.into())
    }

    async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError> {
        let row = sqlx::query_as::<_, TenantRow>(
            r#"
            SELECT id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at
            FROM tenants
            WHERE id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find tenant by ID: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError> {
        let row = sqlx::query_as::<_, TenantRow>(
            r#"
            SELECT id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at
            FROM tenants
            WHERE slug = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(slug)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to find tenant by slug: {e}")))?;

        Ok(row.map(Into::into))
    }

    async fn list(&self, filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError> {
        let mut count_qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM tenants");
        push_tenant_filters(&mut count_qb, filter);
        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&self.pool)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count tenants: {e}")))?;

        let limit = i64::try_from(filter.limit).unwrap_or(20);
        let offset =
            i64::try_from(filter.page.saturating_sub(1).saturating_mul(filter.limit)).unwrap_or(0);

        let mut data_qb = QueryBuilder::<Postgres>::new(
            "SELECT id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at FROM tenants",
        );
        push_tenant_filters(&mut data_qb, filter);
        data_qb.push(" ORDER BY created_at DESC LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows: Vec<TenantRow> = data_qb
            .build_query_as()
            .fetch_all(&self.pool)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to list tenants: {e}")))?;

        Ok((
            rows.into_iter().map(Into::into).collect(),
            u64::try_from(total).unwrap_or(0),
        ))
    }

    async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        let row = sqlx::query_as::<_, TenantRow>(
            r#"
            UPDATE tenants
            SET slug = $1, name = $2, status = $3, suspension_reasons = $4, config = $5, updated_at = NOW()
            WHERE id = $6 AND deleted_at IS NULL
            RETURNING id, slug, name, status, suspension_reasons, config, created_at, updated_at, deleted_at
            "#,
        )
        .bind(&tenant.slug)
        .bind(&tenant.name)
        .bind(&tenant.status)
        .bind(&tenant.suspension_reasons)
        .bind(&tenant.config)
        .bind(tenant.id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            if let sqlx::Error::Database(ref db_err) = e {
                if db_err.code().as_deref() == Some("23505") {
                    return AppError::Conflict(format!(
                        "Tenant with slug '{}' already exists",
                        tenant.slug
                    ));
                }
            }
            AppError::DatabaseError(format!("Failed to update tenant: {e}"))
        })?
        .ok_or_else(|| AppError::NotFound(format!("Tenant '{}' not found", tenant.id)))?;

        Ok(row.into())
    }

    async fn soft_delete(&self, id: Uuid) -> Result<bool, AppError> {
        let result = sqlx::query(
            r#"
            UPDATE tenants
            SET status = 'SUSPENDED', deleted_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND deleted_at IS NULL
            "#,
        )
        .bind(id)
        .execute(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to soft-delete tenant: {e}")))?;

        Ok(result.rows_affected() > 0)
    }

    async fn resolve_status_by_api_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<TenantSiteStatus>, AppError> {
        let row = sqlx::query_as::<_, TenantSiteStatusRow>(
            r#"
            SELECT status, suspension_reasons
            FROM public.resolve_tenant_status_by_api_key($1)
            "#,
        )
        .bind(key_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to resolve tenant status by API key: {e}"))
        })?;

        Ok(row.map(|r| TenantSiteStatus::from_status_and_reasons(r.status, r.suspension_reasons)))
    }

    async fn find_public_branding_by_slug(
        &self,
        slug: &str,
    ) -> Result<Option<PublicTenantBranding>, AppError> {
        let row = sqlx::query_as::<_, PublicTenantBrandingRow>(
            r#"
            SELECT tenant_name, branding_config
            FROM public.get_public_tenant_branding_by_slug($1)
            "#,
        )
        .bind(slug)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to resolve public tenant branding: {e}"))
        })?;

        Ok(row.map(|r| PublicTenantBranding::from_raw(&r.tenant_name, &r.branding_config)))
    }
}
