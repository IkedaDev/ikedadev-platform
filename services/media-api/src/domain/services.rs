use crate::domain::models::{
    AssetKind, MediaContext, MediaVisibility, TenantQuotaLimits, TenantQuotaUsage,
};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Default maximum storage quota per tenant (500 MiB).
pub const DEFAULT_MAX_STORAGE_BYTES: i64 = 524_288_000;
/// Default maximum single file upload size (5 MiB).
pub const DEFAULT_MAX_FILE_SIZE_BYTES: i64 = 5_242_880;
/// Maximum serialized byte size for `metadata` JSONB (16 KiB).
pub const MAX_METADATA_JSON_BYTES: usize = 16 * 1024;
/// Number of leading bytes read from storage for magic-bytes verification (4 KiB).
pub const MAGIC_BYTES_PREFIX_LEN: usize = 4096;

/// Allowed MIME type and canonical/accepted file extensions inside a `MediaPolicy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MimeRule {
    pub mime_type: &'static str,
    pub canonical_ext: &'static str,
    pub allowed_exts: &'static [&'static str],
}

/// Extensible policy governing an `AssetKind` (allowed MIME types, size ceiling, dimensions support).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaPolicy {
    pub kind: AssetKind,
    pub mime_rules: &'static [MimeRule],
    pub max_size_bytes: i64,
    pub supports_dimensions: bool,
}

impl MediaPolicy {
    /// Looks up a matching `MimeRule` for a normalized MIME type.
    #[must_use]
    pub fn find_mime_rule(&self, normalized_mime: &str) -> Option<&'static MimeRule> {
        self.mime_rules
            .iter()
            .find(|rule| rule.mime_type == normalized_mime)
    }
}

const IMAGE_MIME_RULES: &[MimeRule] = &[
    MimeRule {
        mime_type: "image/webp",
        canonical_ext: "webp",
        allowed_exts: &["webp"],
    },
    MimeRule {
        mime_type: "image/jpeg",
        canonical_ext: "jpg",
        allowed_exts: &["jpg", "jpeg"],
    },
    MimeRule {
        mime_type: "image/png",
        canonical_ext: "png",
        allowed_exts: &["png"],
    },
    MimeRule {
        mime_type: "image/avif",
        canonical_ext: "avif",
        allowed_exts: &["avif"],
    },
];

/// Active policy for raster web images (strictly excludes `image/svg+xml`).
pub const IMAGE_POLICY: MediaPolicy = MediaPolicy {
    kind: AssetKind::Image,
    mime_rules: IMAGE_MIME_RULES,
    max_size_bytes: DEFAULT_MAX_FILE_SIZE_BYTES,
    supports_dimensions: true,
};

/// Returns the active `MediaPolicy` for a given `AssetKind`, if enabled.
#[must_use]
pub const fn policy_for_kind(kind: AssetKind) -> Option<&'static MediaPolicy> {
    match kind {
        AssetKind::Image => Some(&IMAGE_POLICY),
        AssetKind::Document | AssetKind::Audio | AssetKind::Video => None,
    }
}

/// Returns the `AssetKind`s currently permitted for a given functional `MediaContext`.
#[must_use]
pub const fn allowed_asset_kinds_for_context(context: MediaContext) -> &'static [AssetKind] {
    match context {
        MediaContext::General
        | MediaContext::Branding
        | MediaContext::Catalog
        | MediaContext::Content
        | MediaContext::Avatars => &[AssetKind::Image],
    }
}

/// Validates that the requested visibility is currently supported (`PUBLIC` only until a private bucket exists).
pub fn validate_visibility(visibility: MediaVisibility) -> Result<(), AppError> {
    match visibility {
        MediaVisibility::Public => Ok(()),
        MediaVisibility::Private => Err(AppError::UnprocessableEntity {
            message: "Media visibility 'PRIVATE' is not enabled yet (no private bucket configured)"
                .to_string(),
            errors: Vec::new(),
        }),
    }
}

/// Resolves the `MediaPolicy` and `MimeRule` for a `(context, mime_type)` pair.
/// Strictly blocks `image/svg+xml` and any MIME type outside the active policies for `context`.
pub fn resolve_upload_policy(
    context: MediaContext,
    mime_type: &str,
) -> Result<(&'static MediaPolicy, &'static MimeRule), AppError> {
    let normalized = mime_type.trim().to_ascii_lowercase();
    if normalized == "image/svg+xml" {
        return Err(AppError::BadRequest(
            "Unsupported MIME type 'image/svg+xml'. SVG uploads are strictly prohibited for security reasons"
                .to_string(),
        ));
    }

    let mut allowed_mimes = Vec::new();
    for kind in allowed_asset_kinds_for_context(context) {
        if let Some(policy) = policy_for_kind(*kind) {
            if let Some(rule) = policy.find_mime_rule(&normalized) {
                return Ok((policy, rule));
            }
            for rule in policy.mime_rules {
                allowed_mimes.push(rule.mime_type);
            }
        }
    }

    Err(AppError::BadRequest(format!(
        "Unsupported MIME type '{normalized}' for context '{}'. Allowed: {}",
        context.as_str(),
        allowed_mimes.join(", ")
    )))
}

/// Strictly validates MIME type against the allowed image whitelist and returns its canonical extension.
/// Rejects SVGs, HTML, scripts, executables, and unknown types.
pub fn extension_for_allowed_mime(mime_type: &str) -> Result<&'static str, AppError> {
    let (_, rule) = resolve_upload_policy(MediaContext::General, mime_type)?;
    Ok(rule.canonical_ext)
}

/// Validates that if the client-provided `file_name` includes an extension, it matches the validated `MimeRule`.
pub fn validate_file_name_for_rule(
    raw_file_name: &str,
    rule: &MimeRule,
) -> Result<String, AppError> {
    // Strip any directory separators / path traversal segments and control chars
    let leaf = raw_file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();

    let sanitized: String = leaf
        .chars()
        .filter(|c| !c.is_control() && *c != '\0')
        .take(255)
        .collect();

    if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        return Err(AppError::BadRequest(
            "file_name must be a valid non-empty file name".to_string(),
        ));
    }

    if let Some((_, raw_ext)) = sanitized.rsplit_once('.') {
        let ext_lower = raw_ext.to_ascii_lowercase();
        let matches = rule.allowed_exts.contains(&ext_lower.as_str());
        if !matches {
            return Err(AppError::BadRequest(format!(
                "File extension '.{ext_lower}' does not match MIME type '{}' (expected '.{}')",
                rule.mime_type, rule.canonical_ext
            )));
        }
    }

    Ok(sanitized)
}

/// Backward-compatible wrapper validating a filename against a canonical image extension.
pub fn validate_file_name_and_extension(
    raw_file_name: &str,
    expected_ext: &str,
) -> Result<String, AppError> {
    let rule = IMAGE_MIME_RULES
        .iter()
        .find(|r| r.canonical_ext == expected_ext)
        .ok_or_else(|| {
            AppError::BadRequest(format!("Unsupported canonical extension '{expected_ext}'"))
        })?;
    validate_file_name_for_rule(raw_file_name, rule)
}

/// Detects the real MIME type from the leading bytes of a file using `infer`,
/// with a safe ISOBMFF `ftyp` fallback for AVIF containers (`avif` / `avis`).
#[must_use]
pub fn detect_mime_from_magic_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.is_empty() {
        return None;
    }

    if let Some(kind) = infer::get(bytes) {
        return Some(kind.mime_type());
    }

    if is_avif_isobmff_header(bytes) {
        return Some("image/avif");
    }

    None
}

/// Safe ISOBMFF `ftyp` box inspection for AVIF (`ftypavif`, `ftypavis`, or `mif1`/`msf1` with `avif`/`avis` compatible brand).
fn is_avif_isobmff_header(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if box_size < 12 {
        return false;
    }
    let major_brand = &bytes[8..12];
    if major_brand == b"avif" || major_brand == b"avis" {
        return true;
    }

    let box_end = box_size.min(bytes.len());
    let mut offset = 16usize;
    while offset.saturating_add(4) <= box_end {
        let brand = &bytes[offset..offset + 4];
        if brand == b"avif" || brand == b"avis" {
            return true;
        }
        offset += 4;
    }
    false
}

/// Verifies that the real binary prefix matches the declared `expected_mime` and active `MediaPolicy` for `kind`.
/// Rejects disguised HTML, SVG, scripts, PDFs, executables, or mismatched image formats with `422 Unprocessable Entity`.
pub fn verify_magic_bytes_for_asset(
    bytes: &[u8],
    expected_mime: &str,
    kind: AssetKind,
) -> Result<&'static str, AppError> {
    let normalized_expected = expected_mime.trim().to_ascii_lowercase();
    let policy = policy_for_kind(kind).ok_or_else(|| AppError::UnprocessableEntity {
        message: format!("Asset kind '{}' is not enabled", kind.as_str()),
        errors: Vec::new(),
    })?;

    let expected_rule = policy.find_mime_rule(&normalized_expected).ok_or_else(|| {
        AppError::UnprocessableEntity {
            message: format!(
                "MIME type '{normalized_expected}' is not allowed for asset kind '{}'",
                kind.as_str()
            ),
            errors: Vec::new(),
        }
    })?;

    let detected =
        detect_mime_from_magic_bytes(bytes).ok_or_else(|| AppError::UnprocessableEntity {
            message: format!(
                "Uploaded file binary signature could not be verified as '{}'",
                expected_rule.mime_type
            ),
            errors: Vec::new(),
        })?;

    if detected != expected_rule.mime_type {
        return Err(AppError::UnprocessableEntity {
            message: format!(
                "Uploaded file content mismatch: expected '{}', but detected '{detected}'",
                expected_rule.mime_type
            ),
            errors: Vec::new(),
        });
    }

    Ok(detected)
}

/// Builds a strictly safe, backend-controlled storage key immune to path traversal.
/// Always produces `tenants/{tenant_id}/{context}/{asset_id}.{ext}`.
#[must_use]
pub fn build_safe_storage_key(
    tenant_id: Uuid,
    context: MediaContext,
    asset_id: Uuid,
    validated_ext: &str,
) -> String {
    format!(
        "tenants/{}/{}/{}.{}",
        tenant_id,
        context.as_str(),
        asset_id,
        validated_ext
    )
}

/// Validates serialized JSONB metadata size.
pub fn validate_metadata_size(metadata: &serde_json::Value) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(metadata)
        .map_err(|e| AppError::BadRequest(format!("Invalid metadata JSON: {e}")))?
        .len();
    if bytes > MAX_METADATA_JSON_BYTES {
        return Err(AppError::BadRequest(format!(
            "metadata exceeds maximum size of {MAX_METADATA_JSON_BYTES} bytes"
        )));
    }
    Ok(())
}

/// Checks single-file size and total tenant quota before allowing a presigned upload.
/// Returns `422 Unprocessable Entity` when limits are exceeded.
pub fn enforce_quota_limits(
    size_bytes: i64,
    used_bytes: i64,
    limits: TenantQuotaLimits,
) -> Result<(), AppError> {
    if size_bytes <= 0 {
        return Err(AppError::BadRequest(
            "size_bytes must be greater than 0".to_string(),
        ));
    }
    if size_bytes > limits.max_file_size_bytes {
        return Err(AppError::UnprocessableEntity {
            message: format!(
                "File size ({size_bytes} bytes) exceeds maximum allowed file size ({} bytes)",
                limits.max_file_size_bytes
            ),
            errors: Vec::new(),
        });
    }
    let projected = used_bytes.saturating_add(size_bytes);
    if projected > limits.max_storage_bytes {
        return Err(AppError::UnprocessableEntity {
            message: format!(
                "Tenant storage quota exceeded: used {used_bytes} + requested {size_bytes} > limit {} bytes",
                limits.max_storage_bytes
            ),
            errors: Vec::new(),
        });
    }
    Ok(())
}

/// Computes `TenantQuotaUsage` summary from raw totals and limits.
#[must_use]
pub fn compute_quota_usage(
    used_bytes: i64,
    asset_count: i64,
    limits: TenantQuotaLimits,
) -> TenantQuotaUsage {
    let safe_used = used_bytes.max(0);
    let max_bytes = limits.max_storage_bytes.max(1);
    let available_bytes = (max_bytes - safe_used).max(0);
    let pct = ((safe_used as f64) / (max_bytes as f64)) * 100.0;
    let usage_percent = (pct * 100.0).round() / 100.0;

    TenantQuotaUsage {
        used_bytes: safe_used,
        max_bytes,
        available_bytes,
        max_file_size_bytes: limits.max_file_size_bytes,
        asset_count: asset_count.max(0),
        usage_percent,
    }
}
