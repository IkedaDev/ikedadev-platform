use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

fn has_any(ctx: &TenantContext, scopes: &[&str]) -> bool {
    scopes.iter().any(|s| ctx.has_scope(s))
}

/// Checks if the caller can read tenant notification config, templates, and delivery history.
pub fn require_notifications_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &[
            "platform:admin",
            "tenant:admin",
            "notifications:read",
            "notifications:send",
            "notifications:write",
            "notifications:config:write",
        ],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: notifications:read".to_string(),
    ))
}

/// Checks if the caller can send tenant-scoped emails.
pub fn require_notifications_send(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &[
            "platform:admin",
            "tenant:admin",
            "notifications:send",
            "notifications:write",
            "notifications:config:write",
        ],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: notifications:send".to_string(),
    ))
}

/// Checks if the caller can manage tenant email provider configuration and templates.
pub fn require_notifications_config_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_any(
        ctx,
        &[
            "platform:admin",
            "tenant:admin",
            "notifications:write",
            "notifications:config:write",
        ],
    ) {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: notifications:write, notifications:config:write, or tenant:admin"
            .to_string(),
    ))
}

/// Strictly requires `platform:admin` for platform-level email configuration, sends, and deliveries.
pub fn require_platform_admin(ctx: &TenantContext) -> Result<(), AppError> {
    if ctx.has_scope("platform:admin") {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Missing required scope: platform:admin".to_string(),
    ))
}
