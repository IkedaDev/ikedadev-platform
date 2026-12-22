use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

fn has_any(ctx: &TenantContext, scopes: &[&str]) -> bool {
    scopes.iter().any(|s| ctx.has_scope(s))
}

/// Checks if the caller can create, update, or delete offers (`offers:write` or admin).
#[must_use]
pub fn has_offers_write(ctx: &TenantContext) -> bool {
    has_any(ctx, &["platform:admin", "tenant:admin", "offers:write"])
}

/// Checks if the caller can redeem or reverse offer redemptions (`offers:redeem`, `offers:write`, or admin).
#[must_use]
pub fn has_offers_redeem(ctx: &TenantContext) -> bool {
    has_offers_write(ctx) || ctx.has_scope("offers:redeem")
}

/// Checks if the caller can read, search, evaluate, or list active offers (`offers:read`, `offers:redeem`, `offers:write`, or admin).
#[must_use]
pub fn has_offers_read(ctx: &TenantContext) -> bool {
    has_offers_redeem(ctx) || ctx.has_scope("offers:read")
}

/// Enforces `offers:write` (or `tenant:admin` / `platform:admin`).
pub fn require_offers_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_offers_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: offers:write".to_string(),
        ))
    }
}

/// Enforces `offers:redeem` (or `offers:write` / `tenant:admin` / `platform:admin`).
pub fn require_offers_redeem(ctx: &TenantContext) -> Result<(), AppError> {
    if has_offers_redeem(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: offers:redeem".to_string(),
        ))
    }
}

/// Enforces `offers:read` (or `offers:redeem` / `offers:write` / `tenant:admin` / `platform:admin`).
pub fn require_offers_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_offers_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: offers:read".to_string(),
        ))
    }
}
