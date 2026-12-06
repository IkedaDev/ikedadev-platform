use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

/// Checks if the caller is a tenant or platform administrator.
#[must_use]
pub fn is_tenant_or_platform_admin(ctx: &TenantContext) -> bool {
    ctx.has_scope("tenant:admin") || ctx.has_scope("platform:admin")
}

/// Checks if the caller can create, update, delete, test, or flush catalog Deploy Hooks.
/// Plain `catalog:write` / `staff` are intentionally NOT granted webhook write rights.
#[must_use]
pub fn has_catalog_webhooks_write(ctx: &TenantContext) -> bool {
    is_tenant_or_platform_admin(ctx) || ctx.has_scope("catalog:webhooks:write")
}

/// Checks if the caller can list catalog Deploy Hooks.
#[must_use]
pub fn has_catalog_webhooks_read(ctx: &TenantContext) -> bool {
    has_catalog_webhooks_write(ctx) || ctx.has_scope("catalog:webhooks:read")
}

/// Enforces `catalog:webhooks:read` (or `catalog:webhooks:write` / `tenant:admin` / `platform:admin`).
pub fn require_catalog_webhooks_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_catalog_webhooks_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'catalog:webhooks:read'".to_string(),
        ))
    }
}

/// Enforces `catalog:webhooks:write` (or `tenant:admin` / `platform:admin`).
pub fn require_catalog_webhooks_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_catalog_webhooks_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'catalog:webhooks:write' (tenant:admin or platform:admin required)"
                .to_string(),
        ))
    }
}
