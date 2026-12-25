use crate::domain::models::{
    BillingSummary, GatewayEnvironment, GatewayProvider, GatewayWebhookEvent, IdempotencyRecord,
    Invoice, InvoiceStatus, PaymentGatewayConfig, PaymentRefund, PaymentTransaction,
    PaymentTransactionStatus, PlatformBillingMode, PlatformBillingWebhook, PlatformSubscription,
    PlatformSubscriptionStatus, ResolvedWebhookContext, Subscription, SubscriptionPlan,
    SubscriptionStatus, WebhookProcessingStatus,
};

/// Input to update an existing `payment_transactions` row atomically during settlement.
#[derive(Debug, Clone)]
pub struct UpdatePaymentTxSettlement {
    pub tx_id: Uuid,
    pub external_payment_id: Option<String>,
    pub status: PaymentTransactionStatus,
    pub payment_method_type: Option<String>,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub raw_payload: serde_json::Value,
    pub processed_at: Option<DateTime<Utc>>,
}

/// Outcome of an atomic (`SELECT ... FOR UPDATE`) invoice payment settlement.
#[derive(Debug, Clone)]
pub struct AtomicPaymentSettlementResult {
    pub invoice: Invoice,
    pub transaction: PaymentTransaction,
    pub overpayment_amount: i64,
    pub became_paid: bool,
}
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use uuid::Uuid;

#[async_trait]
pub trait GatewayConfigRepository: Send + Sync {
    async fn create(
        &self,
        tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError>;

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PaymentGatewayConfig>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentGatewayConfig>, AppError>;

    async fn find_active_for_provider(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        environment: Option<GatewayEnvironment>,
    ) -> Result<Option<PaymentGatewayConfig>, AppError>;

    async fn find_default(&self, tenant_id: Uuid)
        -> Result<Option<PaymentGatewayConfig>, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError>;

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;
}

#[async_trait]
pub trait PlanRepository: Send + Sync {
    async fn create(
        &self,
        tenant_id: Uuid,
        plan: &SubscriptionPlan,
    ) -> Result<SubscriptionPlan, AppError>;

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<SubscriptionPlan>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<SubscriptionPlan>, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        plan: &SubscriptionPlan,
    ) -> Result<SubscriptionPlan, AppError>;

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;
}

#[async_trait]
pub trait SubscriptionRepository: Send + Sync {
    async fn create(
        &self,
        tenant_id: Uuid,
        subscription: &Subscription,
    ) -> Result<Subscription, AppError>;

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid)
        -> Result<Option<Subscription>, AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Subscription>, u64), AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        subscription: &Subscription,
    ) -> Result<Subscription, AppError>;

    async fn find_due_for_processing(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError>;

    async fn find_expiring_soon(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
        cutoff: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError>;

    async fn update_status_from_payment(
        &self,
        tenant_id: Uuid,
        subscription_id: Uuid,
        new_status: SubscriptionStatus,
        period_start: Option<DateTime<Utc>>,
        period_end: Option<DateTime<Utc>>,
    ) -> Result<Option<Subscription>, AppError>;
}

#[async_trait]
pub trait PlatformSubscriptionRepository: Send + Sync {
    async fn create(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError>;

    async fn find_current(&self, tenant_id: Uuid)
        -> Result<Option<PlatformSubscription>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PlatformSubscription>, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError>;

    #[allow(clippy::too_many_arguments)]
    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: PlatformSubscriptionStatus,
    ) -> Result<Option<PlatformSubscription>, AppError>;

    async fn activate_and_extend_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        new_period_end: DateTime<Utc>,
    ) -> Result<Option<PlatformSubscription>, AppError>;

    #[allow(clippy::too_many_arguments)]
    async fn update_recurring_state(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        gateway_provider: GatewayProvider,
        billing_mode: PlatformBillingMode,
        external_subscription_id: Option<&str>,
        external_subscription_status: Option<&str>,
        next_status: Option<PlatformSubscriptionStatus>,
        clear_grace_period: bool,
    ) -> Result<Option<PlatformSubscription>, AppError>;

    async fn mark_past_due_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        grace_period_ends_at: DateTime<Utc>,
        external_subscription_status: Option<&str>,
    ) -> Result<Option<PlatformSubscription>, AppError>;

    async fn list_all(&self) -> Result<Vec<PlatformSubscription>, AppError>;
}

#[async_trait]
pub trait InvoiceRepository: Send + Sync {
    async fn create(&self, tenant_id: Uuid, invoice: &Invoice) -> Result<Invoice, AppError>;

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Invoice>, AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Invoice>, u64), AppError>;

    async fn list_platform_subscription_invoices(
        &self,
        collector_tenant_id: Uuid,
        platform_subscription_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<Invoice>, AppError>;

    #[allow(clippy::too_many_arguments)]
    async fn update_status(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        status: InvoiceStatus,
        amount_paid: i64,
        amount_refunded: i64,
        paid_at: Option<DateTime<Utc>>,
        voided_at: Option<DateTime<Utc>>,
    ) -> Result<Invoice, AppError>;

    async fn update_metadata(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        metadata: &serde_json::Value,
    ) -> Result<Invoice, AppError>;

    async fn record_payment_settlement(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        tx_to_insert: Option<&PaymentTransaction>,
        tx_to_update: Option<&UpdatePaymentTxSettlement>,
        allow_overpayment: bool,
    ) -> Result<AtomicPaymentSettlementResult, AppError>;

    async fn get_billing_summary(
        &self,
        tenant_id: Uuid,
        period: &str,
        period_start: DateTime<Utc>,
        period_end: DateTime<Utc>,
    ) -> Result<BillingSummary, AppError>;
}

#[async_trait]
pub trait PaymentRepository: Send + Sync {
    async fn create_transaction(
        &self,
        tenant_id: Uuid,
        tx: &PaymentTransaction,
    ) -> Result<PaymentTransaction, AppError>;

    async fn find_transaction_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError>;

    async fn find_latest_transaction_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError>;

    async fn find_transaction_by_external_id(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        external_payment_id: &str,
    ) -> Result<Option<PaymentTransaction>, AppError>;

    #[allow(clippy::too_many_arguments)]
    async fn update_transaction_status(
        &self,
        tenant_id: Uuid,
        tx_id: Uuid,
        external_payment_id: Option<&str>,
        status: PaymentTransactionStatus,
        payment_method_type: Option<&str>,
        failure_code: Option<&str>,
        failure_message: Option<&str>,
        raw_payload: &serde_json::Value,
        processed_at: Option<DateTime<Utc>>,
    ) -> Result<PaymentTransaction, AppError>;

    async fn create_refund(
        &self,
        tenant_id: Uuid,
        refund: &PaymentRefund,
    ) -> Result<PaymentRefund, AppError>;

    async fn sum_approved_refunds_for_tx(
        &self,
        tenant_id: Uuid,
        payment_transaction_id: Uuid,
    ) -> Result<i64, AppError>;

    async fn list_transactions_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Vec<PaymentTransaction>, AppError>;

    async fn sum_approved_refunds_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError>;

    async fn sum_approved_payments_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError>;
}

#[async_trait]
pub trait WebhookEventRepository: Send + Sync {
    async fn resolve_webhook_context(
        &self,
        invoice_id: Option<Uuid>,
        external_payment_id: Option<&str>,
        external_subscription_id: Option<&str>,
    ) -> Result<Option<ResolvedWebhookContext>, AppError>;

    /// Atomically attempts to insert a new `(provider, provider_event_id)` event.
    /// Returns `Ok(Some(event))` if newly inserted, or `Ok(None)` if it is a duplicate.
    async fn try_insert_event(
        &self,
        event: &GatewayWebhookEvent,
    ) -> Result<Option<GatewayWebhookEvent>, AppError>;

    async fn mark_event_status(
        &self,
        tenant_id: Option<Uuid>,
        event_id: Uuid,
        status: WebhookProcessingStatus,
        error_message: Option<&str>,
    ) -> Result<(), AppError>;
}

#[async_trait]
pub trait IdempotencyRepository: Send + Sync {
    async fn find(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<IdempotencyRecord>, AppError>;

    async fn save(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        request_hash: &str,
        response_status: i16,
        response_body: &serde_json::Value,
        expires_at: DateTime<Utc>,
    ) -> Result<(), AppError>;
}

#[async_trait]
pub trait PlatformBillingWebhookRepository: Send + Sync {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PlatformBillingWebhook>, AppError>;

    async fn list_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<PlatformBillingWebhook>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PlatformBillingWebhook>, AppError>;

    async fn create(
        &self,
        tenant_id: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError>;

    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
        error: Option<&str>,
    ) -> Result<(), AppError>;

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;
}
