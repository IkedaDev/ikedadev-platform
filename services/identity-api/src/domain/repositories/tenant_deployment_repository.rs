use crate::domain::models::{
    CustomDomainStatus, DeploymentMode, ProvisioningStatus, RuntimeMode, SiteTier, TenantDeployment,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Parameters for idempotent `PUT /v1/tenants/{id}/deployment`.
#[derive(Debug, Clone)]
pub struct UpsertTenantDeploymentData {
    pub tenant_id: Uuid,
    pub deployment_mode: DeploymentMode,
    pub template_id: String,
    pub site_tier: SiteTier,
    pub runtime_mode: RuntimeMode,
    pub worker_name: String,
    pub site_theme: String,
    pub default_domain: String,
    pub custom_domain: Option<String>,
    pub custom_domain_status: CustomDomainStatus,
    pub custom_hostname_id: Option<String>,
    pub custom_domain_verification: Option<serde_json::Value>,
    pub cloudflare_trigger_uuid: Option<String>,
    pub provisioned_api_key_id: Option<Uuid>,
    pub provisioning_status: ProvisioningStatus,
    pub last_provisioned_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub metadata: serde_json::Value,
}

/// Parameters for partial `PATCH /v1/tenants/{id}/deployment`.
#[derive(Debug, Clone, Default)]
pub struct PatchTenantDeploymentData {
    pub deployment_mode: Option<DeploymentMode>,
    pub template_id: Option<String>,
    pub site_tier: Option<SiteTier>,
    pub runtime_mode: Option<RuntimeMode>,
    pub worker_name: Option<String>,
    pub site_theme: Option<String>,
    pub default_domain: Option<String>,
    pub custom_domain: Option<Option<String>>,
    pub custom_domain_status: Option<CustomDomainStatus>,
    pub custom_hostname_id: Option<Option<String>>,
    pub custom_domain_verification: Option<Option<serde_json::Value>>,
    pub cloudflare_trigger_uuid: Option<Option<String>>,
    pub provisioned_api_key_id: Option<Option<Uuid>>,
    pub provisioning_status: Option<ProvisioningStatus>,
    pub last_provisioned_at: Option<Option<DateTime<Utc>>>,
    pub last_error: Option<Option<String>>,
    pub metadata: Option<serde_json::Value>,
}

/// Repository port for tenant website deployments (strictly RLS-scoped to `tenant_id`).
#[async_trait]
pub trait TenantDeploymentRepository: Send + Sync {
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Option<TenantDeployment>, AppError>;

    async fn upsert(&self, data: UpsertTenantDeploymentData) -> Result<TenantDeployment, AppError>;

    async fn patch(
        &self,
        tenant_id: Uuid,
        data: PatchTenantDeploymentData,
    ) -> Result<Option<TenantDeployment>, AppError>;

    async fn soft_delete(&self, tenant_id: Uuid) -> Result<bool, AppError>;
}

/// No-op fallback implementation used by unit tests that do not exercise deployments.
pub struct NoopTenantDeploymentRepository;

#[async_trait]
impl TenantDeploymentRepository for NoopTenantDeploymentRepository {
    async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Option<TenantDeployment>, AppError> {
        Ok(None)
    }

    async fn upsert(
        &self,
        _data: UpsertTenantDeploymentData,
    ) -> Result<TenantDeployment, AppError> {
        Err(AppError::InternalServerError(
            "TenantDeploymentRepository not configured".to_string(),
        ))
    }

    async fn patch(
        &self,
        _tenant_id: Uuid,
        _data: PatchTenantDeploymentData,
    ) -> Result<Option<TenantDeployment>, AppError> {
        Ok(None)
    }

    async fn soft_delete(&self, _tenant_id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
}
