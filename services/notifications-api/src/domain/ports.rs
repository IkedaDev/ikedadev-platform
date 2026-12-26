use super::models::{
    DeliveryStatus, EmailDelivery, EmailProviderConfig, EmailProviderType, EmailSendResult,
    EmailTemplate, NotificationScope, OutboundEmailMessage, ResolvedEmailProvider,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

/// Port for encrypting and decrypting provider credentials at rest.
pub trait SecretCipher: Send + Sync {
    fn encrypt(&self, plaintext: &str) -> Result<String, AppError>;
    fn decrypt(&self, ciphertext: &str) -> Result<String, AppError>;
}

/// Agnostic outbound email provider port (`Resend`, `Postmark`, `Smtp`, etc.).
#[async_trait]
pub trait EmailProviderPort: Send + Sync {
    fn provider_type(&self) -> EmailProviderType;

    async fn send(
        &self,
        provider_cfg: &ResolvedEmailProvider,
        message: &OutboundEmailMessage,
    ) -> Result<EmailSendResult, AppError>;
}

/// Registry mapping `EmailProviderType` to concrete `EmailProviderPort` adapters.
#[derive(Clone, Default)]
pub struct EmailProviderRegistry {
    providers: HashMap<EmailProviderType, Arc<dyn EmailProviderPort>>,
}

impl EmailProviderRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            providers: HashMap::new(),
        }
    }

    pub fn register(&mut self, adapter: Arc<dyn EmailProviderPort>) {
        self.providers.insert(adapter.provider_type(), adapter);
    }

    #[must_use]
    pub fn get(&self, provider: EmailProviderType) -> Option<Arc<dyn EmailProviderPort>> {
        self.providers.get(&provider).cloned()
    }
}

/// Repository for `email_provider_configs` (strict PostgreSQL RLS).
#[async_trait]
pub trait EmailProviderConfigRepository: Send + Sync {
    async fn find_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Option<EmailProviderConfig>, AppError>;

    async fn upsert(&self, config: &EmailProviderConfig) -> Result<EmailProviderConfig, AppError>;

    async fn delete_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<bool, AppError>;
}

/// Repository for `email_templates` (strict PostgreSQL RLS).
#[async_trait]
pub trait EmailTemplateRepository: Send + Sync {
    async fn list_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Vec<EmailTemplate>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailTemplate>, AppError>;

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        channel: &str,
        key: &str,
    ) -> Result<Option<EmailTemplate>, AppError>;

    async fn create(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError>;

    async fn update(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError>;

    async fn upsert_by_key(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError>;

    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<bool, AppError>;

    async fn soft_delete_by_key(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        channel: &str,
        key: &str,
    ) -> Result<bool, AppError>;
}

/// Repository for `email_deliveries` (strict PostgreSQL RLS).
#[async_trait]
pub trait EmailDeliveryRepository: Send + Sync {
    async fn create(&self, delivery: &EmailDelivery) -> Result<EmailDelivery, AppError>;

    async fn update_result(
        &self,
        tenant_id: Uuid,
        delivery_id: Uuid,
        status: DeliveryStatus,
        provider_message_id: Option<String>,
        error_message: Option<String>,
        sent_at: Option<DateTime<Utc>>,
    ) -> Result<EmailDelivery, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailDelivery>, AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        criteria: &Criteria,
    ) -> Result<(Vec<EmailDelivery>, i64), AppError>;
}

/// Repository for `notification_idempotency_keys` (strict PostgreSQL RLS).
#[async_trait]
pub trait IdempotencyRepository: Send + Sync {
    async fn find_delivery_id(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<Uuid>, AppError>;

    /// Atomically reserves `(tenant_id, idempotency_key)` for `delivery_id` before sending.
    /// Returns `Ok(true)` if reserved by this caller, or `Ok(false)` if already claimed.
    async fn try_reserve(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<bool, AppError>;

    /// Releases a previously reserved key if outbound delivery failed before acceptance.
    async fn release(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<(), AppError>;
}
