use crate::domain::models::CatalogWebhook;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use ikeda_core::webhooks::WebhookTriggerMode;
use uuid::Uuid;

/// Atomic decision returned by `CatalogWebhookRepository::claim_or_defer_scheduled_flush`.
#[derive(Debug, Clone)]
pub enum ScheduledFlushDecision {
    /// Window elapsed (or remaining <= 5s / max_wait reached): batch claimed and ready to deliver.
    Claimed {
        webhook: CatalogWebhook,
        flushed_changes: i32,
    },
    /// Additional changes arrived within the window: caller must schedule a single deferred QStash flush.
    Defer {
        delay_seconds: u64,
        scheduled_for: DateTime<Utc>,
    },
    /// A deferred schedule already covers `target_flush_at` (duplicate/retry callback no-op).
    AlreadyDeferred,
    /// No pending changes remain (already flushed manually or by an earlier callback).
    AlreadyFlushed,
}

#[derive(Debug, Clone)]
pub struct CreateCatalogWebhookData {
    pub tenant_id: Uuid,
    pub name: String,
    pub target_url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub trigger_mode: WebhookTriggerMode,
    pub cooldown_seconds: i32,
}

#[derive(Debug, Clone)]
pub struct UpdateCatalogWebhookData {
    pub name: Option<String>,
    pub target_url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub trigger_mode: Option<WebhookTriggerMode>,
    pub cooldown_seconds: Option<i32>,
}

#[async_trait]
pub trait CatalogWebhookRepository: Send + Sync {
    async fn create(&self, data: CreateCatalogWebhookData) -> Result<CatalogWebhook, AppError>;
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<CatalogWebhook>, AppError>;
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<CatalogWebhook>, AppError>;
    async fn find_active_for_event(
        &self,
        tenant_id: Uuid,
        event_name: &str,
    ) -> Result<Vec<CatalogWebhook>, AppError>;
    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateCatalogWebhookData,
    ) -> Result<CatalogWebhook, AppError>;
    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
    ) -> Result<(), AppError>;
    async fn mark_pending(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError>;
    async fn claim_or_defer_scheduled_flush(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<ScheduledFlushDecision, AppError>;
    async fn clear_scheduled_for(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        expected_scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<(), AppError>;
    async fn claim_pending_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(CatalogWebhook, i32)>, AppError>;
    async fn claim_all_pending(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<(CatalogWebhook, i32)>, AppError>;
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError>;
}
