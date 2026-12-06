use crate::domain::models::TenantWebhook;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use ikeda_core::webhooks::WebhookTriggerMode;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct CreateTenantWebhookData {
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub trigger_mode: WebhookTriggerMode,
    pub cooldown_seconds: i32,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateTenantWebhookData {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

/// Persistence port for tenant lifecycle Deploy Hooks (`tenant_webhooks`, RLS-scoped).
#[async_trait]
pub trait TenantWebhookRepository: Send + Sync {
    async fn create(&self, data: CreateTenantWebhookData) -> Result<TenantWebhook, AppError>;
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<TenantWebhook>, AppError>;
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<TenantWebhook>, AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateTenantWebhookData,
    ) -> Result<TenantWebhook, AppError>;
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;
    async fn find_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<TenantWebhook>, AppError>;
    /// Marks a webhook as having pending changes. Returns `Some((became_pending, cooldown_seconds))`
    /// where `became_pending` is `true` iff `pending_since` transitioned from `NULL` to `NOW()`.
    async fn mark_pending(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError>;
    async fn claim_pending_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(TenantWebhook, i32)>, AppError>;
    async fn claim_all_pending(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<(TenantWebhook, i32)>, AppError>;
    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
    ) -> Result<(), AppError>;
}

/// No-op repository used as default in isolated unit tests that do not exercise webhooks.
#[derive(Debug, Default)]
pub struct NoopTenantWebhookRepository;

#[async_trait]
impl TenantWebhookRepository for NoopTenantWebhookRepository {
    async fn create(&self, _data: CreateTenantWebhookData) -> Result<TenantWebhook, AppError> {
        Err(AppError::InternalServerError(
            "TenantWebhookRepository not configured".to_string(),
        ))
    }

    async fn list(&self, _tenant_id: Uuid) -> Result<Vec<TenantWebhook>, AppError> {
        Ok(Vec::new())
    }

    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<TenantWebhook>, AppError> {
        Ok(None)
    }

    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _data: UpdateTenantWebhookData,
    ) -> Result<TenantWebhook, AppError> {
        Err(AppError::InternalServerError(
            "TenantWebhookRepository not configured".to_string(),
        ))
    }

    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
        Ok(())
    }

    async fn find_active_for_event(
        &self,
        _tenant_id: Uuid,
        _event: &str,
    ) -> Result<Vec<TenantWebhook>, AppError> {
        Ok(Vec::new())
    }

    async fn mark_pending(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError> {
        Ok(None)
    }

    async fn claim_pending_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(TenantWebhook, i32)>, AppError> {
        Ok(None)
    }

    async fn claim_all_pending(
        &self,
        _tenant_id: Uuid,
    ) -> Result<Vec<(TenantWebhook, i32)>, AppError> {
        Ok(Vec::new())
    }

    async fn record_delivery(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _status_code: i16,
    ) -> Result<(), AppError> {
        Ok(())
    }
}
