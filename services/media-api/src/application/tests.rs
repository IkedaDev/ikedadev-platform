use crate::application::rbac::{
    require_context_write_permission, require_media_delete, require_media_read, require_media_write,
};
use crate::domain::models::{AssetKind, MediaContext, MediaVisibility, TenantQuotaLimits};
use crate::domain::ports::ObjectStoragePort;
use crate::domain::services::{
    allowed_asset_kinds_for_context, build_safe_storage_key, compute_quota_usage,
    detect_mime_from_magic_bytes, enforce_quota_limits, extension_for_allowed_mime,
    policy_for_kind, resolve_upload_policy, validate_file_name_and_extension, validate_visibility,
    verify_magic_bytes_for_asset,
};
use crate::infrastructure::{LocalDevObjectStorage, LocalMediaConfig};
use chrono::Utc;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use std::path::PathBuf;
use uuid::Uuid;

#[test]
fn test_strict_mime_and_extension_validation() {
    assert_eq!(extension_for_allowed_mime("image/webp").unwrap(), "webp");
    assert_eq!(extension_for_allowed_mime("image/jpeg").unwrap(), "jpg");
    assert_eq!(extension_for_allowed_mime("image/png").unwrap(), "png");
    assert_eq!(extension_for_allowed_mime("image/avif").unwrap(), "avif");

    for bad_mime in [
        "image/svg+xml",
        "text/html",
        "application/javascript",
        "application/x-executable",
        "application/octet-stream",
        "application/pdf",
    ] {
        assert!(
            extension_for_allowed_mime(bad_mime).is_err(),
            "Expected MIME '{bad_mime}' to be rejected"
        );
    }

    assert!(validate_file_name_and_extension("photo.jpeg", "jpg").is_ok());
    assert!(validate_file_name_and_extension("banner.webp", "webp").is_ok());
    assert!(validate_file_name_and_extension("malware.exe", "png").is_err());
    assert!(validate_file_name_and_extension("xss.svg", "png").is_err());
    assert!(validate_file_name_and_extension("fake.jpg", "png").is_err());
}

#[test]
fn test_media_policy_matrix_and_visibility_rules() {
    for ctx in [
        MediaContext::General,
        MediaContext::Branding,
        MediaContext::Catalog,
        MediaContext::Content,
        MediaContext::Avatars,
    ] {
        assert_eq!(allowed_asset_kinds_for_context(ctx), &[AssetKind::Image]);
        let (policy, rule) = resolve_upload_policy(ctx, "image/webp").unwrap();
        assert_eq!(policy.kind, AssetKind::Image);
        assert!(policy.supports_dimensions);
        assert_eq!(rule.canonical_ext, "webp");
        assert!(resolve_upload_policy(ctx, "image/svg+xml").is_err());
    }

    assert!(policy_for_kind(AssetKind::Image).is_some());
    assert!(policy_for_kind(AssetKind::Document).is_none());
    assert!(policy_for_kind(AssetKind::Audio).is_none());
    assert!(policy_for_kind(AssetKind::Video).is_none());

    assert!(validate_visibility(MediaVisibility::Public).is_ok());
    assert!(matches!(
        validate_visibility(MediaVisibility::Private),
        Err(AppError::UnprocessableEntity { .. })
    ));
}

#[test]
fn test_magic_bytes_detection_and_spoofing_rejection() {
    // Valid WebP RIFF header
    let webp = b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a";
    assert_eq!(detect_mime_from_magic_bytes(webp), Some("image/webp"));
    assert!(verify_magic_bytes_for_asset(webp, "image/webp", AssetKind::Image).is_ok());
    assert!(verify_magic_bytes_for_asset(webp, "image/png", AssetKind::Image).is_err());

    // Valid PNG signature
    let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01";
    assert_eq!(detect_mime_from_magic_bytes(png), Some("image/png"));
    assert!(verify_magic_bytes_for_asset(png, "image/png", AssetKind::Image).is_ok());

    // Valid JPEG SOI + APP0
    let jpeg = b"\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01\x01\x00\x00\x01";
    assert_eq!(detect_mime_from_magic_bytes(jpeg), Some("image/jpeg"));
    assert!(verify_magic_bytes_for_asset(jpeg, "image/jpeg", AssetKind::Image).is_ok());

    // Valid AVIF ISOBMFF ftypavif & ftypavis headers
    let avif_major = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf";
    assert_eq!(detect_mime_from_magic_bytes(avif_major), Some("image/avif"));
    assert!(verify_magic_bytes_for_asset(avif_major, "image/avif", AssetKind::Image).is_ok());

    let avif_compat = b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00miafavis";
    assert_eq!(
        detect_mime_from_magic_bytes(avif_compat),
        Some("image/avif")
    );
    assert!(verify_magic_bytes_for_asset(avif_compat, "image/avif", AssetKind::Image).is_ok());

    // Disguised HTML, SVG, and PDF payloads must be rejected
    let html = b"<!DOCTYPE html><html><script>alert(1)</script></html>";
    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"></svg>";
    let pdf = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n";
    let empty: &[u8] = b"";

    for spoofed in [html.as_slice(), svg.as_slice(), pdf.as_slice(), empty] {
        assert!(
            matches!(
                verify_magic_bytes_for_asset(spoofed, "image/webp", AssetKind::Image),
                Err(AppError::UnprocessableEntity { .. })
            ),
            "Expected spoofed payload to be rejected"
        );
    }
}

#[test]
fn test_anti_path_traversal_storage_key_generation() {
    let tid = Uuid::new_v4();
    let aid = Uuid::new_v4();

    let safe_name = validate_file_name_and_extension("../../etc/passwd.png", "png").unwrap();
    assert_eq!(safe_name, "passwd.png");

    let safe_other = validate_file_name_and_extension("..\\other-tenant\\logo.png", "png").unwrap();
    assert_eq!(safe_other, "logo.png");

    let key = build_safe_storage_key(tid, MediaContext::Content, aid, "png");
    assert_eq!(key, format!("tenants/{tid}/content/{aid}.png"));
    assert!(!key.contains(".."));
}

#[test]
fn test_quota_calculations_and_enforcement() {
    let limits = TenantQuotaLimits {
        max_storage_bytes: 1_000_000,
        max_file_size_bytes: 500_000,
    };

    assert!(enforce_quota_limits(100_000, 200_000, limits).is_ok());
    assert!(matches!(
        enforce_quota_limits(600_000, 0, limits),
        Err(AppError::UnprocessableEntity { .. })
    ));
    assert!(matches!(
        enforce_quota_limits(300_000, 800_000, limits),
        Err(AppError::UnprocessableEntity { .. })
    ));

    let usage = compute_quota_usage(250_000, 3, limits);
    assert_eq!(usage.used_bytes, 250_000);
    assert_eq!(usage.available_bytes, 750_000);
    assert_eq!(usage.asset_count, 3);
    assert!((usage.usage_percent - 25.0).abs() < 0.01);
}

#[test]
fn test_rbac_matrix_and_branding_protection() {
    let tid = Uuid::new_v4();

    // Bare `tenant:member` without explicit granular scopes must NOT get media read/write
    let bare_member = TenantContext::new(tid).with_scopes(vec!["tenant:member".to_string()]);
    assert!(matches!(
        require_media_read(&bare_member),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        require_media_write(&bare_member),
        Err(AppError::Forbidden(_))
    ));

    let staff = TenantContext::new(tid).with_scopes(vec![
        "tenant:member".to_string(),
        "media:read".to_string(),
        "media:write".to_string(),
    ]);
    assert!(require_media_read(&staff).is_ok());
    assert!(require_media_write(&staff).is_ok());
    assert!(require_context_write_permission(&staff, MediaContext::Content).is_ok());
    assert!(require_context_write_permission(&staff, MediaContext::Catalog).is_ok());
    assert!(matches!(
        require_context_write_permission(&staff, MediaContext::Branding),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        require_media_delete(&staff),
        Err(AppError::Forbidden(_))
    ));

    let admin = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);
    assert!(require_media_read(&admin).is_ok());
    assert!(require_media_write(&admin).is_ok());
    assert!(require_context_write_permission(&admin, MediaContext::Branding).is_ok());
    assert!(require_media_delete(&admin).is_ok());
}

#[test]
fn test_local_dev_hmac_presign_verification() {
    let storage = LocalDevObjectStorage::new(LocalMediaConfig {
        base_url: "http://localhost:8087/v1/media/local".to_string(),
        storage_dir: PathBuf::from("/tmp/test-media"),
        signing_secret: "unit-test-secret".to_string(),
    });
    let key = "tenants/11111111-1111-4111-8111-111111111111/content/22222222-2222-4222-8222-222222222222.webp";
    let future_exp = Utc::now().timestamp() + 300;
    let sig = storage.sign_upload(key, future_exp).unwrap();

    assert!(storage
        .verify_upload_signature(key, future_exp, &sig)
        .is_ok());
    assert!(matches!(
        storage.verify_upload_signature(key, future_exp, "deadbeef"),
        Err(AppError::Unauthorized(_))
    ));
    assert!(matches!(
        storage.verify_upload_signature(key, Utc::now().timestamp() - 10, &sig),
        Err(AppError::Unauthorized(_))
    ));
}

#[tokio::test]
async fn test_local_dev_head_and_bounded_prefix_read() {
    let tmp_dir = std::env::temp_dir().join(format!("ikeda-media-unit-{}", Uuid::new_v4()));
    let storage = LocalDevObjectStorage::new(LocalMediaConfig {
        base_url: "http://localhost:8087/v1/media/local".to_string(),
        storage_dir: tmp_dir.clone(),
        signing_secret: "unit-test-secret".to_string(),
    });

    let tid = Uuid::new_v4();
    let aid = Uuid::new_v4();
    let key = format!("tenants/{tid}/general/{aid}.webp");
    let file_dir = tmp_dir.join(tid.to_string()).join("general");
    tokio::fs::create_dir_all(&file_dir).await.unwrap();
    let payload = vec![b'A'; 8192];
    tokio::fs::write(file_dir.join(format!("{aid}.webp")), &payload)
        .await
        .unwrap();

    let meta = storage.head_object(&key).await.unwrap();
    assert_eq!(meta.content_length, 8192);

    let zero_prefix = storage.read_object_prefix(&key, 0).await.unwrap();
    assert!(zero_prefix.is_empty());

    let bounded = storage.read_object_prefix(&key, 4096).await.unwrap();
    assert_eq!(bounded.len(), 4096);

    storage.delete_object(&key).await.unwrap();
    assert!(matches!(
        storage.head_object(&key).await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
}
