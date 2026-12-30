use crate::domain::models::{
    validate_domain_hostname, validate_site_theme, validate_template_id, validate_worker_name,
    CustomDomainStatus, DeploymentMode, ProvisioningStatus, RuntimeMode, SiteTier,
    TenantDeployment,
};
use crate::domain::repositories::{
    PatchTenantDeploymentData, TenantDeploymentRepository, UpsertTenantDeploymentData,
};
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Deserializes a JSON field into `Option<Option<T>>` so `PATCH` callers can distinguish
/// between an omitted field (`None`), an explicit `null` (`Some(None)`), and a value (`Some(Some(v))`).
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

fn validate_optional_short_id(
    raw: Option<String>,
    field_name: &str,
    max_len: usize,
) -> Result<Option<String>, AppError> {
    match raw {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > max_len {
                return Err(AppError::BadRequest(format!(
                    "{field_name} cannot exceed {max_len} characters"
                )));
            }
            Ok(Some(trimmed))
        }
    }
}

fn validate_metadata_object(value: serde_json::Value) -> Result<serde_json::Value, AppError> {
    if !value.is_object() {
        return Err(AppError::BadRequest(
            "metadata must be a JSON object".to_string(),
        ));
    }
    Ok(value)
}

/// Request payload for `PUT /v1/tenants/{id}/deployment` (idempotent upsert, `platform:admin` only).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertTenantDeploymentCommand {
    #[serde(default)]
    pub deployment_mode: DeploymentMode,
    pub template_id: String,
    #[serde(default)]
    pub site_tier: SiteTier,
    #[serde(default)]
    pub runtime_mode: RuntimeMode,
    pub worker_name: String,
    #[serde(default)]
    pub site_theme: Option<String>,
    pub default_domain: String,
    #[serde(default)]
    pub custom_domain: Option<String>,
    #[serde(default)]
    pub custom_domain_status: Option<CustomDomainStatus>,
    #[serde(default)]
    pub custom_hostname_id: Option<String>,
    #[serde(default)]
    pub custom_domain_verification: Option<serde_json::Value>,
    #[serde(default)]
    pub cloudflare_trigger_uuid: Option<String>,
    #[serde(default)]
    pub provisioned_api_key_id: Option<Uuid>,
    #[serde(default)]
    pub provisioning_status: Option<ProvisioningStatus>,
    #[serde(default)]
    pub last_provisioned_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

/// Request payload for `PATCH /v1/tenants/{id}/deployment` (partial update, `platform:admin` only).
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct PatchTenantDeploymentCommand {
    #[serde(default)]
    pub deployment_mode: Option<DeploymentMode>,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub site_tier: Option<SiteTier>,
    #[serde(default)]
    pub runtime_mode: Option<RuntimeMode>,
    #[serde(default)]
    pub worker_name: Option<String>,
    #[serde(default)]
    pub site_theme: Option<String>,
    #[serde(default)]
    pub default_domain: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>)]
    pub custom_domain: Option<Option<String>>,
    #[serde(default)]
    pub custom_domain_status: Option<CustomDomainStatus>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>)]
    pub custom_hostname_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<serde_json::Value>)]
    pub custom_domain_verification: Option<Option<serde_json::Value>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>)]
    pub cloudflare_trigger_uuid: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<Uuid>)]
    pub provisioned_api_key_id: Option<Option<Uuid>>,
    #[serde(default)]
    pub provisioning_status: Option<ProvisioningStatus>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<DateTime<Utc>>)]
    pub last_provisioned_at: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>)]
    pub last_error: Option<Option<String>>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

pub async fn get_tenant_deployment(
    repo: &dyn TenantDeploymentRepository,
    tenant_id: Uuid,
) -> Result<TenantDeployment, AppError> {
    repo.find_by_tenant(tenant_id).await?.ok_or_else(|| {
        AppError::NotFound(format!(
            "No active website deployment found for tenant '{tenant_id}'"
        ))
    })
}

pub async fn upsert_tenant_deployment(
    repo: &dyn TenantDeploymentRepository,
    tenant_id: Uuid,
    cmd: UpsertTenantDeploymentCommand,
) -> Result<TenantDeployment, AppError> {
    let template_id = validate_template_id(&cmd.template_id)?;
    let worker_name = validate_worker_name(&cmd.worker_name)?;
    let site_theme = match cmd.site_theme {
        Some(raw) => validate_site_theme(&raw)?,
        None => "default".to_string(),
    };
    let default_domain = validate_domain_hostname(&cmd.default_domain, "default_domain", true)?;
    let custom_domain = match cmd.custom_domain {
        Some(raw) if !raw.trim().is_empty() => {
            let domain = validate_domain_hostname(&raw, "custom_domain", false)?;
            if domain == default_domain {
                return Err(AppError::BadRequest(
                    "custom_domain cannot be identical to default_domain".to_string(),
                ));
            }
            Some(domain)
        }
        _ => None,
    };

    let custom_domain_status = match (custom_domain.as_ref(), cmd.custom_domain_status) {
        (None, Some(status)) if status != CustomDomainStatus::None => {
            return Err(AppError::BadRequest(
                "custom_domain_status must be NONE when custom_domain is not set".to_string(),
            ));
        }
        (None, _) => CustomDomainStatus::None,
        (Some(_), Some(status)) => status,
        (Some(_), None) => CustomDomainStatus::PendingDns,
    };

    let custom_hostname_id =
        validate_optional_short_id(cmd.custom_hostname_id, "custom_hostname_id", 128)?;
    let cloudflare_trigger_uuid =
        validate_optional_short_id(cmd.cloudflare_trigger_uuid, "cloudflare_trigger_uuid", 128)?;
    let last_error = cmd
        .last_error
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let metadata = match cmd.metadata {
        Some(v) => validate_metadata_object(v)?,
        None => serde_json::json!({}),
    };

    repo.upsert(UpsertTenantDeploymentData {
        tenant_id,
        deployment_mode: cmd.deployment_mode,
        template_id,
        site_tier: cmd.site_tier,
        runtime_mode: cmd.runtime_mode,
        worker_name,
        site_theme,
        default_domain,
        custom_domain,
        custom_domain_status,
        custom_hostname_id,
        custom_domain_verification: cmd.custom_domain_verification,
        cloudflare_trigger_uuid,
        provisioned_api_key_id: cmd.provisioned_api_key_id,
        provisioning_status: cmd
            .provisioning_status
            .unwrap_or(ProvisioningStatus::Pending),
        last_provisioned_at: cmd.last_provisioned_at,
        last_error,
        metadata,
    })
    .await
}

pub async fn patch_tenant_deployment(
    repo: &dyn TenantDeploymentRepository,
    tenant_id: Uuid,
    cmd: PatchTenantDeploymentCommand,
) -> Result<TenantDeployment, AppError> {
    let template_id = cmd
        .template_id
        .as_deref()
        .map(validate_template_id)
        .transpose()?;
    let worker_name = cmd
        .worker_name
        .as_deref()
        .map(validate_worker_name)
        .transpose()?;
    let site_theme = cmd
        .site_theme
        .as_deref()
        .map(validate_site_theme)
        .transpose()?;
    let default_domain = cmd
        .default_domain
        .as_deref()
        .map(|raw| validate_domain_hostname(raw, "default_domain", true))
        .transpose()?;
    let custom_domain = match cmd.custom_domain {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) if raw.trim().is_empty() => Some(None),
        Some(Some(raw)) => Some(Some(validate_domain_hostname(
            &raw,
            "custom_domain",
            false,
        )?)),
    };

    if let (Some(ref def_dom), Some(Some(ref cust_dom))) = (&default_domain, &custom_domain) {
        if def_dom == cust_dom {
            return Err(AppError::BadRequest(
                "custom_domain cannot be identical to default_domain".to_string(),
            ));
        }
    }

    let custom_domain_status = match (&custom_domain, cmd.custom_domain_status) {
        (Some(None), Some(status)) if status != CustomDomainStatus::None => {
            return Err(AppError::BadRequest(
                "custom_domain_status must be NONE when clearing custom_domain".to_string(),
            ));
        }
        (Some(None), None) => Some(CustomDomainStatus::None),
        (_, status) => status,
    };

    let custom_hostname_id = match cmd.custom_hostname_id {
        None => None,
        Some(inner) => Some(validate_optional_short_id(
            inner,
            "custom_hostname_id",
            128,
        )?),
    };
    let cloudflare_trigger_uuid = match cmd.cloudflare_trigger_uuid {
        None => None,
        Some(inner) => Some(validate_optional_short_id(
            inner,
            "cloudflare_trigger_uuid",
            128,
        )?),
    };
    let last_error = match cmd.last_error {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                Some(None)
            } else {
                Some(Some(trimmed))
            }
        }
    };
    let metadata = cmd.metadata.map(validate_metadata_object).transpose()?;

    repo.patch(
        tenant_id,
        PatchTenantDeploymentData {
            deployment_mode: cmd.deployment_mode,
            template_id,
            site_tier: cmd.site_tier,
            runtime_mode: cmd.runtime_mode,
            worker_name,
            site_theme,
            default_domain,
            custom_domain,
            custom_domain_status,
            custom_hostname_id,
            custom_domain_verification: cmd.custom_domain_verification,
            cloudflare_trigger_uuid,
            provisioned_api_key_id: cmd.provisioned_api_key_id,
            provisioning_status: cmd.provisioning_status,
            last_provisioned_at: cmd.last_provisioned_at,
            last_error,
            metadata,
        },
    )
    .await?
    .ok_or_else(|| {
        AppError::NotFound(format!(
            "No active website deployment found for tenant '{tenant_id}'"
        ))
    })
}

pub async fn delete_tenant_deployment(
    repo: &dyn TenantDeploymentRepository,
    tenant_id: Uuid,
) -> Result<(), AppError> {
    let deleted = repo.soft_delete(tenant_id).await?;
    if !deleted {
        return Err(AppError::NotFound(format!(
            "No active website deployment found for tenant '{tenant_id}'"
        )));
    }
    Ok(())
}
