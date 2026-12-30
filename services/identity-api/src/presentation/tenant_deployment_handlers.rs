use super::state::AppState;
use super::tenant_handlers::SCOPE_PLATFORM_ADMIN;
use crate::application::use_cases::{
    tenant_deployment_use_cases, PatchTenantDeploymentCommand, UpsertTenantDeploymentCommand,
};
use crate::domain::models::TenantDeployment;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use ikeda_core::error::AppError;
use ikeda_core::response::ApiResponse;
use ikeda_core::tenant::TenantContext;
use uuid::Uuid;

fn require_platform_admin(ctx: &TenantContext) -> Result<(), AppError> {
    ctx.require_scope(SCOPE_PLATFORM_ADMIN)
}

async fn ensure_target_tenant_exists(state: &AppState, tenant_id: Uuid) -> Result<(), AppError> {
    state
        .tenant_repo
        .find_by_id(tenant_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Tenant '{tenant_id}' not found")))?;
    Ok(())
}

/// Retrieves the active website deployment metadata for a target tenant (`platform:admin` only).
#[utoipa::path(
    get,
    path = "/v1/tenants/{id}/deployment",
    tag = "Tenant Deployments",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    responses(
        (status = 200, description = "Active tenant website deployment metadata", body = ApiResponse<TenantDeployment>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant or deployment not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn get_tenant_deployment(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<impl IntoResponse, AppError> {
    require_platform_admin(&ctx)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let deployment = tenant_deployment_use_cases::get_tenant_deployment(
        state.deployment_repo.as_ref(),
        tenant_id,
    )
    .await?;
    Ok(Json(ApiResponse::ok(deployment)))
}

/// Idempotently creates or replaces the active website deployment metadata for a target tenant (`platform:admin` only).
#[utoipa::path(
    put,
    path = "/v1/tenants/{id}/deployment",
    tag = "Tenant Deployments",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    request_body = UpsertTenantDeploymentCommand,
    responses(
        (status = 200, description = "Tenant website deployment created or updated", body = ApiResponse<TenantDeployment>),
        (status = 400, description = "Invalid worker_name, reserved subdomain, or malformed hostname", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant not found", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: worker_name, default_domain, or custom_domain already claimed by another active tenant", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn upsert_tenant_deployment(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(cmd): Json<UpsertTenantDeploymentCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_platform_admin(&ctx)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let deployment = tenant_deployment_use_cases::upsert_tenant_deployment(
        state.deployment_repo.as_ref(),
        tenant_id,
        cmd,
    )
    .await?;
    Ok(Json(ApiResponse::ok(deployment)))
}

/// Partially updates the active website deployment metadata for a target tenant (`platform:admin` only).
#[utoipa::path(
    patch,
    path = "/v1/tenants/{id}/deployment",
    tag = "Tenant Deployments",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    request_body = PatchTenantDeploymentCommand,
    responses(
        (status = 200, description = "Tenant website deployment updated", body = ApiResponse<TenantDeployment>),
        (status = 400, description = "Invalid payload, reserved subdomain, or malformed hostname", body = ApiResponse<serde_json::Value>),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant or deployment not found", body = ApiResponse<serde_json::Value>),
        (status = 409, description = "Conflict: worker_name, default_domain, or custom_domain already claimed by another active tenant", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn patch_tenant_deployment(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
    Json(cmd): Json<PatchTenantDeploymentCommand>,
) -> Result<impl IntoResponse, AppError> {
    require_platform_admin(&ctx)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    let deployment = tenant_deployment_use_cases::patch_tenant_deployment(
        state.deployment_repo.as_ref(),
        tenant_id,
        cmd,
    )
    .await?;
    Ok(Json(ApiResponse::ok(deployment)))
}

/// Soft-deletes the active website deployment metadata for a target tenant (`platform:admin` only).
#[utoipa::path(
    delete,
    path = "/v1/tenants/{id}/deployment",
    tag = "Tenant Deployments",
    params(("id" = Uuid, Path, description = "Target tenant unique identifier")),
    responses(
        (status = 204, description = "Tenant website deployment soft-deleted"),
        (status = 401, description = "Unauthorized", body = ApiResponse<serde_json::Value>),
        (status = 403, description = "Forbidden: requires platform:admin", body = ApiResponse<serde_json::Value>),
        (status = 404, description = "Tenant or deployment not found", body = ApiResponse<serde_json::Value>)
    )
)]
pub async fn delete_tenant_deployment(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(tenant_id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    require_platform_admin(&ctx)?;
    ensure_target_tenant_exists(&state, tenant_id).await?;
    tenant_deployment_use_cases::delete_tenant_deployment(
        state.deployment_repo.as_ref(),
        tenant_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::models::{
        validate_domain_hostname, validate_site_theme, validate_template_id, validate_worker_name,
        CustomDomainStatus, DeploymentMode, ProvisioningStatus, RuntimeMode, SiteTier,
        RESERVED_SUBDOMAINS, RESERVED_SUBDOMAIN_PREFIXES,
    };
    use crate::domain::repositories::{
        PatchTenantDeploymentData, TenantDeploymentRepository, UpsertTenantDeploymentData,
    };
    use crate::infrastructure::repositories::sqlx_tenant_deployment_repository::map_unique_violation_constraint;
    use async_trait::async_trait;
    use chrono::Utc;
    use ikeda_core::tenant::AuthSource;
    use std::sync::Mutex;

    fn make_ctx(scopes: &[&str]) -> TenantContext {
        TenantContext {
            tenant_id: Uuid::new_v4(),
            user_id: Some(Uuid::new_v4()),
            scopes: scopes.iter().map(|s| s.to_string()).collect(),
            auth_source: AuthSource::Jwt,
            enabled_features: None,
        }
    }

    struct InMemoryDeploymentRepo {
        records: Mutex<Vec<TenantDeployment>>,
    }

    impl InMemoryDeploymentRepo {
        fn new() -> Self {
            Self {
                records: Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait]
    impl TenantDeploymentRepository for InMemoryDeploymentRepo {
        async fn find_by_tenant(
            &self,
            tenant_id: Uuid,
        ) -> Result<Option<TenantDeployment>, AppError> {
            let guard = self.records.lock().unwrap();
            Ok(guard
                .iter()
                .find(|r| r.tenant_id == tenant_id && r.deleted_at.is_none())
                .cloned())
        }

        async fn upsert(
            &self,
            data: UpsertTenantDeploymentData,
        ) -> Result<TenantDeployment, AppError> {
            let mut guard = self.records.lock().unwrap();
            // Simulate partial unique indexes across active tenants
            for other in guard
                .iter()
                .filter(|r| r.deleted_at.is_none() && r.tenant_id != data.tenant_id)
            {
                if other.worker_name == data.worker_name {
                    return Err(map_unique_violation_constraint(Some(
                        "uq_tenant_deployments_worker_name_active",
                    )));
                }
                if other.default_domain == data.default_domain {
                    return Err(map_unique_violation_constraint(Some(
                        "uq_tenant_deployments_default_domain_active",
                    )));
                }
                if data.custom_domain.is_some() && other.custom_domain == data.custom_domain {
                    return Err(map_unique_violation_constraint(Some(
                        "uq_tenant_deployments_custom_domain_active",
                    )));
                }
            }

            let now = Utc::now();
            if let Some(existing) = guard
                .iter_mut()
                .find(|r| r.tenant_id == data.tenant_id && r.deleted_at.is_none())
            {
                existing.deployment_mode = data.deployment_mode;
                existing.template_id = data.template_id;
                existing.site_tier = data.site_tier;
                existing.runtime_mode = data.runtime_mode;
                existing.worker_name = data.worker_name;
                existing.site_theme = data.site_theme;
                existing.default_domain = data.default_domain;
                existing.custom_domain = data.custom_domain;
                existing.custom_domain_status = data.custom_domain_status;
                existing.custom_hostname_id = data.custom_hostname_id;
                existing.custom_domain_verification = data.custom_domain_verification;
                existing.cloudflare_trigger_uuid = data.cloudflare_trigger_uuid;
                existing.provisioned_api_key_id = data.provisioned_api_key_id;
                existing.provisioning_status = data.provisioning_status;
                existing.last_provisioned_at = data.last_provisioned_at;
                existing.last_error = data.last_error;
                existing.metadata = data.metadata;
                existing.updated_at = now;
                return Ok(existing.clone());
            }

            let record = TenantDeployment {
                id: Uuid::new_v4(),
                tenant_id: data.tenant_id,
                deployment_mode: data.deployment_mode,
                template_id: data.template_id,
                site_tier: data.site_tier,
                runtime_mode: data.runtime_mode,
                worker_name: data.worker_name,
                site_theme: data.site_theme,
                default_domain: data.default_domain,
                custom_domain: data.custom_domain,
                custom_domain_status: data.custom_domain_status,
                custom_hostname_id: data.custom_hostname_id,
                custom_domain_verification: data.custom_domain_verification,
                cloudflare_trigger_uuid: data.cloudflare_trigger_uuid,
                provisioned_api_key_id: data.provisioned_api_key_id,
                provisioning_status: data.provisioning_status,
                last_provisioned_at: data.last_provisioned_at,
                last_error: data.last_error,
                metadata: data.metadata,
                created_at: now,
                updated_at: now,
                deleted_at: None,
            };
            guard.push(record.clone());
            Ok(record)
        }

        async fn patch(
            &self,
            tenant_id: Uuid,
            data: PatchTenantDeploymentData,
        ) -> Result<Option<TenantDeployment>, AppError> {
            let mut guard = self.records.lock().unwrap();
            let Some(existing) = guard
                .iter_mut()
                .find(|r| r.tenant_id == tenant_id && r.deleted_at.is_none())
            else {
                return Ok(None);
            };
            if let Some(v) = data.deployment_mode {
                existing.deployment_mode = v;
            }
            if let Some(v) = data.template_id {
                existing.template_id = v;
            }
            if let Some(v) = data.site_tier {
                existing.site_tier = v;
            }
            if let Some(v) = data.runtime_mode {
                existing.runtime_mode = v;
            }
            if let Some(v) = data.worker_name {
                existing.worker_name = v;
            }
            if let Some(v) = data.site_theme {
                existing.site_theme = v;
            }
            if let Some(v) = data.default_domain {
                existing.default_domain = v;
            }
            if let Some(v) = data.custom_domain {
                existing.custom_domain = v;
            }
            if let Some(v) = data.custom_domain_status {
                existing.custom_domain_status = v;
            }
            if let Some(v) = data.custom_hostname_id {
                existing.custom_hostname_id = v;
            }
            if let Some(v) = data.custom_domain_verification {
                existing.custom_domain_verification = v;
            }
            if let Some(v) = data.cloudflare_trigger_uuid {
                existing.cloudflare_trigger_uuid = v;
            }
            if let Some(v) = data.provisioned_api_key_id {
                existing.provisioned_api_key_id = v;
            }
            if let Some(v) = data.provisioning_status {
                existing.provisioning_status = v;
            }
            if let Some(v) = data.last_provisioned_at {
                existing.last_provisioned_at = v;
            }
            if let Some(v) = data.last_error {
                existing.last_error = v;
            }
            if let Some(v) = data.metadata {
                existing.metadata = v;
            }
            existing.updated_at = Utc::now();
            Ok(Some(existing.clone()))
        }

        async fn soft_delete(&self, tenant_id: Uuid) -> Result<bool, AppError> {
            let mut guard = self.records.lock().unwrap();
            if let Some(existing) = guard
                .iter_mut()
                .find(|r| r.tenant_id == tenant_id && r.deleted_at.is_none())
            {
                existing.deleted_at = Some(Utc::now());
                existing.provisioning_status = ProvisioningStatus::Deprovisioned;
                return Ok(true);
            }
            Ok(false)
        }
    }

    #[test]
    fn rbac_rejects_non_platform_admin_roles() {
        assert!(require_platform_admin(&make_ctx(&["platform:admin"])).is_ok());

        for denied in [
            &["tenant:admin"][..],
            &["tenant:member"][..],
            &["content:sections:publish"][..],
            &["identity:write"][..],
            &[][..],
        ] {
            let err = require_platform_admin(&make_ctx(denied)).unwrap_err();
            assert!(
                matches!(err, AppError::Forbidden(_)),
                "Expected 403 Forbidden for scopes {denied:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn worker_name_rejects_reserved_and_malformed_values() {
        assert_eq!(
            validate_worker_name("anami-studio").unwrap(),
            "anami-studio"
        );
        assert_eq!(
            validate_worker_name("  Kropy-Site-01 ").unwrap(),
            "kropy-site-01"
        );
        assert_eq!(validate_worker_name("a").unwrap(), "a");

        for reserved in RESERVED_SUBDOMAINS {
            let err = validate_worker_name(reserved).unwrap_err();
            assert!(
                matches!(err, AppError::BadRequest(_)),
                "Expected reserved worker_name '{reserved}' to be rejected"
            );
        }

        for prefix in RESERVED_SUBDOMAIN_PREFIXES {
            let candidate = format!("{prefix}tenant-demo");
            let err = validate_worker_name(&candidate).unwrap_err();
            assert!(
                matches!(err, AppError::BadRequest(_)),
                "Expected reserved-prefix worker_name '{candidate}' to be rejected"
            );
        }

        assert!(matches!(
            validate_worker_name("kropy-platform"),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            validate_domain_hostname("kropy-platform.ikedadev.com", "default_domain", true),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            validate_domain_hostname("platform-demo.ikedadev.com", "default_domain", true),
            Err(AppError::BadRequest(_))
        ));

        for invalid in [
            "",
            "-leading",
            "trailing-",
            "has_underscore",
            "has.dot",
            "has space",
            &"a".repeat(64),
        ] {
            assert!(
                matches!(validate_worker_name(invalid), Err(AppError::BadRequest(_))),
                "Expected malformed worker_name '{invalid}' to be rejected"
            );
        }
    }

    #[test]
    fn domain_hostname_validation_and_reserved_subdomains() {
        assert_eq!(
            validate_domain_hostname("anami.ikedadev.com", "default_domain", true).unwrap(),
            "anami.ikedadev.com"
        );
        // Custom domains owned by the client may legitimately start with `www.`
        assert_eq!(
            validate_domain_hostname("www.anami-masoterapia.cl", "custom_domain", false).unwrap(),
            "www.anami-masoterapia.cl"
        );

        for reserved in RESERVED_SUBDOMAINS {
            let candidate = format!("{reserved}.ikedadev.com");
            assert!(
                matches!(
                    validate_domain_hostname(&candidate, "default_domain", true),
                    Err(AppError::BadRequest(_))
                ),
                "Expected reserved default_domain '{candidate}' to be rejected"
            );
        }

        for invalid in [
            "",
            "localhost",
            "https://anami.ikedadev.com",
            "anami.ikedadev.com/path",
            "anami.ikedadev.com:443",
            ".anami.ikedadev.com",
            "anami..ikedadev.com",
            "127.0.0.1",
            "bad_label.ikedadev.com",
        ] {
            assert!(
                matches!(
                    validate_domain_hostname(invalid, "default_domain", true),
                    Err(AppError::BadRequest(_))
                ),
                "Expected invalid hostname '{invalid}' to be rejected"
            );
        }
    }

    #[test]
    fn template_id_and_site_theme_validators() {
        assert_eq!(
            validate_template_id("services-meadow").unwrap(),
            "services-meadow"
        );
        assert_eq!(validate_site_theme("botanical_v2").unwrap(), "botanical_v2");
        assert!(validate_template_id("").is_err());
        assert!(validate_template_id("../etc/passwd").is_err());
        assert!(validate_site_theme("-bad").is_err());
    }

    #[test]
    fn unique_constraint_mapping_returns_conflict_409() {
        for (constraint, expected_substr) in [
            ("uq_tenant_deployments_worker_name_active", "worker_name"),
            (
                "uq_tenant_deployments_default_domain_active",
                "default_domain",
            ),
            (
                "uq_tenant_deployments_custom_domain_active",
                "custom_domain",
            ),
            ("uq_tenant_deployments_tenant_active", "active deployment"),
        ] {
            let err = map_unique_violation_constraint(Some(constraint));
            match err {
                AppError::Conflict(msg) => assert!(
                    msg.contains(expected_substr),
                    "Expected '{expected_substr}' in '{msg}'"
                ),
                other => panic!("Expected AppError::Conflict, got {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn upsert_patch_delete_and_anti_hijack_conflict_flow() {
        let repo = InMemoryDeploymentRepo::new();
        let tenant_a = Uuid::new_v4();
        let tenant_b = Uuid::new_v4();

        let created = tenant_deployment_use_cases::upsert_tenant_deployment(
            &repo,
            tenant_a,
            UpsertTenantDeploymentCommand {
                deployment_mode: DeploymentMode::DedicatedWorker,
                template_id: "services-meadow".to_string(),
                site_tier: SiteTier::Template,
                runtime_mode: RuntimeMode::StaticOnly,
                worker_name: "anami-site".to_string(),
                site_theme: Some("meadow".to_string()),
                default_domain: "anami.ikedadev.com".to_string(),
                custom_domain: None,
                custom_domain_status: None,
                custom_hostname_id: None,
                custom_domain_verification: None,
                cloudflare_trigger_uuid: None,
                provisioned_api_key_id: None,
                provisioning_status: Some(ProvisioningStatus::Provisioning),
                last_provisioned_at: None,
                last_error: None,
                metadata: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(created.tenant_id, tenant_a);
        assert_eq!(
            created.provisioning_status,
            ProvisioningStatus::Provisioning
        );
        assert_eq!(created.custom_domain_status, CustomDomainStatus::None);

        // Tenant B trying to hijack Tenant A's worker_name must fail with 409 Conflict
        let hijack_err = tenant_deployment_use_cases::upsert_tenant_deployment(
            &repo,
            tenant_b,
            UpsertTenantDeploymentCommand {
                deployment_mode: DeploymentMode::DedicatedWorker,
                template_id: "services-meadow".to_string(),
                site_tier: SiteTier::Template,
                runtime_mode: RuntimeMode::StaticOnly,
                worker_name: "anami-site".to_string(),
                site_theme: None,
                default_domain: "otro.ikedadev.com".to_string(),
                custom_domain: None,
                custom_domain_status: None,
                custom_hostname_id: None,
                custom_domain_verification: None,
                cloudflare_trigger_uuid: None,
                provisioned_api_key_id: None,
                provisioning_status: None,
                last_provisioned_at: None,
                last_error: None,
                metadata: None,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(hijack_err, AppError::Conflict(_)));

        // Patch Tenant A to ACTIVE, set custom domain, and clear last_error
        let patched = tenant_deployment_use_cases::patch_tenant_deployment(
            &repo,
            tenant_a,
            PatchTenantDeploymentCommand {
                provisioning_status: Some(ProvisioningStatus::Active),
                custom_domain: Some(Some("www.anami.cl".to_string())),
                custom_domain_status: Some(CustomDomainStatus::PendingDns),
                last_error: Some(None),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(patched.provisioning_status, ProvisioningStatus::Active);
        assert_eq!(patched.custom_domain.as_deref(), Some("www.anami.cl"));
        assert_eq!(patched.custom_domain_status, CustomDomainStatus::PendingDns);

        // Soft delete Tenant A deployment
        tenant_deployment_use_cases::delete_tenant_deployment(&repo, tenant_a)
            .await
            .unwrap();
        assert!(matches!(
            tenant_deployment_use_cases::get_tenant_deployment(&repo, tenant_a).await,
            Err(AppError::NotFound(_))
        ));
    }
}
