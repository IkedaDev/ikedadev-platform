use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

fn has_any(ctx: &TenantContext, scopes: &[&str]) -> bool {
    scopes.iter().any(|s| ctx.has_scope(s))
}

/// Checks if the caller has read access to tenant billing resources.
pub fn require_billing_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &[
            "platform:admin",
            "tenant:admin",
            "billing:write",
            "billing:read",
            "billing:refund",
            "billing:gateways:write",
        ],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: billing:read".to_string(),
    ))
}

/// Checks if the caller has write access to tenant billing resources (plans, subscriptions, invoices, checkout).
pub fn require_billing_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(ctx, &["platform:admin", "tenant:admin", "billing:write"]) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: billing:write".to_string(),
    ))
}

/// Checks if the caller can execute refunds.
pub fn require_billing_refund(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &[
            "platform:admin",
            "tenant:admin",
            "billing:refund",
            "billing:write",
        ],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: billing:refund".to_string(),
    ))
}

/// Checks if the caller can configure payment gateways for the tenant.
pub fn require_gateways_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &["platform:admin", "tenant:admin", "billing:gateways:write"],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: billing:gateways:write or tenant:admin".to_string(),
    ))
}

/// Checks if the caller is a tenant administrator (`tenant:admin` or `platform:admin`).
/// Used for self-service SaaS plan viewing and renewal checkout on the caller's own tenant.
pub fn require_tenant_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(ctx, &["platform:admin", "tenant:admin"]) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required role: tenant:admin or platform:admin".to_string(),
    ))
}

/// Checks if the caller is a platform administrator (strictly required for mutating `platform_subscriptions`).
pub fn require_platform_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope("platform:admin") {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: platform:admin".to_string(),
    ))
}
