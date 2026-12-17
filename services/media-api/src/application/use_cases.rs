use crate::application::rbac::{
    is_tenant_admin, require_context_write_permission, require_media_delete, require_media_read,
    require_media_write,
};
use crate::domain::models::{
    MediaAsset, MediaContext, MediaStatus, MediaVisibility, PresignedUpload, TenantQuotaLimits,
    TenantQuotaUsage,
};
use crate::domain::ports::{
    ConfirmMediaData, CreatePendingMediaData, MediaRepository, ObjectStoragePort, UpdateMediaData,
};
use crate::domain::services::{
    build_safe_storage_key, compute_quota_usage, enforce_quota_limits, policy_for_kind,
    resolve_upload_policy, validate_file_name_for_rule, validate_metadata_size,
    validate_visibility, verify_magic_bytes_for_asset, MAGIC_BYTES_PREFIX_LEN,
};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PresignMediaCommand {
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    #[serde(default)]
    pub context: Option<MediaContext>,
    #[serde(default)]
    pub visibility: Option<MediaVisibility>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ConfirmMediaCommand {
    pub asset_id: Uuid,
    pub alt_text: Option<String>,
    pub width: Option<i32>,
    pub height: Option<i32>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateMediaCommand {
    pub alt_text: Option<Option<String>>,
    pub context: Option<MediaContext>,
    pub metadata: Option<serde_json::Value>,
}

/// Cleans up a rejected `PENDING` upload in storage and database without ever touching `READY` records.
async fn cleanup_rejected_pending_upload(
    repo: &dyn MediaRepository,
    storage: &dyn ObjectStoragePort,
    tenant_id: Uuid,
    asset: &MediaAsset,
) {
    if asset.status != MediaStatus::Pending {
        return;
    }

    if let Err(err) = storage.delete_object(&asset.storage_key).await {
        tracing::warn!(
            tenant_id = %tenant_id,
            asset_id = %asset.id,
            storage_key = %asset.storage_key,
            error = %err,
            "Failed to delete rejected object from storage during confirm cleanup"
        );
    }

    if let Err(err) = repo.delete_pending(tenant_id, asset.id).await {
        tracing::warn!(
            tenant_id = %tenant_id,
            asset_id = %asset.id,
            error = %err,
            "Failed to delete rejected PENDING media_assets row during confirm cleanup"
        );
    }
}

/// Validates MIME policy, extension, visibility, file size, tenant quota, and RBAC on `context`,
/// persists a `PENDING` media record, and returns a presigned PUT upload URL.
pub async fn presign_media(
    repo: &dyn MediaRepository,
    storage: &dyn ObjectStoragePort,
    ctx: &TenantContext,
    cmd: PresignMediaCommand,
    default_limits: TenantQuotaLimits,
) -> Result<PresignedUpload, AppError> {
    let context = cmd.context.unwrap_or(MediaContext::General);
    require_context_write_permission(ctx, context)?;

    let visibility = cmd.visibility.unwrap_or(MediaVisibility::Public);
    validate_visibility(visibility)?;

    let (policy, mime_rule) = resolve_upload_policy(context, &cmd.mime_type)?;
    let safe_file_name = validate_file_name_for_rule(&cmd.file_name, mime_rule)?;

    let (used_bytes, _count, limits) = repo.get_usage(ctx.tenant_id, default_limits).await?;
    let effective_limits = TenantQuotaLimits {
        max_storage_bytes: limits.max_storage_bytes,
        max_file_size_bytes: limits.max_file_size_bytes.min(policy.max_size_bytes),
    };
    enforce_quota_limits(cmd.size_bytes, used_bytes, effective_limits)?;

    let asset_id = Uuid::new_v4();
    let storage_key =
        build_safe_storage_key(ctx.tenant_id, context, asset_id, mime_rule.canonical_ext);
    let normalized_mime = mime_rule.mime_type.to_string();

    let presigned = storage
        .generate_presigned_put(&storage_key, &normalized_mime, cmd.size_bytes)
        .await?;

    repo.create_pending(CreatePendingMediaData {
        id: asset_id,
        tenant_id: ctx.tenant_id,
        storage_provider: storage.provider_name().to_string(),
        context,
        asset_kind: policy.kind,
        visibility,
        file_name: safe_file_name,
        storage_key: storage_key.clone(),
        public_url: presigned.public_url.clone(),
        mime_type: normalized_mime,
        size_bytes: cmd.size_bytes,
        uploaded_by: ctx.user_id,
    })
    .await?;

    Ok(PresignedUpload {
        asset_id,
        storage_provider: storage.provider_name().to_string(),
        context,
        asset_kind: policy.kind,
        visibility,
        storage_key,
        upload_url: presigned.upload_url,
        public_url: presigned.public_url,
        expires_in_secs: presigned.expires_in_secs,
    })
}

/// Verifies the uploaded object in storage (real size, quota, magic bytes) for `PENDING` assets,
/// cleans up immediately on spoofing/limit violations, and transitions the asset to `READY`.
pub async fn confirm_media(
    repo: &dyn MediaRepository,
    storage: &dyn ObjectStoragePort,
    ctx: &TenantContext,
    cmd: ConfirmMediaCommand,
    default_limits: TenantQuotaLimits,
) -> Result<MediaAsset, AppError> {
    require_media_write(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, cmd.asset_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media asset '{}' not found", cmd.asset_id)))?;

    require_context_write_permission(ctx, existing.context)?;

    if let Some(w) = cmd.width {
        if w <= 0 {
            return Err(AppError::BadRequest("width must be > 0".to_string()));
        }
    }
    if let Some(h) = cmd.height {
        if h <= 0 {
            return Err(AppError::BadRequest("height must be > 0".to_string()));
        }
    }
    if let Some(ref meta) = cmd.metadata {
        validate_metadata_size(meta)?;
    }

    let alt_text = cmd
        .alt_text
        .map(|s| s.trim().chars().take(255).collect::<String>())
        .filter(|s| !s.is_empty());

    let policy = policy_for_kind(existing.asset_kind);
    let supports_dimensions = policy.is_none_or(|p| p.supports_dimensions);
    let width = if supports_dimensions { cmd.width } else { None };
    let height = if supports_dimensions {
        cmd.height
    } else {
        None
    };

    // Never re-verify or delete an object/record that already transitioned to READY.
    if existing.status == MediaStatus::Ready {
        return repo
            .confirm(
                ctx.tenant_id,
                cmd.asset_id,
                ConfirmMediaData {
                    verified_size_bytes: existing.size_bytes,
                    alt_text,
                    width,
                    height,
                    metadata: cmd.metadata,
                },
            )
            .await;
    }

    let active_policy = policy.ok_or_else(|| AppError::UnprocessableEntity {
        message: format!(
            "Asset kind '{}' is not enabled for confirmation",
            existing.asset_kind.as_str()
        ),
        errors: Vec::new(),
    })?;

    // 1. Verify object existence and real size in storage via HEAD.
    let head = match storage.head_object(&existing.storage_key).await {
        Ok(meta) => meta,
        Err(err @ AppError::UnprocessableEntity { .. }) => {
            if let Err(del_err) = repo.delete_pending(ctx.tenant_id, existing.id).await {
                tracing::warn!(
                    tenant_id = %ctx.tenant_id,
                    asset_id = %existing.id,
                    error = %del_err,
                    "Failed to delete missing PENDING media_assets row"
                );
            }
            return Err(err);
        }
        Err(err) => return Err(err),
    };

    if head.content_length == 0 {
        cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
        return Err(AppError::UnprocessableEntity {
            message: "Uploaded file is empty (0 bytes)".to_string(),
            errors: Vec::new(),
        });
    }

    let real_size = match i64::try_from(head.content_length) {
        Ok(sz) => sz,
        Err(_) => {
            cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
            return Err(AppError::PayloadTooLarge(
                "Uploaded file exceeds maximum supported size".to_string(),
            ));
        }
    };

    // 2. Validate real file size against policy & tenant quota (excluding this asset_id in SQL).
    let (used_excluding_self, _count, limits) = repo
        .get_usage_excluding_asset(ctx.tenant_id, existing.id, default_limits)
        .await?;
    let max_file_size = limits.max_file_size_bytes.min(active_policy.max_size_bytes);

    if real_size > max_file_size {
        cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
        return Err(AppError::PayloadTooLarge(format!(
            "Uploaded file size ({real_size} bytes) exceeds maximum allowed file size ({max_file_size} bytes)"
        )));
    }

    let projected_usage = used_excluding_self.saturating_add(real_size);
    if projected_usage > limits.max_storage_bytes {
        cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
        return Err(AppError::PayloadTooLarge(format!(
            "Tenant storage quota exceeded: used {used_excluding_self} + uploaded {real_size} > limit {} bytes",
            limits.max_storage_bytes
        )));
    }

    // 3. Read leading bytes (max 4 KiB) and verify binary magic bytes against declared MIME & policy.
    let prefix = match storage
        .read_object_prefix(&existing.storage_key, MAGIC_BYTES_PREFIX_LEN)
        .await
    {
        Ok(bytes) => bytes,
        Err(err @ AppError::UnprocessableEntity { .. }) => {
            cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
            return Err(err);
        }
        Err(err) => return Err(err),
    };

    if let Err(err) =
        verify_magic_bytes_for_asset(&prefix, &existing.mime_type, existing.asset_kind)
    {
        cleanup_rejected_pending_upload(repo, storage, ctx.tenant_id, &existing).await;
        return Err(err);
    }

    // 4. Persist verified real size and mark READY.
    repo.confirm(
        ctx.tenant_id,
        cmd.asset_id,
        ConfirmMediaData {
            verified_size_bytes: real_size,
            alt_text,
            width,
            height,
            metadata: cmd.metadata,
        },
    )
    .await
}

pub async fn list_media(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    context: Option<MediaContext>,
    page: u64,
    page_size: u64,
) -> Result<(Vec<MediaAsset>, u64), AppError> {
    require_media_read(ctx)?;
    repo.list(ctx.tenant_id, context, page.max(1), page_size.clamp(1, 100))
        .await
}

pub async fn search_media(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    criteria: &Criteria,
) -> Result<(Vec<MediaAsset>, u64), AppError> {
    require_media_read(ctx)?;
    repo.search(ctx.tenant_id, criteria).await
}

pub async fn get_media(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<MediaAsset, AppError> {
    require_media_read(ctx)?;
    repo.find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media asset '{id}' not found")))
}

pub async fn get_quota(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    default_limits: TenantQuotaLimits,
) -> Result<TenantQuotaUsage, AppError> {
    require_media_read(ctx)?;
    let (used_bytes, asset_count, limits) = repo.get_usage(ctx.tenant_id, default_limits).await?;
    Ok(compute_quota_usage(used_bytes, asset_count, limits))
}

pub async fn update_media(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateMediaCommand,
) -> Result<MediaAsset, AppError> {
    require_media_write(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media asset '{id}' not found")))?;

    // Must have permission on BOTH current context and target context (protects `branding`)
    require_context_write_permission(ctx, existing.context)?;
    if let Some(target_ctx) = cmd.context {
        require_context_write_permission(ctx, target_ctx)?;
    }

    if let Some(ref meta) = cmd.metadata {
        validate_metadata_size(meta)?;
    }

    let alt_text = cmd.alt_text.map(|opt| {
        opt.map(|s| s.trim().chars().take(255).collect::<String>())
            .filter(|s| !s.is_empty())
    });

    repo.update(
        ctx.tenant_id,
        id,
        UpdateMediaData {
            alt_text,
            context: cmd.context,
            metadata: cmd.metadata,
        },
    )
    .await
}

/// Deletes a media asset (`media:delete` required).
/// - `permanent == false`: Soft Delete (grace period, keeps object in storage).
/// - `permanent == true`: Deletes physical object via `ObjectStoragePort::delete_object` and removes DB record.
pub async fn delete_media(
    repo: &dyn MediaRepository,
    storage: &dyn ObjectStoragePort,
    ctx: &TenantContext,
    id: Uuid,
    permanent: bool,
) -> Result<(), AppError> {
    require_media_delete(ctx)?;

    let existing = repo
        .find_by_id_including_deleted(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media asset '{id}' not found")))?;

    if existing.context == MediaContext::Branding && !is_tenant_admin(ctx) {
        return Err(AppError::Forbidden(
            "Only tenant:admin or platform:admin may delete 'branding' media assets".to_string(),
        ));
    }

    if permanent {
        storage.delete_object(&existing.storage_key).await?;
        let _ = repo.hard_delete(ctx.tenant_id, id).await?;
        Ok(())
    } else {
        let _ = repo.soft_delete(ctx.tenant_id, id).await?;
        Ok(())
    }
}

/// Restores a soft-deleted media asset (`media:delete` required) after verifying tenant quota.
pub async fn restore_media(
    repo: &dyn MediaRepository,
    ctx: &TenantContext,
    id: Uuid,
    default_limits: TenantQuotaLimits,
) -> Result<MediaAsset, AppError> {
    require_media_delete(ctx)?;
    let existing = repo
        .find_by_id_including_deleted(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media asset '{id}' not found")))?;
    if existing.context == MediaContext::Branding && !is_tenant_admin(ctx) {
        return Err(AppError::Forbidden(
            "Only tenant:admin or platform:admin may restore 'branding' media assets".to_string(),
        ));
    }
    if existing.deleted_at.is_some() {
        let (used_bytes, _count, limits) = repo.get_usage(ctx.tenant_id, default_limits).await?;
        enforce_quota_limits(existing.size_bytes, used_bytes, limits)?;
    }
    repo.restore(ctx.tenant_id, id).await
}
