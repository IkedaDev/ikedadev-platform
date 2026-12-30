use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

fn has_any(ctx: &TenantContext, scopes: &[&str]) -> bool {
    scopes.iter().any(|s| ctx.has_scope(s))
}

/// Checks if the caller can execute administrative inventory operations:
/// manual adjustments (`ADJUSTMENT`), warehouse transfers (`TRANSFER`),
/// threshold/backorder settings, and warehouse CRUD.
///
/// Restricted to `platform:admin`, `tenant:admin`, or M2M keys carrying `inventory:manage`.
#[must_use]
pub fn has_inventory_manage(ctx: &TenantContext) -> bool {
    has_any(ctx, &["platform:admin", "tenant:admin", "inventory:manage"])
}

/// Checks if the caller can register operational movements (`IN`, `OUT`) and manage reservations.
#[must_use]
pub fn has_inventory_write(ctx: &TenantContext) -> bool {
    has_inventory_manage(ctx) || ctx.has_scope("inventory:write")
}

/// Checks if the caller can read stock levels, batch availability, summary KPIs, warehouses,
/// reservations, and Kardex movements.
#[must_use]
pub fn has_inventory_read(ctx: &TenantContext) -> bool {
    has_inventory_write(ctx) || ctx.has_scope("inventory:read")
}

/// Enforces `inventory:read` (or higher).
pub fn require_inventory_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_inventory_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'inventory:read'".to_string(),
        ))
    }
}

/// Enforces `inventory:write` (or higher).
pub fn require_inventory_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_inventory_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'inventory:write'".to_string(),
        ))
    }
}

/// Enforces `inventory:manage` (or `tenant:admin` / `platform:admin`).
pub fn require_inventory_manage(ctx: &TenantContext) -> Result<(), AppError> {
    if has_inventory_manage(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'inventory:manage' (tenant:admin or platform:admin required)"
                .to_string(),
        ))
    }
}
