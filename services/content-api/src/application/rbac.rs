use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;

/// Checks if the caller has platform-level super-admin privileges.
#[must_use]
pub fn is_platform_admin(ctx: &TenantContext) -> bool {
    ctx.has_scope("platform:admin")
}

/// Checks if the caller is a tenant or platform administrator.
#[must_use]
pub fn is_tenant_or_platform_admin(ctx: &TenantContext) -> bool {
    ctx.has_scope("tenant:admin") || ctx.has_scope("platform:admin")
}

// ---------------------------------------------------------------------------
// Legacy broad helpers (kept for backwards compatibility with existing callers/tests)
// ---------------------------------------------------------------------------

/// Checks if the caller has broad editorial publish/admin privileges.
/// `staff` / `tenant:member` and plain `content:write` are NOT granted publish rights.
#[must_use]
pub fn has_content_publish(ctx: &TenantContext) -> bool {
    is_tenant_or_platform_admin(ctx) || ctx.has_scope("content:publish")
}

/// Checks if the caller has broad editorial write privileges.
#[must_use]
pub fn has_content_write(ctx: &TenantContext) -> bool {
    has_content_publish(ctx) || ctx.has_scope("content:write")
}

/// Checks if the caller has broad editorial read privileges.
#[must_use]
pub fn has_content_read(ctx: &TenantContext) -> bool {
    has_content_write(ctx) || ctx.has_scope("content:read")
}

/// Enforces broad `content:read` (or `content:write`/`content:publish`/`tenant:admin`/`platform:admin`).
pub fn require_content_read(ctx: &TenantContext) -> Result<(), AppError> {
    if has_content_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:read'".to_string(),
        ))
    }
}

/// Enforces broad `content:write` (or `content:publish`/`tenant:admin`/`platform:admin`).
pub fn require_content_write(ctx: &TenantContext) -> Result<(), AppError> {
    if has_content_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:write'".to_string(),
        ))
    }
}

/// Enforces broad `content:publish` (or `tenant:admin`/`platform:admin`).
pub fn require_content_publish(ctx: &TenantContext) -> Result<(), AppError> {
    if has_content_publish(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:publish' (tenant:admin or platform:admin required)"
                .to_string(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Granular Blog helpers (Articles, Revisions, Categories, Tags)
// ---------------------------------------------------------------------------

/// Checks if the caller has Blog publish/admin privileges (`content:blog:publish`,
/// legacy `content:publish`, `tenant:admin`, or `platform:admin`).
#[must_use]
pub fn has_blog_publish(ctx: &TenantContext) -> bool {
    has_content_publish(ctx) || ctx.has_scope("content:blog:publish")
}

/// Checks if the caller has Blog write privileges (`content:blog:write`, `content:blog:publish`,
/// legacy `content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_blog_write(ctx: &TenantContext) -> bool {
    has_blog_publish(ctx) || ctx.has_scope("content:blog:write") || ctx.has_scope("content:write")
}

/// Checks if the caller has Blog read privileges (`content:blog:read`, higher Blog scopes,
/// legacy `content:read`/`content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_blog_read(ctx: &TenantContext) -> bool {
    has_blog_write(ctx) || ctx.has_scope("content:blog:read") || ctx.has_scope("content:read")
}

/// Enforces Blog read access (`blog` feature + `content:blog:read` or legacy `content:read`).
pub fn require_blog_read(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("blog")?;
    if has_blog_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:blog:read'".to_string(),
        ))
    }
}

/// Enforces Blog write access (`blog` feature + `content:blog:write` or legacy `content:write`).
pub fn require_blog_write(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("blog")?;
    if has_blog_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:blog:write'".to_string(),
        ))
    }
}

/// Enforces Blog publish/delete access (`blog` feature + `content:blog:publish` or legacy `content:publish`).
pub fn require_blog_publish(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("blog")?;
    if has_blog_publish(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:blog:publish' (or 'content:publish' / tenant:admin)"
                .to_string(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Granular Site Sections helpers (`site_sections`)
// ---------------------------------------------------------------------------

/// Checks if the caller has Site Sections publish/structure privileges (`content:sections:publish`,
/// legacy `content:publish`, `tenant:admin`, or `platform:admin`).
#[must_use]
pub fn has_sections_publish(ctx: &TenantContext) -> bool {
    has_content_publish(ctx) || ctx.has_scope("content:sections:publish")
}

/// Checks if the caller has Site Sections write privileges (`content:sections:write`,
/// `content:sections:publish`, legacy `content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_sections_write(ctx: &TenantContext) -> bool {
    has_sections_publish(ctx)
        || ctx.has_scope("content:sections:write")
        || ctx.has_scope("content:write")
}

/// Checks if the caller has Site Sections read privileges (`content:sections:read`,
/// higher Sections scopes, legacy `content:read`/`content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_sections_read(ctx: &TenantContext) -> bool {
    has_sections_write(ctx)
        || ctx.has_scope("content:sections:read")
        || ctx.has_scope("content:read")
}

/// Enforces Site Sections read access (`site_sections` feature + `content:sections:read` or legacy `content:read`).
pub fn require_sections_read(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("site_sections")?;
    if has_sections_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:sections:read'".to_string(),
        ))
    }
}

/// Enforces Site Sections write access (`site_sections` feature + `content:sections:write` or legacy `content:write`).
pub fn require_sections_write(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("site_sections")?;
    if has_sections_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:sections:write'".to_string(),
        ))
    }
}

/// Enforces Site Sections publish/create/delete access (`site_sections` feature + `content:sections:publish` or legacy `content:publish`).
pub fn require_sections_publish(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("site_sections")?;
    if has_sections_publish(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:sections:publish' (or 'content:publish' / tenant:admin)"
                .to_string(),
        ))
    }
}

/// Enforces strict `platform:admin` access for Site Sections blueprint export/import
/// (`site_sections` feature + `platform:admin` role).
pub fn require_platform_admin_sections(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("site_sections")?;
    if is_platform_admin(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Only platform:admin can export or import site section blueprints".to_string(),
        ))
    }
}

/// Enforces strict `platform:admin` access for editing `site_settings` schema
/// (`site_sections` feature + `platform:admin` role).
pub fn require_platform_admin_site_settings(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("site_sections")?;
    if is_platform_admin(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Only platform:admin can modify site_settings schema".to_string(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Granular Gallery helpers (`gallery`)
// ---------------------------------------------------------------------------

/// Checks if the caller has Gallery publish/delete privileges (`content:gallery:publish`,
/// legacy `content:publish`, `tenant:admin`, or `platform:admin`).
#[must_use]
pub fn has_gallery_publish(ctx: &TenantContext) -> bool {
    has_content_publish(ctx) || ctx.has_scope("content:gallery:publish")
}

/// Checks if the caller has Gallery write privileges (`content:gallery:write`,
/// `content:gallery:publish`, legacy `content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_gallery_write(ctx: &TenantContext) -> bool {
    has_gallery_publish(ctx)
        || ctx.has_scope("content:gallery:write")
        || ctx.has_scope("content:write")
}

/// Checks if the caller has Gallery read privileges (`content:gallery:read`,
/// higher Gallery scopes, legacy `content:read`/`content:write`/`content:publish`, or admin).
#[must_use]
pub fn has_gallery_read(ctx: &TenantContext) -> bool {
    has_gallery_write(ctx) || ctx.has_scope("content:gallery:read") || ctx.has_scope("content:read")
}

/// Enforces Gallery read access (`gallery` feature + `content:gallery:read` or legacy `content:read`).
pub fn require_gallery_read(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("gallery")?;
    if has_gallery_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:gallery:read'".to_string(),
        ))
    }
}

/// Enforces Gallery write access (`gallery` feature + `content:gallery:write` or legacy `content:write`).
pub fn require_gallery_write(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("gallery")?;
    if has_gallery_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:gallery:write'".to_string(),
        ))
    }
}

/// Enforces Gallery publish/delete access (`gallery` feature + `content:gallery:publish` or legacy `content:publish`).
pub fn require_gallery_publish(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_feature("gallery")?;
    if has_gallery_publish(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:gallery:publish' (or 'content:publish' / tenant:admin)"
                .to_string(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Granular Deploy Hooks (Webhooks SSG) helpers
// ---------------------------------------------------------------------------

/// Checks if the caller has Deploy Hooks write privileges (`content:webhooks:write`,
/// legacy `content:publish`, `tenant:admin`, or `platform:admin`).
#[must_use]
pub fn has_webhooks_write(ctx: &TenantContext) -> bool {
    has_content_publish(ctx) || ctx.has_scope("content:webhooks:write")
}

/// Checks if the caller has Deploy Hooks read privileges (`content:webhooks:read`,
/// `content:webhooks:write`, legacy `content:read` for M2M API keys, `content:publish`, or admin).
#[must_use]
pub fn has_webhooks_read(ctx: &TenantContext) -> bool {
    has_webhooks_write(ctx)
        || ctx.has_scope("content:webhooks:read")
        || ctx.has_scope("content:read")
}

/// Enforces Deploy Hooks read access (`blog`, `site_sections`, or `gallery` feature + `content:webhooks:read`, `content:webhooks:write`, or legacy `content:publish`).
pub fn require_webhooks_read(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_any_feature(&["blog", "site_sections", "gallery"])?;
    if has_webhooks_read(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:webhooks:read'".to_string(),
        ))
    }
}

/// Enforces Deploy Hooks write/test/delete access (`blog`, `site_sections`, or `gallery` feature + `content:webhooks:write` or legacy `content:publish`).
pub fn require_webhooks_write(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_any_feature(&["blog", "site_sections", "gallery"])?;
    if has_webhooks_write(ctx) {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Missing required scope: 'content:webhooks:write' (or 'content:publish' / tenant:admin)"
                .to_string(),
        ))
    }
}
