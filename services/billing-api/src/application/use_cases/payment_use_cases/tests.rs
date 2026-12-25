use super::*;
use crate::domain::models::{
    BillingInterval, BillingSummary, CurrencyBillingSummary, GatewayEnvironment, GatewayProvider,
    GatewayWebhookEvent, IdempotencyRecord, Invoice, InvoiceStatus, PaymentGatewayConfig,
    PaymentRefund, PaymentSource, PaymentTransaction, PaymentTransactionStatus,
    PlatformBillingMode, PlatformBillingWebhook, PlatformSubscription, PlatformSubscriptionStatus,
    RefundStatus, ResolvedWebhookContext, Subscription, SubscriptionStatus,
    WebhookProcessingStatus,
};
use crate::domain::ports::{
    CheckoutSessionResult, CreateCheckoutRequest, CreateProviderSubscriptionRequest,
    GatewayCredentials, ParsedGatewayWebhook, PaymentGatewayPort, PaymentGatewayRegistry,
    ProviderAuthorizedPayment, ProviderPaymentStatus, ProviderRefundResult,
    ProviderSubscriptionResult, ProviderSubscriptionStatus, RefundPaymentRequest,
};
use crate::domain::repositories::{
    AtomicPaymentSettlementResult, GatewayConfigRepository, IdempotencyRepository,
    InvoiceRepository, PaymentRepository, PlatformBillingWebhookRepository,
    PlatformSubscriptionRepository, SubscriptionRepository, UpdatePaymentTxSettlement,
    WebhookEventRepository,
};
use crate::infrastructure::ManualGatewayAdapter;
use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use http::HeaderMap;
use ikeda_core::criteria::Criteria;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::AppError;
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct MemStore {
    gateways: Vec<PaymentGatewayConfig>,
    invoices: HashMap<(Uuid, Uuid), Invoice>,
    txs: HashMap<(Uuid, Uuid), PaymentTransaction>,
    refunds: Vec<PaymentRefund>,
    subscriptions: Vec<Subscription>,
    platform_subs: HashMap<(Uuid, Uuid), PlatformSubscription>,
    idempotency: HashMap<(Uuid, String), IdempotencyRecord>,
    webhook_events: HashMap<(GatewayProvider, String), GatewayWebhookEvent>,
    platform_webhooks: Vec<PlatformBillingWebhook>,
}

#[derive(Clone, Default)]
struct MemRepos {
    store: Arc<Mutex<MemStore>>,
}

#[async_trait]
impl GatewayConfigRepository for MemRepos {
    async fn create(
        &self,
        _tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError> {
        self.store.lock().unwrap().gateways.push(config.clone());
        Ok(config.clone())
    }
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PaymentGatewayConfig>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .gateways
            .iter()
            .filter(|g| g.tenant_id == tenant_id && g.deleted_at.is_none())
            .cloned()
            .collect())
    }
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .gateways
            .iter()
            .find(|g| g.tenant_id == tenant_id && g.id == id)
            .cloned())
    }
    async fn find_active_for_provider(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        environment: Option<GatewayEnvironment>,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .gateways
            .iter()
            .find(|g| {
                g.tenant_id == tenant_id
                    && g.provider == provider
                    && g.is_active
                    && environment.is_none_or(|e| g.environment == e)
            })
            .cloned())
    }
    async fn find_default(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<PaymentGatewayConfig>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .gateways
            .iter()
            .find(|g| g.tenant_id == tenant_id && g.is_active && g.is_default)
            .cloned())
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        config: &PaymentGatewayConfig,
    ) -> Result<PaymentGatewayConfig, AppError> {
        Ok(config.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(true)
    }
}

#[async_trait]
impl SubscriptionRepository for MemRepos {
    async fn create(&self, _t: Uuid, s: &Subscription) -> Result<Subscription, AppError> {
        Ok(s.clone())
    }
    async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<Subscription>, AppError> {
        Ok(None)
    }
    async fn search(&self, _t: Uuid, _c: &Criteria) -> Result<(Vec<Subscription>, u64), AppError> {
        Ok((vec![], 0))
    }
    async fn update(&self, _t: Uuid, s: &Subscription) -> Result<Subscription, AppError> {
        Ok(s.clone())
    }
    async fn find_due_for_processing(
        &self,
        _t: Uuid,
        _n: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError> {
        Ok(vec![])
    }
    async fn find_expiring_soon(
        &self,
        _t: Uuid,
        _n: DateTime<Utc>,
        _c: DateTime<Utc>,
    ) -> Result<Vec<Subscription>, AppError> {
        Ok(vec![])
    }
    async fn update_status_from_payment(
        &self,
        _t: Uuid,
        _id: Uuid,
        _st: SubscriptionStatus,
        _ps: Option<DateTime<Utc>>,
        _pe: Option<DateTime<Utc>>,
    ) -> Result<Option<Subscription>, AppError> {
        Ok(None)
    }
}

#[async_trait]
impl PlatformSubscriptionRepository for MemRepos {
    async fn create(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError> {
        self.store
            .lock()
            .unwrap()
            .platform_subs
            .insert((tenant_id, sub.id), sub.clone());
        Ok(sub.clone())
    }
    async fn find_current(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .platform_subs
            .iter()
            .find(|((tid, _), _)| *tid == tenant_id)
            .map(|(_, v)| v.clone()))
    }
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .platform_subs
            .get(&(tenant_id, id))
            .cloned())
    }
    async fn update(
        &self,
        tenant_id: Uuid,
        sub: &PlatformSubscription,
    ) -> Result<PlatformSubscription, AppError> {
        self.store
            .lock()
            .unwrap()
            .platform_subs
            .insert((tenant_id, sub.id), sub.clone());
        Ok(sub.clone())
    }
    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: PlatformSubscriptionStatus,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut guard = self.store.lock().unwrap();
        if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
            sub.status = status;
            return Ok(Some(sub.clone()));
        }
        Ok(None)
    }
    async fn activate_and_extend_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        new_period_end: DateTime<Utc>,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut guard = self.store.lock().unwrap();
        if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
            sub.status = PlatformSubscriptionStatus::Active;
            sub.current_period_end = new_period_end;
            sub.grace_period_ends_at = None;
            sub.updated_at = Utc::now();
            return Ok(Some(sub.clone()));
        }
        Ok(None)
    }
    async fn list_all(&self) -> Result<Vec<PlatformSubscription>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .platform_subs
            .values()
            .cloned()
            .collect())
    }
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
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut guard = self.store.lock().unwrap();
        if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
            sub.gateway_provider = gateway_provider;
            sub.billing_mode = billing_mode;
            if let Some(ext) = external_subscription_id {
                sub.external_subscription_id = Some(ext.to_string());
            }
            sub.external_subscription_status =
                external_subscription_status.map(ToString::to_string);
            if let Some(st) = next_status {
                sub.status = st;
            }
            if clear_grace_period {
                sub.grace_period_ends_at = None;
            }
            sub.updated_at = Utc::now();
            return Ok(Some(sub.clone()));
        }
        Ok(None)
    }
    async fn mark_past_due_from_payment(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        grace_period_ends_at: DateTime<Utc>,
        external_subscription_status: Option<&str>,
    ) -> Result<Option<PlatformSubscription>, AppError> {
        let mut guard = self.store.lock().unwrap();
        if let Some(sub) = guard.platform_subs.get_mut(&(tenant_id, id)) {
            sub.status = PlatformSubscriptionStatus::PastDue;
            if sub.grace_period_ends_at.is_none() {
                sub.grace_period_ends_at = Some(grace_period_ends_at);
            }
            if let Some(ext_st) = external_subscription_status {
                sub.external_subscription_status = Some(ext_st.to_string());
            }
            sub.updated_at = Utc::now();
            return Ok(Some(sub.clone()));
        }
        Ok(None)
    }
}

#[async_trait]
impl InvoiceRepository for MemRepos {
    async fn create(&self, tenant_id: Uuid, invoice: &Invoice) -> Result<Invoice, AppError> {
        self.store
            .lock()
            .unwrap()
            .invoices
            .insert((tenant_id, invoice.id), invoice.clone());
        Ok(invoice.clone())
    }
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Invoice>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .invoices
            .get(&(tenant_id, id))
            .cloned())
    }
    async fn search(&self, _t: Uuid, _c: &Criteria) -> Result<(Vec<Invoice>, u64), AppError> {
        Ok((vec![], 0))
    }
    async fn update_status(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        status: InvoiceStatus,
        amount_paid: i64,
        amount_refunded: i64,
        paid_at: Option<DateTime<Utc>>,
        voided_at: Option<DateTime<Utc>>,
    ) -> Result<Invoice, AppError> {
        let mut guard = self.store.lock().unwrap();
        let inv = guard
            .invoices
            .get_mut(&(tenant_id, invoice_id))
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;
        inv.status = status;
        inv.amount_paid = amount_paid;
        inv.amount_refunded = amount_refunded;
        inv.paid_at = paid_at;
        inv.voided_at = voided_at;
        Ok(inv.clone())
    }
    async fn update_metadata(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        metadata: &serde_json::Value,
    ) -> Result<Invoice, AppError> {
        let mut guard = self.store.lock().unwrap();
        let inv = guard
            .invoices
            .get_mut(&(tenant_id, invoice_id))
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;
        inv.metadata = metadata.clone();
        Ok(inv.clone())
    }
    async fn list_platform_subscription_invoices(
        &self,
        collector_tenant_id: Uuid,
        platform_subscription_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<Invoice>, AppError> {
        let mut list: Vec<Invoice> = self
            .store
            .lock()
            .unwrap()
            .invoices
            .values()
            .filter(|inv| {
                inv.tenant_id == collector_tenant_id
                    && inv.deleted_at.is_none()
                    && match platform_subscription_id {
                        Some(sid) => inv.platform_subscription_id == Some(sid),
                        None => inv.platform_subscription_id.is_some(),
                    }
            })
            .cloned()
            .collect();
        list.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        list.truncate(usize::try_from(limit.max(0)).unwrap_or(50));
        Ok(list)
    }

    async fn record_payment_settlement(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        tx_to_insert: Option<&PaymentTransaction>,
        tx_to_update: Option<&UpdatePaymentTxSettlement>,
        allow_overpayment: bool,
    ) -> Result<AtomicPaymentSettlementResult, AppError> {
        let mut guard = self.store.lock().unwrap();
        let inv = guard
            .invoices
            .get(&(tenant_id, invoice_id))
            .cloned()
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        let current_approved_sum: i64 = guard
            .txs
            .values()
            .filter(|t| {
                t.tenant_id == tenant_id
                    && t.invoice_id == invoice_id
                    && t.status == PaymentTransactionStatus::Approved
            })
            .map(|t| t.amount)
            .sum();
        let effective_paid_before = std::cmp::max(inv.amount_paid, current_approved_sum);
        let amount_due = (inv.total_amount - effective_paid_before).max(0);

        if !allow_overpayment {
            if !matches!(
                inv.status,
                InvoiceStatus::Open | InvoiceStatus::PartiallyPaid
            ) {
                return Err(AppError::Conflict(format!(
                    "Only OPEN or PARTIALLY_PAID invoices can initiate checkout (current status: {})",
                    inv.status.as_str()
                )));
            }
            if let Some(new_tx) = tx_to_insert {
                if new_tx.amount > amount_due {
                    return Err(AppError::Conflict(format!(
                        "Payment amount ({}) exceeds remaining invoice balance ({})",
                        new_tx.amount, amount_due
                    )));
                }
            }
        }

        let persisted_tx = if let Some(upd) = tx_to_update {
            let tx = guard
                .txs
                .get_mut(&(tenant_id, upd.tx_id))
                .ok_or_else(|| AppError::NotFound("Tx not found".to_string()))?;
            if let Some(ref ext) = upd.external_payment_id {
                tx.external_payment_id = Some(ext.clone());
            }
            tx.status = upd.status;
            if let Some(ref pm) = upd.payment_method_type {
                tx.payment_method_type = Some(pm.clone());
            }
            tx.failure_code = upd.failure_code.clone();
            tx.failure_message = upd.failure_message.clone();
            tx.raw_provider_payload = upd.raw_payload.clone();
            if upd.processed_at.is_some() {
                tx.processed_at = upd.processed_at;
            }
            tx.clone()
        } else if let Some(new_tx) = tx_to_insert {
            guard.txs.insert((tenant_id, new_tx.id), new_tx.clone());
            new_tx.clone()
        } else {
            return Err(AppError::InternalServerError(
                "Missing tx_to_insert or tx_to_update".to_string(),
            ));
        };

        let new_approved_sum: i64 = guard
            .txs
            .values()
            .filter(|t| {
                t.tenant_id == tenant_id
                    && t.invoice_id == invoice_id
                    && t.status == PaymentTransactionStatus::Approved
            })
            .map(|t| t.amount)
            .sum();

        let inv_mut = guard
            .invoices
            .get_mut(&(tenant_id, invoice_id))
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        let mut overpayment_amount = 0_i64;
        let mut became_paid = false;

        if persisted_tx.status == PaymentTransactionStatus::Approved {
            inv_mut.amount_paid = new_approved_sum;
            overpayment_amount = (new_approved_sum - inv_mut.total_amount).max(0);
            if let Some(obj) = inv_mut.metadata.as_object_mut() {
                obj.remove("checkout_url");
                obj.remove("checkout_amount");
                if overpayment_amount > 0 {
                    obj.insert(
                        "overpayment_amount".to_string(),
                        serde_json::Value::Number(serde_json::Number::from(overpayment_amount)),
                    );
                }
            }
            if matches!(
                inv_mut.status,
                InvoiceStatus::Open | InvoiceStatus::PartiallyPaid | InvoiceStatus::Paid
            ) {
                let resolved = InvoiceStatus::resolve_for_amounts(
                    inv_mut.status,
                    inv_mut.total_amount,
                    inv_mut.amount_paid,
                    inv_mut.amount_refunded,
                );
                if inv_mut.status.can_transition_to(resolved) {
                    if resolved == InvoiceStatus::Paid && inv_mut.status != InvoiceStatus::Paid {
                        became_paid = true;
                    }
                    inv_mut.status = resolved;
                    if resolved == InvoiceStatus::Paid && inv_mut.paid_at.is_none() {
                        inv_mut.paid_at = Some(Utc::now());
                    }
                }
            }
        } else if persisted_tx.status == PaymentTransactionStatus::Pending {
            if let Some(ref url) = persisted_tx.checkout_url {
                if let Some(obj) = inv_mut.metadata.as_object_mut() {
                    obj.insert(
                        "gateway_provider".to_string(),
                        serde_json::Value::String(
                            persisted_tx.gateway_provider.as_str().to_string(),
                        ),
                    );
                    obj.insert(
                        "checkout_url".to_string(),
                        serde_json::Value::String(url.clone()),
                    );
                    obj.insert(
                        "checkout_amount".to_string(),
                        serde_json::Value::Number(serde_json::Number::from(persisted_tx.amount)),
                    );
                }
            }
        }

        let updated_inv = inv_mut.clone();
        Ok(AtomicPaymentSettlementResult {
            invoice: updated_inv,
            transaction: persisted_tx,
            overpayment_amount,
            became_paid,
        })
    }

    async fn get_billing_summary(
        &self,
        tenant_id: Uuid,
        period: &str,
        period_start: DateTime<Utc>,
        period_end: DateTime<Utc>,
    ) -> Result<BillingSummary, AppError> {
        let guard = self.store.lock().unwrap();
        let now = Utc::now();
        let mut by_currency: std::collections::BTreeMap<String, CurrencyBillingSummary> =
            std::collections::BTreeMap::new();

        for inv in guard.invoices.values().filter(|i| {
            i.tenant_id == tenant_id
                && i.platform_subscription_id.is_none()
                && i.deleted_at.is_none()
        }) {
            let entry =
                by_currency
                    .entry(inv.currency.clone())
                    .or_insert_with(|| CurrencyBillingSummary {
                        currency: inv.currency.clone(),
                        minor_unit_decimals: inv.minor_unit_decimals,
                        collected_in_period: 0,
                        pending_amount: 0,
                        overdue_amount: 0,
                        open_invoices_count: 0,
                        partially_paid_invoices_count: 0,
                        paid_invoices_count: 0,
                        overdue_invoices_count: 0,
                        active_subscriptions_count: 0,
                        past_due_subscriptions_count: 0,
                    });
            let due = inv.amount_due();
            match inv.status {
                InvoiceStatus::Open => {
                    entry.open_invoices_count += 1;
                    entry.pending_amount += due;
                    if inv.due_at.is_some_and(|d| d < now) {
                        entry.overdue_invoices_count += 1;
                        entry.overdue_amount += due;
                    }
                }
                InvoiceStatus::PartiallyPaid => {
                    entry.partially_paid_invoices_count += 1;
                    entry.pending_amount += due;
                    if inv.due_at.is_some_and(|d| d < now) {
                        entry.overdue_invoices_count += 1;
                        entry.overdue_amount += due;
                    }
                }
                InvoiceStatus::Paid => {
                    entry.paid_invoices_count += 1;
                }
                _ => {}
            }
        }

        for tx in guard
            .txs
            .values()
            .filter(|t| t.tenant_id == tenant_id && t.status == PaymentTransactionStatus::Approved)
        {
            let Some(inv) = guard.invoices.get(&(tenant_id, tx.invoice_id)) else {
                continue;
            };
            if inv.platform_subscription_id.is_some() || inv.deleted_at.is_some() {
                continue;
            }
            let ts = tx.processed_at.unwrap_or(tx.created_at);
            if ts >= period_start && ts < period_end {
                let entry = by_currency.entry(tx.currency.clone()).or_insert_with(|| {
                    CurrencyBillingSummary {
                        currency: tx.currency.clone(),
                        minor_unit_decimals: tx.minor_unit_decimals,
                        collected_in_period: 0,
                        pending_amount: 0,
                        overdue_amount: 0,
                        open_invoices_count: 0,
                        partially_paid_invoices_count: 0,
                        paid_invoices_count: 0,
                        overdue_invoices_count: 0,
                        active_subscriptions_count: 0,
                        past_due_subscriptions_count: 0,
                    }
                });
                entry.collected_in_period += tx.amount;
            }
        }

        for sub in guard
            .subscriptions
            .iter()
            .filter(|s| s.tenant_id == tenant_id && s.deleted_at.is_none())
        {
            let entry =
                by_currency
                    .entry(sub.currency.clone())
                    .or_insert_with(|| CurrencyBillingSummary {
                        currency: sub.currency.clone(),
                        minor_unit_decimals: sub.minor_unit_decimals,
                        collected_in_period: 0,
                        pending_amount: 0,
                        overdue_amount: 0,
                        open_invoices_count: 0,
                        partially_paid_invoices_count: 0,
                        paid_invoices_count: 0,
                        overdue_invoices_count: 0,
                        active_subscriptions_count: 0,
                        past_due_subscriptions_count: 0,
                    });
            if matches!(
                sub.status,
                SubscriptionStatus::Active | SubscriptionStatus::Trialing
            ) {
                entry.active_subscriptions_count += 1;
            } else if sub.status == SubscriptionStatus::PastDue {
                entry.past_due_subscriptions_count += 1;
            }
        }

        Ok(BillingSummary {
            period: period.to_string(),
            period_start,
            period_end,
            currencies: by_currency.into_values().collect(),
        })
    }
}

#[async_trait]
impl PaymentRepository for MemRepos {
    async fn create_transaction(
        &self,
        tenant_id: Uuid,
        tx: &PaymentTransaction,
    ) -> Result<PaymentTransaction, AppError> {
        self.store
            .lock()
            .unwrap()
            .txs
            .insert((tenant_id, tx.id), tx.clone());
        Ok(tx.clone())
    }
    async fn find_transaction_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .txs
            .get(&(tenant_id, id))
            .cloned())
    }
    async fn find_latest_transaction_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .txs
            .values()
            .find(|t| t.tenant_id == tenant_id && t.invoice_id == invoice_id)
            .cloned())
    }
    async fn find_transaction_by_external_id(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        external_payment_id: &str,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .txs
            .values()
            .find(|t| {
                t.tenant_id == tenant_id
                    && t.gateway_provider == provider
                    && t.external_payment_id.as_deref() == Some(external_payment_id)
            })
            .cloned())
    }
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
    ) -> Result<PaymentTransaction, AppError> {
        let mut guard = self.store.lock().unwrap();
        let tx = guard
            .txs
            .get_mut(&(tenant_id, tx_id))
            .ok_or_else(|| AppError::NotFound("Tx not found".to_string()))?;
        if let Some(ext) = external_payment_id {
            tx.external_payment_id = Some(ext.to_string());
        }
        tx.status = status;
        if let Some(pm) = payment_method_type {
            tx.payment_method_type = Some(pm.to_string());
        }
        tx.failure_code = failure_code.map(ToString::to_string);
        tx.failure_message = failure_message.map(ToString::to_string);
        tx.raw_provider_payload = raw_payload.clone();
        tx.processed_at = processed_at;
        Ok(tx.clone())
    }
    async fn create_refund(&self, _t: Uuid, r: &PaymentRefund) -> Result<PaymentRefund, AppError> {
        self.store.lock().unwrap().refunds.push(r.clone());
        Ok(r.clone())
    }
    async fn sum_approved_refunds_for_tx(
        &self,
        tenant_id: Uuid,
        payment_transaction_id: Uuid,
    ) -> Result<i64, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .refunds
            .iter()
            .filter(|r| {
                r.tenant_id == tenant_id
                    && r.payment_transaction_id == payment_transaction_id
                    && r.status == RefundStatus::Approved
            })
            .map(|r| r.amount)
            .sum())
    }
    async fn list_transactions_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Vec<PaymentTransaction>, AppError> {
        let mut txs: Vec<PaymentTransaction> = self
            .store
            .lock()
            .unwrap()
            .txs
            .values()
            .filter(|t| t.tenant_id == tenant_id && t.invoice_id == invoice_id)
            .cloned()
            .collect();
        txs.sort_by_key(|t| t.created_at);
        Ok(txs)
    }
    async fn sum_approved_refunds_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError> {
        let guard = self.store.lock().unwrap();
        let tx_ids: std::collections::HashSet<Uuid> = guard
            .txs
            .values()
            .filter(|t| t.tenant_id == tenant_id && t.invoice_id == invoice_id)
            .map(|t| t.id)
            .collect();
        Ok(guard
            .refunds
            .iter()
            .filter(|r| {
                r.tenant_id == tenant_id
                    && tx_ids.contains(&r.payment_transaction_id)
                    && r.status == RefundStatus::Approved
            })
            .map(|r| r.amount)
            .sum())
    }
    async fn sum_approved_payments_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .txs
            .values()
            .filter(|t| {
                t.tenant_id == tenant_id
                    && t.invoice_id == invoice_id
                    && t.status == PaymentTransactionStatus::Approved
            })
            .map(|t| t.amount)
            .sum())
    }
}

#[async_trait]
impl WebhookEventRepository for MemRepos {
    async fn resolve_webhook_context(
        &self,
        invoice_id: Option<Uuid>,
        external_payment_id: Option<&str>,
        external_subscription_id: Option<&str>,
    ) -> Result<Option<ResolvedWebhookContext>, AppError> {
        let guard = self.store.lock().unwrap();
        if let Some(iid) = invoice_id {
            if let Some(inv) = guard.invoices.values().find(|i| i.id == iid) {
                return Ok(Some(ResolvedWebhookContext {
                    tenant_id: inv.tenant_id,
                    invoice_id: Some(inv.id),
                    subscription_id: inv.subscription_id,
                    platform_subscription_id: inv.platform_subscription_id,
                }));
            }
        }
        if let Some(ext) = external_payment_id {
            if let Some(tx) = guard
                .txs
                .values()
                .find(|t| t.external_payment_id.as_deref() == Some(ext))
            {
                if let Some(inv) = guard.invoices.get(&(tx.tenant_id, tx.invoice_id)) {
                    return Ok(Some(ResolvedWebhookContext {
                        tenant_id: inv.tenant_id,
                        invoice_id: Some(inv.id),
                        subscription_id: inv.subscription_id,
                        platform_subscription_id: inv.platform_subscription_id,
                    }));
                }
            }
        }
        if let Some(ext_sub) = external_subscription_id {
            if let Some(ps) = guard
                .platform_subs
                .values()
                .find(|s| s.external_subscription_id.as_deref() == Some(ext_sub))
            {
                return Ok(Some(ResolvedWebhookContext {
                    tenant_id: ps.tenant_id,
                    invoice_id: None,
                    subscription_id: None,
                    platform_subscription_id: Some(ps.id),
                }));
            }
        }
        Ok(None)
    }
    async fn try_insert_event(
        &self,
        event: &GatewayWebhookEvent,
    ) -> Result<Option<GatewayWebhookEvent>, AppError> {
        let mut guard = self.store.lock().unwrap();
        let key = (event.provider, event.provider_event_id.clone());
        if guard.webhook_events.contains_key(&key) {
            return Ok(None);
        }
        guard.webhook_events.insert(key, event.clone());
        Ok(Some(event.clone()))
    }
    async fn mark_event_status(
        &self,
        _t: Option<Uuid>,
        _id: Uuid,
        _s: WebhookProcessingStatus,
        _err: Option<&str>,
    ) -> Result<(), AppError> {
        Ok(())
    }
}

#[async_trait]
impl IdempotencyRepository for MemRepos {
    async fn find(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<IdempotencyRecord>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .idempotency
            .get(&(tenant_id, idempotency_key.to_string()))
            .cloned())
    }
    async fn save(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        request_hash: &str,
        response_status: i16,
        response_body: &serde_json::Value,
        expires_at: DateTime<Utc>,
    ) -> Result<(), AppError> {
        self.store.lock().unwrap().idempotency.insert(
            (tenant_id, idempotency_key.to_string()),
            IdempotencyRecord {
                id: Uuid::new_v4(),
                tenant_id,
                idempotency_key: idempotency_key.to_string(),
                request_hash: request_hash.to_string(),
                response_status,
                response_body: response_body.clone(),
                created_at: Utc::now(),
                expires_at,
            },
        );
        Ok(())
    }
}

#[async_trait]
impl PlatformBillingWebhookRepository for MemRepos {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<PlatformBillingWebhook>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .platform_webhooks
            .iter()
            .filter(|w| w.tenant_id == tenant_id)
            .cloned()
            .collect())
    }
    async fn list_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<PlatformBillingWebhook>, AppError> {
        Ok(self
            .store
            .lock()
            .unwrap()
            .platform_webhooks
            .iter()
            .filter(|w| {
                w.tenant_id == tenant_id && w.is_active && w.events.iter().any(|e| e == event)
            })
            .cloned()
            .collect())
    }
    async fn find_by_id(
        &self,
        _t: Uuid,
        _id: Uuid,
    ) -> Result<Option<PlatformBillingWebhook>, AppError> {
        Ok(None)
    }
    async fn create(
        &self,
        _t: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError> {
        self.store
            .lock()
            .unwrap()
            .platform_webhooks
            .push(hook.clone());
        Ok(hook.clone())
    }
    async fn update(
        &self,
        _t: Uuid,
        hook: &PlatformBillingWebhook,
    ) -> Result<PlatformBillingWebhook, AppError> {
        Ok(hook.clone())
    }
    async fn record_delivery(
        &self,
        _t: Uuid,
        _id: Uuid,
        _code: i16,
        _err: Option<&str>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(true)
    }
}

struct StubExternalGateway {
    provider: GatewayProvider,
}

#[async_trait]
impl PaymentGatewayPort for StubExternalGateway {
    fn provider(&self) -> GatewayProvider {
        self.provider
    }
    fn supports_recurring(&self) -> bool {
        true
    }
    async fn create_checkout(
        &self,
        _config: &GatewayCredentials,
        req: CreateCheckoutRequest,
    ) -> Result<CheckoutSessionResult, AppError> {
        Ok(CheckoutSessionResult {
            external_preference_id: Some(format!("pref_{}", req.invoice_id.simple())),
            external_payment_id: None,
            checkout_url: Some(format!(
                "https://checkout.example.test/pay/{}",
                req.invoice_id
            )),
            status: PaymentTransactionStatus::Pending,
            payment_method_type: None,
            raw_payload: serde_json::json!({ "stub": true }),
        })
    }
    async fn get_payment(
        &self,
        _config: &GatewayCredentials,
        external_payment_id: &str,
    ) -> Result<ProviderPaymentStatus, AppError> {
        // Expect external_payment_id formatted as "pay:<invoice_id>:<amount>:<currency>"
        let parts: Vec<&str> = external_payment_id.split(':').collect();
        let invoice_ref = parts.get(1).map(|s| (*s).to_string());
        let amount: i64 = parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(49_990);
        let currency = CurrencyCode::parse(parts.get(3).copied().unwrap_or("CLP"))?;
        Ok(ProviderPaymentStatus {
            external_payment_id: external_payment_id.to_string(),
            external_reference: invoice_ref,
            status: PaymentTransactionStatus::Approved,
            amount_minor: amount,
            currency,
            payment_method_type: Some("credit_card".to_string()),
            failure_code: None,
            failure_message: None,
            raw_payload: serde_json::json!({ "status": "approved" }),
        })
    }
    async fn refund_payment(
        &self,
        _config: &GatewayCredentials,
        _req: RefundPaymentRequest,
    ) -> Result<ProviderRefundResult, AppError> {
        Ok(ProviderRefundResult {
            external_refund_id: Some("ref_1".to_string()),
            status: RefundStatus::Approved,
            raw_payload: serde_json::json!({}),
        })
    }
    async fn create_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        req: CreateProviderSubscriptionRequest,
    ) -> Result<ProviderSubscriptionResult, AppError> {
        let ext_id = format!("rec_{}", req.subscription_id.simple());
        Ok(ProviderSubscriptionResult {
            external_subscription_id: ext_id.clone(),
            checkout_url: Some(format!("https://checkout.example.test/recurring/{ext_id}")),
            raw_payload: serde_json::json!({ "id": ext_id }),
        })
    }
    async fn cancel_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        _external_subscription_id: &str,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn get_recurring_subscription(
        &self,
        _config: &GatewayCredentials,
        external_subscription_id: &str,
    ) -> Result<ProviderSubscriptionStatus, AppError> {
        // Format: "rec:<sub_id>:<status>" or "rec_<hex>" (defaults to authorized)
        let parts: Vec<&str> = external_subscription_id.split(':').collect();
        let (ext_ref, status) = if parts.len() >= 3 {
            (Some(parts[1].to_string()), parts[2].to_string())
        } else {
            (None, "authorized".to_string())
        };
        Ok(ProviderSubscriptionStatus {
            external_subscription_id: external_subscription_id.to_string(),
            external_reference: ext_ref,
            status,
            raw_payload: serde_json::json!({ "status": "authorized" }),
        })
    }
    async fn get_authorized_payment(
        &self,
        _config: &GatewayCredentials,
        authorized_payment_id: &str,
    ) -> Result<ProviderAuthorizedPayment, AppError> {
        // Format: "ap:<ext_sub_id>:<sub_id>:<status>:<amount>:<currency>"
        let parts: Vec<&str> = authorized_payment_id.split(':').collect();
        let ext_sub = parts.get(1).map(|s| (*s).to_string());
        let ext_ref = parts.get(2).map(|s| (*s).to_string());
        let status_str = parts.get(3).copied().unwrap_or("APPROVED");
        let amount: i64 = parts.get(4).and_then(|s| s.parse().ok()).unwrap_or(39_990);
        let currency = CurrencyCode::parse(parts.get(5).copied().unwrap_or("CLP"))?;
        let status = PaymentTransactionStatus::from_str(status_str)?;
        Ok(ProviderAuthorizedPayment {
            external_payment_id: authorized_payment_id.to_string(),
            external_subscription_id: ext_sub,
            external_reference: ext_ref,
            status,
            amount_minor: amount,
            currency,
            payment_method_type: Some("credit_card".to_string()),
            failure_code: if status == PaymentTransactionStatus::Rejected {
                Some("cc_rejected_insufficient_amount".to_string())
            } else {
                None
            },
            failure_message: None,
            raw_payload: serde_json::json!({ "status": status_str }),
        })
    }
    fn verify_and_parse_webhook(
        &self,
        secret: Option<&str>,
        headers: &HeaderMap,
        raw_body: &[u8],
    ) -> Result<ParsedGatewayWebhook, AppError> {
        let payload: serde_json::Value = serde_json::from_slice(raw_body).unwrap();
        let sig_valid = if let Some(expected) = secret {
            let provided = headers
                .get("x-stub-signature")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if provided != expected {
                return Err(AppError::Unauthorized("Invalid stub signature".to_string()));
            }
            true
        } else {
            false
        };
        let event_type = payload
            .get("event_type")
            .and_then(|v| v.as_str())
            .unwrap_or("payment")
            .to_string();
        let invoice_id = payload
            .get("invoice_id")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok());
        Ok(ParsedGatewayWebhook {
            provider_event_id: payload["event_id"].as_str().unwrap().to_string(),
            event_type,
            external_payment_id: payload["payment_id"].as_str().map(ToString::to_string),
            external_subscription_id: payload["subscription_id"].as_str().map(ToString::to_string),
            external_reference_invoice_id: invoice_id,
            signature_valid: sig_valid,
            payload,
        })
    }
}

fn test_cipher() -> Arc<AesGcmSecretCipher> {
    Arc::new(
        AesGcmSecretCipher::from_passphrase(
            "test-billing-encryption-key-0123456789",
            "BILLING_ENCRYPTION_KEY",
        )
        .unwrap(),
    )
}

fn enc_creds(value: serde_json::Value) -> serde_json::Value {
    test_cipher().encrypt_json_envelope(&value).unwrap()
}

fn build_uc(repos: &MemRepos) -> PaymentUseCases {
    let mut registry = PaymentGatewayRegistry::new();
    registry.register(Arc::new(ManualGatewayAdapter::new()));
    registry.register(Arc::new(StubExternalGateway {
        provider: GatewayProvider::MercadoPago,
    }));
    let repo_arc = Arc::new(repos.clone());
    let webhook_uc = Arc::new(PlatformWebhookUseCases::new(repo_arc.clone(), false));
    PaymentUseCases::new(
        repo_arc.clone(),
        repo_arc.clone(),
        repo_arc.clone(),
        repo_arc.clone(),
        repo_arc.clone(),
        webhook_uc,
        repo_arc.clone(),
        repo_arc,
        registry,
        test_cipher(),
        None,
        Some("https://billing.ikedadev.test".to_string()),
        OutboundWebhookConfig::default(),
        None,
    )
}

fn platform_admin_ctx(platform_tenant_id: Uuid) -> TenantContext {
    TenantContext::new(platform_tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(vec!["billing".to_string()])
}

#[tokio::test]
async fn platform_checkout_manual_reactivates_suspended_and_preserves_advance_days() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    let suspended_sub = PlatformSubscription {
        id: sub_id,
        tenant_id: customer_tenant,
        plan_code: "IKEDA-PRO".to_string(),
        plan_name: "Plan Pro".to_string(),
        status: PlatformSubscriptionStatus::Suspended,
        billing_interval: BillingInterval::Month,
        interval_count: 1,
        amount: 49_990,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        tax_rate_bps: 1900,
        tax_included: true,
        gateway_provider: GatewayProvider::Manual,
        external_subscription_id: None,
        billing_mode: PlatformBillingMode::Invoice,
        external_subscription_status: None,
        current_period_start: now - Duration::days(40),
        current_period_end: now - Duration::days(10),
        grace_period_ends_at: Some(now - Duration::days(3)),
        entitlements_snapshot: serde_json::json!({}),
        metadata: serde_json::json!({}),
        created_at: now - Duration::days(40),
        updated_at: now - Duration::days(3),
    };
    PlatformSubscriptionRepository::create(&repos, customer_tenant, &suspended_sub)
        .await
        .unwrap();

    let ctx = platform_admin_ctx(platform_tenant);
    let cmd = CreatePlatformSubscriptionCheckoutCommand {
        target_tenant_id: Some(customer_tenant),
        provider: Some(GatewayProvider::Manual),
        payment_method_type: Some("bank_transfer".to_string()),
        discount_amount_snapshot: 4_990,
        applied_offer_id: Some(Uuid::new_v4()),
        ..Default::default()
    };

    let res = uc
        .create_platform_subscription_checkout(&ctx, sub_id, cmd.clone(), Some("idem-manual-1"))
        .await
        .unwrap();

    assert_eq!(res.invoice.status, InvoiceStatus::Paid);
    assert_eq!(res.invoice.total_amount, 45_000);
    assert_eq!(res.invoice.discount_total, 4_990);
    assert_eq!(res.transaction.status, PaymentTransactionStatus::Approved);
    assert!(res.transaction.checkout_url.is_none());
    assert_eq!(res.subscription.status, PlatformSubscriptionStatus::Active);
    assert!(res.subscription.grace_period_ends_at.is_none());
    assert!(res.subscription.current_period_end > now + Duration::days(27));

    // Idempotency replay returns cached result
    let replay = uc
        .create_platform_subscription_checkout(&ctx, sub_id, cmd, Some("idem-manual-1"))
        .await
        .unwrap();
    assert_eq!(replay.invoice.id, res.invoice.id);
    assert_eq!(replay.transaction.id, res.transaction.id);

    // Advance payment extends from future current_period_end (does not lose remaining days)
    let first_end = res.subscription.current_period_end;
    let advance = uc
        .create_platform_subscription_checkout(
            &ctx,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand {
                target_tenant_id: Some(customer_tenant),
                provider: Some(GatewayProvider::Manual),
                ..Default::default()
            },
            Some("idem-manual-2"),
        )
        .await
        .unwrap();
    assert!(advance.subscription.current_period_end >= first_end + Duration::days(28));
}

#[tokio::test]
async fn platform_checkout_external_gateway_and_verified_webhook_settlement() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    GatewayConfigRepository::create(
        &repos,
        platform_tenant,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id: platform_tenant,
            provider: GatewayProvider::MercadoPago,
            display_name: "Mercado Pago Plataforma".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["USD".to_string(), "CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_test",
                "webhook_secret": "whsec_platform"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    PlatformSubscriptionRepository::create(
        &repos,
        customer_tenant,
        &PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-USD".to_string(),
            plan_name: "Global USD".to_string(),
            status: PlatformSubscriptionStatus::PastDue,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 2_900, // $29.00 USD
            currency: "USD".to_string(),
            minor_unit_decimals: 2,
            tax_rate_bps: 0,
            tax_included: true,
            gateway_provider: GatewayProvider::MercadoPago,
            external_subscription_id: None,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_status: None,
            current_period_start: now - Duration::days(32),
            current_period_end: now - Duration::days(2),
            grace_period_ends_at: Some(now + Duration::days(1)),
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now - Duration::days(32),
            updated_at: now - Duration::days(2),
        },
    )
    .await
    .unwrap();

    let ctx = platform_admin_ctx(platform_tenant);
    let gateways = uc.list_platform_checkout_gateways(&ctx).await.unwrap();
    assert_eq!(gateways.len(), 2);
    assert!(gateways
        .iter()
        .any(|g| g.provider == GatewayProvider::MercadoPago && g.requires_checkout_url));
    assert!(gateways
        .iter()
        .any(|g| g.provider == GatewayProvider::Manual && !g.requires_checkout_url));

    let checkout = uc
        .create_platform_subscription_checkout(
            &ctx,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand {
                target_tenant_id: Some(customer_tenant),
                provider: Some(GatewayProvider::MercadoPago),
                payer_email: Some("owner@tenant.test".to_string()),
                ..Default::default()
            },
            Some("idem-mp-1"),
        )
        .await
        .unwrap();

    assert_eq!(checkout.invoice.status, InvoiceStatus::Open);
    assert_eq!(checkout.invoice.currency, "USD");
    assert_eq!(
        checkout.transaction.status,
        PaymentTransactionStatus::Pending
    );
    assert!(checkout.transaction.checkout_url.is_some());
    assert_eq!(
        checkout.subscription.status,
        PlatformSubscriptionStatus::PastDue
    );

    // Verified webhook settles invoice and activates + extends platform subscription
    let payload = serde_json::to_vec(&serde_json::json!({
        "event_id": "mp-evt-100",
        "invoice_id": checkout.invoice.id,
        "payment_id": format!("pay:{}:2900:USD", checkout.invoice.id),
    }))
    .unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-stub-signature",
        http::HeaderValue::from_static("whsec_platform"),
    );

    let ack = uc
        .process_gateway_webhook(GatewayProvider::MercadoPago, &headers, &payload, None, None)
        .await
        .unwrap();
    assert_eq!(ack.status, "processed");
    assert!(!ack.deduplicated);

    let updated_sub = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated_sub.status, PlatformSubscriptionStatus::Active);
    assert!(updated_sub.grace_period_ends_at.is_none());
    let extended_end = updated_sub.current_period_end;
    assert!(extended_end > now + Duration::days(27));

    // Duplicate webhook is deduplicated and does not double-extend
    let dup_ack = uc
        .process_gateway_webhook(GatewayProvider::MercadoPago, &headers, &payload, None, None)
        .await
        .unwrap();
    assert!(dup_ack.deduplicated);
    let after_dup = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_dup.current_period_end, extended_end);
}

#[tokio::test]
async fn platform_checkout_rejects_non_platform_admin_and_unregistered_provider() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let tenant_id = Uuid::new_v4();
    let sub_id = Uuid::new_v4();

    let non_admin = TenantContext::new(tenant_id).with_scopes(vec![
        "tenant:admin".to_string(),
        "billing:write".to_string(),
    ]);
    assert!(matches!(
        uc.list_platform_checkout_gateways(&non_admin).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        uc.create_platform_subscription_checkout(
            &non_admin,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand::default(),
            None,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    let now = Utc::now();
    PlatformSubscriptionRepository::create(
        &repos,
        tenant_id,
        &PlatformSubscription {
            id: sub_id,
            tenant_id,
            plan_code: "PRO".to_string(),
            plan_name: "Pro".to_string(),
            status: PlatformSubscriptionStatus::Active,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 10_000,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 0,
            tax_included: true,
            gateway_provider: GatewayProvider::Manual,
            external_subscription_id: None,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_status: None,
            current_period_start: now,
            current_period_end: now + Duration::days(30),
            grace_period_ends_at: None,
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
        },
    )
    .await
    .unwrap();

    let admin = platform_admin_ctx(tenant_id);
    let err = uc
        .create_platform_subscription_checkout(
            &admin,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand {
                target_tenant_id: Some(tenant_id),
                provider: Some(GatewayProvider::Stripe),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));
}

#[tokio::test]
async fn platform_checkout_pro_webhook_without_body_external_reference_settles_via_query_tenant_id()
{
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    GatewayConfigRepository::create(
        &repos,
        platform_tenant,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id: platform_tenant,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Checkout Pro".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_test",
                "webhook_secret": "whsec_checkout_pro"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    PlatformSubscriptionRepository::create(
        &repos,
        customer_tenant,
        &PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-PRO".to_string(),
            plan_name: "Plan Pro".to_string(),
            status: PlatformSubscriptionStatus::Suspended,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 49_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: GatewayProvider::MercadoPago,
            external_subscription_id: None,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_status: None,
            current_period_start: now - Duration::days(35),
            current_period_end: now - Duration::days(5),
            grace_period_ends_at: Some(now - Duration::days(1)),
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({}),
            created_at: now - Duration::days(35),
            updated_at: now - Duration::days(1),
        },
    )
    .await
    .unwrap();

    let ctx = platform_admin_ctx(platform_tenant);
    let checkout = uc
        .create_platform_subscription_checkout(
            &ctx,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand {
                target_tenant_id: Some(customer_tenant),
                provider: Some(GatewayProvider::MercadoPago),
                ..Default::default()
            },
            Some("idem-cp-1"),
        )
        .await
        .unwrap();

    // Checkout Pro initial transaction has external_payment_id = None
    assert!(checkout.transaction.external_payment_id.is_none());
    assert_eq!(checkout.invoice.status, InvoiceStatus::Open);

    // Realistic Mercado Pago Checkout Pro webhook body: NO invoice_id / external_reference!
    let payload = serde_json::to_vec(&serde_json::json!({
        "event_id": "mp-cp-evt-777",
        "payment_id": format!("pay:{}:49990:CLP", checkout.invoice.id),
    }))
    .unwrap();

    // 1. Invalid signature MUST fail with 401 before touching invoice/subscription
    let mut bad_headers = HeaderMap::new();
    bad_headers.insert(
        "x-stub-signature",
        http::HeaderValue::from_static("wrong_secret"),
    );
    let err = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &bad_headers,
            &payload,
            Some(platform_tenant),
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Unauthorized(_)));

    // 2. Valid signature + query tenant_id resolves via GET /v1/payments/{id} -> external_reference
    let mut good_headers = HeaderMap::new();
    good_headers.insert(
        "x-stub-signature",
        http::HeaderValue::from_static("whsec_checkout_pro"),
    );
    let ack = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &good_headers,
            &payload,
            Some(platform_tenant),
            None,
        )
        .await
        .unwrap();
    assert_eq!(ack.status, "processed");
    assert!(!ack.deduplicated);

    let paid_inv = InvoiceRepository::find_by_id(&repos, platform_tenant, checkout.invoice.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(paid_inv.status, InvoiceStatus::Paid);

    let updated_sub = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated_sub.status, PlatformSubscriptionStatus::Active);
    assert!(updated_sub.grace_period_ends_at.is_none());
    assert!(updated_sub.current_period_end > now + Duration::days(27));
}

#[tokio::test]
async fn self_service_platform_checkout_blocks_manual_and_staff_and_settles_via_webhook() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    GatewayConfigRepository::create(
        &repos,
        platform_tenant,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id: platform_tenant,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Plataforma".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_test",
                "webhook_secret": "whsec_self"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    PlatformSubscriptionRepository::create(
        &repos,
        customer_tenant,
        &PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-PRO".to_string(),
            plan_name: "Plan Pro".to_string(),
            status: PlatformSubscriptionStatus::PastDue,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 39_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: GatewayProvider::MercadoPago,
            external_subscription_id: None,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_status: None,
            current_period_start: now - Duration::days(32),
            current_period_end: now - Duration::days(2),
            grace_period_ends_at: Some(now + Duration::days(2)),
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
            created_at: now - Duration::days(32),
            updated_at: now - Duration::days(2),
        },
    )
    .await
    .unwrap();

    // Staff (tenant:member) is blocked with 403
    let staff = TenantContext::new(customer_tenant).with_scopes(vec!["tenant:member".to_string()]);
    assert!(matches!(
        uc.create_self_service_platform_checkout(
            &staff,
            SelfServicePlatformCheckoutCommand::default(),
            None
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // tenant:admin cannot use MANUAL in self-service (422)
    let tenant_admin =
        TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);
    assert!(matches!(
        uc.create_self_service_platform_checkout(
            &tenant_admin,
            SelfServicePlatformCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                ..Default::default()
            },
            None
        )
        .await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // Gateways list excludes MANUAL
    let gws = uc
        .list_self_service_platform_gateways(&tenant_admin)
        .await
        .unwrap();
    assert_eq!(gws.len(), 1);
    assert_eq!(gws[0].provider, GatewayProvider::MercadoPago);

    // Self-service checkout creates OPEN invoice in collector tenant + checkout_url
    let checkout = uc
        .create_self_service_platform_checkout(
            &tenant_admin,
            SelfServicePlatformCheckoutCommand {
                provider: Some(GatewayProvider::MercadoPago),
                payer_email: Some("admin@cliente.cl".to_string()),
                ..Default::default()
            },
            Some("idem-self-1"),
        )
        .await
        .unwrap();
    assert_eq!(checkout.invoice.tenant_id, platform_tenant);
    assert_eq!(checkout.invoice.status, InvoiceStatus::Open);
    assert!(checkout.transaction.checkout_url.is_some());
    assert_eq!(
        checkout.subscription.status,
        PlatformSubscriptionStatus::PastDue
    );

    // Tenant can see their own SaaS invoice history
    let my_invoices = uc
        .list_self_service_platform_invoices(&tenant_admin, 20)
        .await
        .unwrap();
    assert_eq!(my_invoices.len(), 1);
    assert_eq!(my_invoices[0].id, checkout.invoice.id);

    // Platform admin cannot be spoofed by tenant:admin on global SaaS invoices
    assert!(matches!(
        uc.list_platform_subscription_invoices(&tenant_admin, None, 20)
            .await,
        Err(AppError::Forbidden(_))
    ));
}

#[tokio::test]
async fn platform_recurring_lifecycle_authorization_charge_failure_cancel_and_idempotency() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    GatewayConfigRepository::create(
        &repos,
        platform_tenant,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id: platform_tenant,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Recurrente".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_test",
                "webhook_secret": "whsec_rec"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    PlatformSubscriptionRepository::create(
        &repos,
        customer_tenant,
        &PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-PRO".to_string(),
            plan_name: "Plan Pro".to_string(),
            status: PlatformSubscriptionStatus::Suspended,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 39_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: GatewayProvider::MercadoPago,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_id: None,
            external_subscription_status: None,
            current_period_start: now - Duration::days(35),
            current_period_end: now - Duration::days(5),
            grace_period_ends_at: Some(now - Duration::days(1)),
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
            created_at: now - Duration::days(35),
            updated_at: now - Duration::days(1),
        },
    )
    .await
    .unwrap();

    // 1. Staff gets 403 Forbidden
    let staff = TenantContext::new(customer_tenant).with_scopes(vec!["tenant:member".to_string()]);
    assert!(matches!(
        uc.setup_self_service_platform_recurring(
            &staff,
            SelfServicePlatformRecurringCommand::default(),
            None,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 2. MANUAL provider does not support recurring (422)
    let tenant_admin =
        TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);
    assert!(matches!(
        uc.setup_self_service_platform_recurring(
            &tenant_admin,
            SelfServicePlatformRecurringCommand {
                provider: Some(GatewayProvider::Manual),
                ..Default::default()
            },
            None,
        )
        .await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 3. Setup recurring with Idempotency-Key (replay OK, payload mismatch -> 409)
    let cmd = SelfServicePlatformRecurringCommand {
        provider: Some(GatewayProvider::MercadoPago),
        payer_email: Some("owner@cliente.cl".to_string()),
        ..Default::default()
    };
    let setup = uc
        .setup_self_service_platform_recurring(&tenant_admin, cmd.clone(), Some("idem-rec-1"))
        .await
        .unwrap();
    assert!(setup.checkout_url.is_some());
    assert_eq!(
        setup.subscription.billing_mode,
        PlatformBillingMode::Invoice
    ); // Still INVOICE until webhook authorizes
    assert_eq!(
        setup.subscription.external_subscription_status.as_deref(),
        Some("pending")
    );

    let replay = uc
        .setup_self_service_platform_recurring(&tenant_admin, cmd, Some("idem-rec-1"))
        .await
        .unwrap();
    assert_eq!(
        replay.external_subscription_id,
        setup.external_subscription_id
    );

    let conflict = uc
        .setup_self_service_platform_recurring(
            &tenant_admin,
            SelfServicePlatformRecurringCommand {
                provider: Some(GatewayProvider::MercadoPago),
                payer_email: Some("other@cliente.cl".to_string()),
                ..Default::default()
            },
            Some("idem-rec-1"),
        )
        .await
        .unwrap_err();
    assert!(matches!(conflict, AppError::Conflict(_)));

    // 4. Verified authorization webhook activates AUTO_RECURRING & reactivates suspended sub
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-stub-signature",
        http::HeaderValue::from_static("whsec_rec"),
    );
    let auth_payload = serde_json::to_vec(&serde_json::json!({
        "event_id": "mp-rec-auth-1",
        "event_type": "subscription_preapproval",
        "subscription_id": setup.external_subscription_id,
    }))
    .unwrap();
    let ack = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &headers,
            &auth_payload,
            Some(platform_tenant),
            None,
        )
        .await
        .unwrap();
    assert_eq!(ack.status, "processed");
    assert!(!ack.deduplicated);

    let after_auth = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_auth.billing_mode, PlatformBillingMode::AutoRecurring);
    assert_eq!(after_auth.status, PlatformSubscriptionStatus::Active);
    assert!(after_auth.grace_period_ends_at.is_none());

    // 5. Verified recurring charge webhook creates PAID invoice + extends current_period_end
    let charge_payload = serde_json::to_vec(&serde_json::json!({
        "event_id": "mp-rec-pay-1",
        "event_type": "subscription_authorized_payment",
        "payment_id": format!("ap:{}:{}:APPROVED:39990:CLP", setup.external_subscription_id, sub_id),
    }))
    .unwrap();
    let pay_ack = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &headers,
            &charge_payload,
            Some(platform_tenant),
            None,
        )
        .await
        .unwrap();
    assert_eq!(pay_ack.status, "processed");

    let after_pay = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    let paid_period_end = after_pay.current_period_end;
    assert!(paid_period_end > now + Duration::days(27));

    let invoices = uc
        .list_self_service_platform_invoices(&tenant_admin, 10)
        .await
        .unwrap();
    assert_eq!(invoices.len(), 1);
    assert_eq!(invoices[0].status, InvoiceStatus::Paid);
    assert_eq!(invoices[0].total_amount, 39_990);

    // 6. Failed recurring charge moves subscription to PAST_DUE with grace period
    let fail_payload = serde_json::to_vec(&serde_json::json!({
        "event_id": "mp-rec-pay-fail-1",
        "event_type": "subscription_authorized_payment",
        "payment_id": format!("ap:{}:{}:REJECTED:39990:CLP", setup.external_subscription_id, sub_id),
    }))
    .unwrap();
    let _ = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &headers,
            &fail_payload,
            Some(platform_tenant),
            None,
        )
        .await
        .unwrap();
    let after_fail = PlatformSubscriptionRepository::find_by_id(&repos, customer_tenant, sub_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_fail.status, PlatformSubscriptionStatus::PastDue);
    assert!(after_fail.grace_period_ends_at.is_some());

    // 7. Canceling recurring reverts to INVOICE while preserving paid current_period_end
    let after_cancel = uc
        .cancel_self_service_platform_recurring(&tenant_admin)
        .await
        .unwrap();
    assert_eq!(after_cancel.billing_mode, PlatformBillingMode::Invoice);
    assert_eq!(
        after_cancel.external_subscription_status.as_deref(),
        Some("cancelled")
    );
    assert_eq!(after_cancel.current_period_end, paid_period_end);
}

#[tokio::test]
async fn supersedes_previous_open_saas_invoice_and_stores_checkout_url() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let platform_tenant = Uuid::new_v4();
    let customer_tenant = Uuid::new_v4();
    let sub_id = Uuid::new_v4();
    let now = Utc::now();

    GatewayConfigRepository::create(
        &repos,
        platform_tenant,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id: platform_tenant,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP SaaS".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_test",
                "webhook_secret": "whsec_test"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    PlatformSubscriptionRepository::create(
        &repos,
        customer_tenant,
        &PlatformSubscription {
            id: sub_id,
            tenant_id: customer_tenant,
            plan_code: "IKEDA-PRO".to_string(),
            plan_name: "Plan Pro".to_string(),
            status: PlatformSubscriptionStatus::Active,
            billing_interval: BillingInterval::Month,
            interval_count: 1,
            amount: 29_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            tax_rate_bps: 1900,
            tax_included: true,
            gateway_provider: GatewayProvider::MercadoPago,
            billing_mode: PlatformBillingMode::Invoice,
            external_subscription_id: None,
            external_subscription_status: None,
            current_period_start: now - Duration::days(25),
            current_period_end: now + Duration::days(5),
            grace_period_ends_at: None,
            entitlements_snapshot: serde_json::json!({}),
            metadata: serde_json::json!({ "collector_tenant_id": platform_tenant }),
            created_at: now - Duration::days(25),
            updated_at: now,
        },
    )
    .await
    .unwrap();

    let platform_admin =
        TenantContext::new(platform_tenant).with_scopes(vec!["platform:admin".to_string()]);
    let tenant_admin =
        TenantContext::new(customer_tenant).with_scopes(vec!["tenant:admin".to_string()]);

    // 1. Admin creates first checkout -> OPEN invoice #1 with checkout_url in metadata
    let first = uc
        .create_platform_subscription_checkout(
            &platform_admin,
            sub_id,
            CreatePlatformSubscriptionCheckoutCommand {
                target_tenant_id: Some(customer_tenant),
                provider: Some(GatewayProvider::MercadoPago),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(first.invoice.status, InvoiceStatus::Open);
    assert!(first.invoice.metadata.get("checkout_url").is_some());
    assert_eq!(
        first
            .invoice
            .metadata
            .get("gateway_provider")
            .and_then(|v| v.as_str()),
        Some("MERCADOPAGO")
    );

    // 2. Tenant generates a new self-service checkout -> invoice #1 is auto-VOIDed, #2 is OPEN
    let second = uc
        .create_self_service_platform_checkout(
            &tenant_admin,
            SelfServicePlatformCheckoutCommand {
                provider: Some(GatewayProvider::MercadoPago),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(second.invoice.status, InvoiceStatus::Open);
    assert!(second.invoice.metadata.get("checkout_url").is_some());

    let first_reloaded = InvoiceRepository::find_by_id(&repos, platform_tenant, first.invoice.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first_reloaded.status, InvoiceStatus::Void);
    assert!(first_reloaded.voided_at.is_some());
}

#[tokio::test]
async fn rejects_non_platform_admin_checkout_on_platform_subscription_invoice() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();
    let invoice_id = Uuid::new_v4();

    let saas_invoice = Invoice {
        id: invoice_id,
        tenant_id,
        invoice_number: "INV-SAAS-001".to_string(),
        client_id: None,
        subscription_id: None,
        platform_subscription_id: Some(Uuid::new_v4()),
        booking_id: None,
        status: InvoiceStatus::Open,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        subtotal: 0,
        discount_total: 0,
        tax_total: 0,
        total_amount: 0,
        amount_paid: 0,
        amount_refunded: 0,
        due_at: Some(now + Duration::days(7)),
        paid_at: None,
        voided_at: None,
        notes: None,
        metadata: serde_json::json!({ "platform_subscription_tenant_id": tenant_id }),
        items: vec![],
        created_at: now,
        updated_at: now,
        deleted_at: None,
    };
    InvoiceRepository::create(&repos, tenant_id, &saas_invoice)
        .await
        .unwrap();

    let tenant_admin = TenantContext::new(tenant_id).with_scopes(vec![
        "tenant:admin".to_string(),
        "billing:write".to_string(),
    ]);
    let err = uc
        .create_checkout(
            &tenant_admin,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();

    assert!(matches!(err, AppError::Forbidden(_)));
}

#[tokio::test]
async fn rejects_secretless_sandbox_fallback_when_production_has_webhook_secret() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();

    // Active PRODUCTION gateway WITH webhook_secret
    GatewayConfigRepository::create(
        &repos,
        tenant_id,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Prod".to_string(),
            environment: GatewayEnvironment::Production,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_prod",
                "webhook_secret": "whsec_prod_secret"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    // Active SANDBOX gateway WITHOUT webhook_secret
    GatewayConfigRepository::create(
        &repos,
        tenant_id,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Sandbox".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: enc_creds(serde_json::json!({
                "access_token": "tok_sandbox"
            })),
            webhook_secret_hash: None,
            is_active: true,
            is_default: false,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    let forged_headers = HeaderMap::new();
    let body = serde_json::to_vec(&serde_json::json!({
        "event_id": "forged-evt-1",
        "event_type": "payment",
        "payment_id": "99999"
    }))
    .unwrap();

    let err = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &forged_headers,
            &body,
            Some(tenant_id),
            None,
        )
        .await
        .unwrap_err();

    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[tokio::test]
async fn process_due_platform_subscriptions_enforces_rbac_protects_collector_and_transitions_idempotently(
) {
    use crate::application::use_cases::platform_subscription_use_cases::{
        PlatformSubscriptionUseCases, ProcessDuePlatformSubscriptionsCommand,
    };

    let repos = MemRepos::default();
    let collector_tenant = Uuid::new_v4();
    let expired_active_tenant = Uuid::new_v4();
    let expired_grace_tenant = Uuid::new_v4();
    let healthy_tenant = Uuid::new_v4();
    let now = Utc::now();

    let make_sub = |tenant_id: Uuid,
                    status: PlatformSubscriptionStatus,
                    period_end: DateTime<Utc>,
                    grace_end: Option<DateTime<Utc>>| PlatformSubscription {
        id: Uuid::new_v4(),
        tenant_id,
        plan_code: "IKEDA-PRO".to_string(),
        plan_name: "Plan Pro".to_string(),
        status,
        billing_interval: BillingInterval::Month,
        interval_count: 1,
        amount: 29_990,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        tax_rate_bps: 0,
        tax_included: true,
        gateway_provider: GatewayProvider::MercadoPago,
        billing_mode: PlatformBillingMode::Invoice,
        external_subscription_id: None,
        external_subscription_status: None,
        current_period_start: now - Duration::days(40),
        current_period_end: period_end,
        grace_period_ends_at: grace_end,
        entitlements_snapshot: serde_json::json!({}),
        metadata: serde_json::json!({}),
        created_at: now - Duration::days(40),
        updated_at: now - Duration::days(1),
    };

    let sub_collector = make_sub(
        collector_tenant,
        PlatformSubscriptionStatus::Active,
        now - Duration::days(5),
        None,
    );
    let sub_expired_active = make_sub(
        expired_active_tenant,
        PlatformSubscriptionStatus::Active,
        now - Duration::days(1),
        None,
    );
    let sub_expired_grace = make_sub(
        expired_grace_tenant,
        PlatformSubscriptionStatus::PastDue,
        now - Duration::days(6),
        Some(now - Duration::hours(2)),
    );
    let sub_healthy = make_sub(
        healthy_tenant,
        PlatformSubscriptionStatus::Active,
        now + Duration::days(15),
        None,
    );

    for s in [
        &sub_collector,
        &sub_expired_active,
        &sub_expired_grace,
        &sub_healthy,
    ] {
        PlatformSubscriptionRepository::create(&repos, s.tenant_id, s)
            .await
            .unwrap();
    }

    let webhook_uc = Arc::new(PlatformWebhookUseCases::new(Arc::new(repos.clone()), true));
    let sub_uc = PlatformSubscriptionUseCases::new(Arc::new(repos.clone()), webhook_uc)
        .with_collector_tenant_id(Some(collector_tenant));

    // 1. Non-platform:admin is rejected with 403
    let tenant_admin =
        TenantContext::new(expired_active_tenant).with_scopes(vec!["tenant:admin".to_string()]);
    let err = sub_uc
        .process_due(
            &tenant_admin,
            ProcessDuePlatformSubscriptionsCommand::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));

    // 2. platform:admin evaluates all: collector skipped, ACTIVE->PAST_DUE, PAST_DUE->SUSPENDED, healthy untouched
    let platform_admin =
        TenantContext::new(collector_tenant).with_scopes(vec!["platform:admin".to_string()]);
    let res = sub_uc
        .process_due(
            &platform_admin,
            ProcessDuePlatformSubscriptionsCommand {
                grace_period_days: Some(3),
            },
        )
        .await
        .unwrap();

    assert_eq!(res.evaluated, 4);
    assert_eq!(res.skipped_protected_tenants, 1);
    assert_eq!(res.transitioned_to_past_due, 1);
    assert_eq!(res.transitioned_to_suspended, 1);
    assert_eq!(res.transitions.len(), 2);

    let reloaded_active = PlatformSubscriptionRepository::find_by_id(
        &repos,
        expired_active_tenant,
        sub_expired_active.id,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(reloaded_active.status, PlatformSubscriptionStatus::PastDue);
    assert!(reloaded_active.grace_period_ends_at.is_some());

    let reloaded_grace = PlatformSubscriptionRepository::find_by_id(
        &repos,
        expired_grace_tenant,
        sub_expired_grace.id,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(reloaded_grace.status, PlatformSubscriptionStatus::Suspended);

    let reloaded_collector =
        PlatformSubscriptionRepository::find_by_id(&repos, collector_tenant, sub_collector.id)
            .await
            .unwrap()
            .unwrap();
    assert_eq!(
        reloaded_collector.status,
        PlatformSubscriptionStatus::Active
    );

    // 3. Second immediate run is 100% idempotent (0 transitions)
    let second = sub_uc
        .process_due(
            &platform_admin,
            ProcessDuePlatformSubscriptionsCommand::default(),
        )
        .await
        .unwrap();
    assert_eq!(second.transitioned_to_past_due, 0);
    assert_eq!(second.transitioned_to_suspended, 0);
    assert!(second.transitions.is_empty());
}

#[tokio::test]
async fn partial_payments_lifecycle_open_to_partially_paid_to_paid_and_blocks_overpayment_and_void()
{
    use crate::application::use_cases::invoice_use_cases::InvoiceUseCases;

    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let inv_uc = InvoiceUseCases::new(Arc::new(repos.clone()), Arc::new(repos.clone()));
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();
    let invoice_id = Uuid::new_v4();

    let inv = Invoice {
        id: invoice_id,
        tenant_id,
        invoice_number: "INV-2026-PART01".to_string(),
        client_id: Some(Uuid::new_v4()),
        subscription_id: None,
        platform_subscription_id: None,
        booking_id: Some(Uuid::new_v4()),
        status: InvoiceStatus::Open,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        subtotal: 10_000,
        discount_total: 0,
        tax_total: 0,
        total_amount: 10_000,
        amount_paid: 0,
        amount_refunded: 0,
        due_at: None,
        paid_at: None,
        voided_at: None,
        notes: None,
        metadata: serde_json::json!({}),
        items: vec![],
        created_at: now,
        updated_at: now,
        deleted_at: None,
    };
    InvoiceRepository::create(&repos, tenant_id, &inv)
        .await
        .unwrap();

    let ctx = TenantContext::new(tenant_id).with_scopes(vec![
        "billing:read".to_string(),
        "billing:write".to_string(),
    ]);

    // 1. Incoherent payment_source (GATEWAY with MANUAL) -> 422
    let bad_src = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(4_000),
                payment_source: Some(PaymentSource::Gateway),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_src, AppError::UnprocessableEntity { .. }));

    // 2. First partial payment (4_000 CLP via MANUAL / TRANSFER) -> PARTIALLY_PAID
    let tx1 = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(4_000),
                payment_source: Some(PaymentSource::Manual),
                payment_method_type: Some("TRANSFER".to_string()),
                reference: Some("TRF-101".to_string()),
                ..Default::default()
            },
            Some("partial-pay-1"),
        )
        .await
        .unwrap();
    assert_eq!(tx1.amount, 4_000);
    assert_eq!(tx1.payment_source, PaymentSource::Manual);
    assert_eq!(tx1.reference.as_deref(), Some("TRF-101"));

    let after_1 = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_1.status, InvoiceStatus::PartiallyPaid);
    assert_eq!(after_1.amount_paid, 4_000);
    assert_eq!(after_1.amount_due(), 6_000);

    // 3. Cannot VOID an invoice with approved payments
    let void_err = inv_uc.void_invoice(&ctx, invoice_id).await.unwrap_err();
    assert!(matches!(void_err, AppError::Conflict(_)));

    // 4. Cannot overpay remaining balance (7_000 > 6_000)
    let overpay_err = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(7_000),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(overpay_err, AppError::Conflict(_)));

    // 5. Second partial payment covering remaining balance (6_000 CLP via VOUCHER) -> PAID
    let tx2 = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: None, // defaults to remaining amount_due (6_000)
                payment_source: Some(PaymentSource::Voucher),
                payment_method_type: Some("CASH".to_string()),
                reference: Some("VCH-202".to_string()),
                ..Default::default()
            },
            Some("partial-pay-2"),
        )
        .await
        .unwrap();
    assert_eq!(tx2.amount, 6_000);
    assert_eq!(tx2.payment_source, PaymentSource::Voucher);

    let after_2 = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_2.status, InvoiceStatus::Paid);
    assert_eq!(after_2.amount_paid, 10_000);
    assert_eq!(after_2.amount_due(), 0);
    assert!(after_2.paid_at.is_some());

    // 6. Payment history lists both payments chronologically
    let history = uc.list_invoice_payments(&ctx, invoice_id).await.unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].id, tx1.id);
    assert_eq!(history[1].id, tx2.id);
}

#[tokio::test]
async fn multi_transaction_refund_aggregates_across_all_payments_on_invoice() {
    let repos = MemRepos::default();
    let uc = build_uc(&repos);
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();
    let invoice_id = Uuid::new_v4();

    let inv = Invoice {
        id: invoice_id,
        tenant_id,
        invoice_number: "INV-2026-REF01".to_string(),
        client_id: None,
        subscription_id: None,
        platform_subscription_id: None,
        booking_id: None,
        status: InvoiceStatus::Open,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        subtotal: 10_000,
        discount_total: 0,
        tax_total: 0,
        total_amount: 10_000,
        amount_paid: 0,
        amount_refunded: 0,
        due_at: None,
        paid_at: None,
        voided_at: None,
        notes: None,
        metadata: serde_json::json!({}),
        items: vec![],
        created_at: now,
        updated_at: now,
        deleted_at: None,
    };
    InvoiceRepository::create(&repos, tenant_id, &inv)
        .await
        .unwrap();

    let ctx = TenantContext::new(tenant_id).with_scopes(vec![
        "billing:write".to_string(),
        "billing:refund".to_string(),
    ]);

    let tx1 = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(6_000),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    let tx2 = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(4_000),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();

    // Refund tx1 (6_000) -> PARTIALLY_REFUNDED with amount_refunded = 6_000
    let _ = uc
        .refund_payment(
            &ctx,
            tx1.id,
            RefundPaymentCommand {
                amount: Some(6_000),
                reason: Some("Partial refund 1".to_string()),
            },
            None,
        )
        .await
        .unwrap();
    let inv_mid = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(inv_mid.status, InvoiceStatus::PartiallyRefunded);
    assert_eq!(inv_mid.amount_refunded, 6_000);

    // Refund tx2 (4_000) -> REFUNDED with aggregated amount_refunded = 10_000
    let _ = uc
        .refund_payment(
            &ctx,
            tx2.id,
            RefundPaymentCommand {
                amount: Some(4_000),
                reason: Some("Final refund 2".to_string()),
            },
            None,
        )
        .await
        .unwrap();
    let inv_end = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(inv_end.status, InvoiceStatus::Refunded);
    assert_eq!(inv_end.amount_refunded, 10_000);
}

#[tokio::test]
async fn pending_checkout_syncs_metadata_and_parallel_webhook_records_overpayment() {
    let repos = MemRepos::default();
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();
    let invoice_id = Uuid::new_v4();
    let creds = enc_creds(serde_json::json!({
        "access_token": "TEST-TOKEN",
        "webhook_secret": "whsec_parallel_test"
    }));
    GatewayConfigRepository::create(
        &repos,
        tenant_id,
        &PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id,
            provider: GatewayProvider::MercadoPago,
            display_name: "MP Test".to_string(),
            environment: GatewayEnvironment::Sandbox,
            supported_currencies: vec!["CLP".to_string()],
            credentials_encrypted: creds,
            webhook_secret_hash: None,
            is_active: true,
            is_default: true,
            metadata: serde_json::json!({}),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    let inv = Invoice {
        id: invoice_id,
        tenant_id,
        invoice_number: "INV-2026-PAR01".to_string(),
        client_id: None,
        subscription_id: None,
        platform_subscription_id: None,
        booking_id: None,
        status: InvoiceStatus::Open,
        currency: "CLP".to_string(),
        minor_unit_decimals: 0,
        subtotal: 10_000,
        discount_total: 0,
        tax_total: 0,
        total_amount: 10_000,
        amount_paid: 0,
        amount_refunded: 0,
        due_at: None,
        paid_at: None,
        voided_at: None,
        notes: None,
        metadata: serde_json::json!({}),
        items: vec![],
        created_at: now,
        updated_at: now,
        deleted_at: None,
    };
    InvoiceRepository::create(&repos, tenant_id, &inv)
        .await
        .unwrap();

    let uc = build_uc(&repos);
    let ctx = TenantContext::new(tenant_id).with_scopes(vec!["billing:write".to_string()]);

    // 1. Create PENDING Mercado Pago checkout -> persists checkout_url & checkout_amount in metadata
    let pending_tx = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::MercadoPago),
                amount: Some(10_000),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(pending_tx.status, PaymentTransactionStatus::Pending);
    let inv_pending = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert!(inv_pending.metadata.get("checkout_url").is_some());
    assert_eq!(
        inv_pending
            .metadata
            .get("checkout_amount")
            .and_then(serde_json::Value::as_i64),
        Some(10_000)
    );

    // 2. Manual payment settles the full balance in parallel -> clears checkout_url & checkout_amount
    let _ = uc
        .create_checkout(
            &ctx,
            invoice_id,
            CreateCheckoutCommand {
                provider: Some(GatewayProvider::Manual),
                amount: Some(10_000),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    let inv_paid = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(inv_paid.status, InvoiceStatus::Paid);
    assert!(inv_paid.metadata.get("checkout_url").is_none());
    assert!(inv_paid.metadata.get("checkout_amount").is_none());

    // 3. Delayed external gateway webhook arrives APPROVED -> records payment & logs overpayment_amount
    let mut headers = HeaderMap::new();
    headers.insert("x-stub-signature", "whsec_parallel_test".parse().unwrap());
    let body = serde_json::json!({
        "event_id": "evt_parallel_1",
        "payment_id": format!("pay:{invoice_id}:10000:CLP"),
        "invoice_id": invoice_id.to_string(),
    });
    let ack = uc
        .process_gateway_webhook(
            GatewayProvider::MercadoPago,
            &headers,
            body.to_string().as_bytes(),
            Some(tenant_id),
            Some(invoice_id),
        )
        .await
        .unwrap();
    assert_eq!(ack.status, "processed");

    let inv_overpaid = InvoiceRepository::find_by_id(&repos, tenant_id, invoice_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(inv_overpaid.status, InvoiceStatus::Paid);
    assert_eq!(inv_overpaid.amount_paid, 20_000);
    assert_eq!(
        inv_overpaid
            .metadata
            .get("overpayment_amount")
            .and_then(serde_json::Value::as_i64),
        Some(10_000)
    );
}

#[tokio::test]
async fn billing_summary_multi_currency_excludes_saas_and_validates_month() {
    use crate::application::use_cases::invoice_use_cases::InvoiceUseCases;

    let repos = MemRepos::default();
    let inv_uc = InvoiceUseCases::new(Arc::new(repos.clone()), Arc::new(repos.clone()));
    let tenant_id = Uuid::new_v4();
    let now = Utc::now();
    let ctx = TenantContext::new(tenant_id).with_scopes(vec!["billing:read".to_string()]);

    // 1. Strict YYYY-MM validation -> 422
    assert!(matches!(
        inv_uc.get_summary(&ctx, Some("2026-13")).await,
        Err(AppError::UnprocessableEntity { .. })
    ));
    assert!(matches!(
        inv_uc.get_summary(&ctx, Some("not-a-month")).await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 2. Seed CLP partially paid overdue invoice (10_000 total, 4_000 paid -> 6_000 pending & overdue)
    let clp_inv_id = Uuid::new_v4();
    InvoiceRepository::create(
        &repos,
        tenant_id,
        &Invoice {
            id: clp_inv_id,
            tenant_id,
            invoice_number: "INV-SUM-CLP1".to_string(),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: None,
            booking_id: None,
            status: InvoiceStatus::PartiallyPaid,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            subtotal: 10_000,
            discount_total: 0,
            tax_total: 0,
            total_amount: 10_000,
            amount_paid: 4_000,
            amount_refunded: 0,
            due_at: Some(now - Duration::days(3)),
            paid_at: None,
            voided_at: None,
            notes: None,
            metadata: serde_json::json!({}),
            items: vec![],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();
    PaymentRepository::create_transaction(
        &repos,
        tenant_id,
        &PaymentTransaction {
            id: Uuid::new_v4(),
            tenant_id,
            invoice_id: clp_inv_id,
            gateway_provider: GatewayProvider::Manual,
            payment_source: PaymentSource::Manual,
            external_payment_id: Some("man_1".to_string()),
            external_preference_id: None,
            checkout_url: None,
            status: PaymentTransactionStatus::Approved,
            amount: 4_000,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            payment_method_type: Some("TRANSFER".to_string()),
            reference: None,
            failure_code: None,
            failure_message: None,
            raw_provider_payload: serde_json::json!({}),
            processed_at: Some(now),
            created_at: now,
            updated_at: now,
        },
    )
    .await
    .unwrap();

    // 3. Seed USD open future invoice (5_000 cents = $50.00)
    InvoiceRepository::create(
        &repos,
        tenant_id,
        &Invoice {
            id: Uuid::new_v4(),
            tenant_id,
            invoice_number: "INV-SUM-USD1".to_string(),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: None,
            booking_id: None,
            status: InvoiceStatus::Open,
            currency: "USD".to_string(),
            minor_unit_decimals: 2,
            subtotal: 5_000,
            discount_total: 0,
            tax_total: 0,
            total_amount: 5_000,
            amount_paid: 0,
            amount_refunded: 0,
            due_at: Some(now + Duration::days(5)),
            paid_at: None,
            voided_at: None,
            notes: None,
            metadata: serde_json::json!({}),
            items: vec![],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();

    // 4. Seed SaaS platform invoice (MUST BE EXCLUDED)
    let saas_inv_id = Uuid::new_v4();
    InvoiceRepository::create(
        &repos,
        tenant_id,
        &Invoice {
            id: saas_inv_id,
            tenant_id,
            invoice_number: "INV-SAAS-EXCL".to_string(),
            client_id: None,
            subscription_id: None,
            platform_subscription_id: Some(Uuid::new_v4()),
            booking_id: None,
            status: InvoiceStatus::Paid,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            subtotal: 99_990,
            discount_total: 0,
            tax_total: 0,
            total_amount: 99_990,
            amount_paid: 99_990,
            amount_refunded: 0,
            due_at: None,
            paid_at: Some(now),
            voided_at: None,
            notes: None,
            metadata: serde_json::json!({}),
            items: vec![],
            created_at: now,
            updated_at: now,
            deleted_at: None,
        },
    )
    .await
    .unwrap();
    PaymentRepository::create_transaction(
        &repos,
        tenant_id,
        &PaymentTransaction {
            id: Uuid::new_v4(),
            tenant_id,
            invoice_id: saas_inv_id,
            gateway_provider: GatewayProvider::Manual,
            payment_source: PaymentSource::Manual,
            external_payment_id: Some("man_saas".to_string()),
            external_preference_id: None,
            checkout_url: None,
            status: PaymentTransactionStatus::Approved,
            amount: 99_990,
            currency: "CLP".to_string(),
            minor_unit_decimals: 0,
            payment_method_type: Some("TRANSFER".to_string()),
            reference: None,
            failure_code: None,
            failure_message: None,
            raw_provider_payload: serde_json::json!({}),
            processed_at: Some(now),
            created_at: now,
            updated_at: now,
        },
    )
    .await
    .unwrap();

    let summary = inv_uc.get_summary(&ctx, None).await.unwrap();
    assert_eq!(summary.currencies.len(), 2);

    let clp = summary
        .currencies
        .iter()
        .find(|c| c.currency == "CLP")
        .unwrap();
    assert_eq!(clp.collected_in_period, 4_000); // excludes 99_990 SaaS payment
    assert_eq!(clp.pending_amount, 6_000);
    assert_eq!(clp.overdue_amount, 6_000); // real remaining balance, not 10_000
    assert_eq!(clp.partially_paid_invoices_count, 1);
    assert_eq!(clp.paid_invoices_count, 0); // excludes SaaS invoice
    assert_eq!(clp.overdue_invoices_count, 1);

    let usd = summary
        .currencies
        .iter()
        .find(|c| c.currency == "USD")
        .unwrap();
    assert_eq!(usd.collected_in_period, 0);
    assert_eq!(usd.pending_amount, 5_000);
    assert_eq!(usd.overdue_amount, 0);
    assert_eq!(usd.open_invoices_count, 1);
}
