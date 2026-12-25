use crate::domain::models::{
    BillingSummary, CurrencyBillingSummary, GatewayProvider, Invoice, InvoiceItem, InvoiceStatus,
    PaymentSource, PaymentTransaction, PaymentTransactionStatus,
};
use crate::domain::repositories::{
    AtomicPaymentSettlementResult, InvoiceRepository, UpdatePaymentTxSettlement,
};
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql::{
    append_invoice_filter, append_invoice_order_by,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct InvoiceRow {
    id: Uuid,
    tenant_id: Uuid,
    invoice_number: String,
    client_id: Option<Uuid>,
    subscription_id: Option<Uuid>,
    platform_subscription_id: Option<Uuid>,
    booking_id: Option<Uuid>,
    status: String,
    currency: String,
    minor_unit_decimals: i16,
    subtotal: i64,
    discount_total: i64,
    tax_total: i64,
    total_amount: i64,
    amount_paid: i64,
    amount_refunded: i64,
    due_at: Option<DateTime<Utc>>,
    paid_at: Option<DateTime<Utc>>,
    voided_at: Option<DateTime<Utc>>,
    notes: Option<String>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
struct InvoiceItemRow {
    id: Uuid,
    tenant_id: Uuid,
    invoice_id: Uuid,
    source_item_id: Option<Uuid>,
    source_variant_id: Option<Uuid>,
    applied_offer_id: Option<Uuid>,
    description_snapshot: String,
    sku_snapshot: Option<String>,
    quantity: i32,
    unit_price_snapshot: i64,
    discount_amount_snapshot: i64,
    tax_rate_bps: i32,
    tax_included: bool,
    line_subtotal: i64,
    line_tax: i64,
    line_total: i64,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
}

impl From<InvoiceItemRow> for InvoiceItem {
    fn from(r: InvoiceItemRow) -> Self {
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            invoice_id: r.invoice_id,
            source_item_id: r.source_item_id,
            source_variant_id: r.source_variant_id,
            applied_offer_id: r.applied_offer_id,
            description_snapshot: r.description_snapshot,
            sku_snapshot: r.sku_snapshot,
            quantity: r.quantity,
            unit_price_snapshot: r.unit_price_snapshot,
            discount_amount_snapshot: r.discount_amount_snapshot,
            tax_rate_bps: r.tax_rate_bps,
            tax_included: r.tax_included,
            line_subtotal: r.line_subtotal,
            line_tax: r.line_tax,
            line_total: r.line_total,
            metadata: r.metadata,
            created_at: r.created_at,
        }
    }
}

fn assemble_invoice(row: InvoiceRow, items: Vec<InvoiceItem>) -> Result<Invoice, AppError> {
    Ok(Invoice {
        id: row.id,
        tenant_id: row.tenant_id,
        invoice_number: row.invoice_number,
        client_id: row.client_id,
        subscription_id: row.subscription_id,
        platform_subscription_id: row.platform_subscription_id,
        booking_id: row.booking_id,
        status: InvoiceStatus::from_str(&row.status)?,
        currency: row.currency,
        minor_unit_decimals: row.minor_unit_decimals,
        subtotal: row.subtotal,
        discount_total: row.discount_total,
        tax_total: row.tax_total,
        total_amount: row.total_amount,
        amount_paid: row.amount_paid,
        amount_refunded: row.amount_refunded,
        due_at: row.due_at,
        paid_at: row.paid_at,
        voided_at: row.voided_at,
        notes: row.notes,
        metadata: row.metadata,
        items,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
    })
}

pub struct SqlxInvoiceRepository {
    pool: PgPool,
}

impl SqlxInvoiceRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const INV_COLS: &str = "id, tenant_id, invoice_number, client_id, subscription_id, platform_subscription_id, booking_id, status, currency, minor_unit_decimals, subtotal, discount_total, tax_total, total_amount, amount_paid, amount_refunded, due_at, paid_at, voided_at, notes, metadata, created_at, updated_at, deleted_at";
const ITEM_COLS: &str = "id, tenant_id, invoice_id, source_item_id, source_variant_id, applied_offer_id, description_snapshot, sku_snapshot, quantity, unit_price_snapshot, discount_amount_snapshot, tax_rate_bps, tax_included, line_subtotal, line_tax, line_total, metadata, created_at";
const TX_COLS: &str = "id, tenant_id, invoice_id, gateway_provider, payment_source, external_payment_id, external_preference_id, checkout_url, status, amount, currency, minor_unit_decimals, payment_method_type, reference, failure_code, failure_message, raw_provider_payload, processed_at, created_at, updated_at";

#[derive(Debug, FromRow)]
struct SettlementTxRow {
    id: Uuid,
    tenant_id: Uuid,
    invoice_id: Uuid,
    gateway_provider: String,
    payment_source: String,
    external_payment_id: Option<String>,
    external_preference_id: Option<String>,
    checkout_url: Option<String>,
    status: String,
    amount: i64,
    currency: String,
    minor_unit_decimals: i16,
    payment_method_type: Option<String>,
    reference: Option<String>,
    failure_code: Option<String>,
    failure_message: Option<String>,
    raw_provider_payload: serde_json::Value,
    processed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<SettlementTxRow> for PaymentTransaction {
    type Error = AppError;

    fn try_from(r: SettlementTxRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            invoice_id: r.invoice_id,
            gateway_provider: GatewayProvider::from_str(&r.gateway_provider)?,
            payment_source: PaymentSource::from_str(&r.payment_source)?,
            external_payment_id: r.external_payment_id,
            external_preference_id: r.external_preference_id,
            checkout_url: r.checkout_url,
            status: PaymentTransactionStatus::from_str(&r.status)?,
            amount: r.amount,
            currency: r.currency,
            minor_unit_decimals: r.minor_unit_decimals,
            payment_method_type: r.payment_method_type,
            reference: r.reference,
            failure_code: r.failure_code,
            failure_message: r.failure_message,
            raw_provider_payload: r.raw_provider_payload,
            processed_at: r.processed_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

#[derive(Debug, FromRow)]
struct InvoiceSummaryAggRow {
    currency: String,
    minor_unit_decimals: i16,
    pending_amount: i64,
    overdue_amount: i64,
    open_invoices_count: i64,
    partially_paid_invoices_count: i64,
    paid_invoices_count: i64,
    overdue_invoices_count: i64,
}

#[derive(Debug, FromRow)]
struct CollectedSummaryAggRow {
    currency: String,
    minor_unit_decimals: i16,
    collected_in_period: i64,
}

#[derive(Debug, FromRow)]
struct SubscriptionSummaryAggRow {
    currency: String,
    minor_unit_decimals: i16,
    active_subscriptions_count: i64,
    past_due_subscriptions_count: i64,
}

#[async_trait]
impl InvoiceRepository for SqlxInvoiceRepository {
    async fn create(&self, tenant_id: Uuid, invoice: &Invoice) -> Result<Invoice, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let inv_row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "INSERT INTO invoices (
                id, tenant_id, invoice_number, client_id, subscription_id, platform_subscription_id,
                booking_id, status, currency, minor_unit_decimals, subtotal, discount_total,
                tax_total, total_amount, amount_paid, amount_refunded, due_at, paid_at, voided_at,
                notes, metadata, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
            RETURNING {INV_COLS}"
        ))
        .bind(invoice.id)
        .bind(tenant_id)
        .bind(&invoice.invoice_number)
        .bind(invoice.client_id)
        .bind(invoice.subscription_id)
        .bind(invoice.platform_subscription_id)
        .bind(invoice.booking_id)
        .bind(invoice.status.as_str())
        .bind(&invoice.currency)
        .bind(invoice.minor_unit_decimals)
        .bind(invoice.subtotal)
        .bind(invoice.discount_total)
        .bind(invoice.tax_total)
        .bind(invoice.total_amount)
        .bind(invoice.amount_paid)
        .bind(invoice.amount_refunded)
        .bind(invoice.due_at)
        .bind(invoice.paid_at)
        .bind(invoice.voided_at)
        .bind(&invoice.notes)
        .bind(&invoice.metadata)
        .bind(invoice.created_at)
        .bind(invoice.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to create invoice: {e}")))?;

        let mut inserted_items = Vec::with_capacity(invoice.items.len());
        for item in &invoice.items {
            let item_row = sqlx::query_as::<_, InvoiceItemRow>(&format!(
                "INSERT INTO invoice_items (
                    id, tenant_id, invoice_id, source_item_id, source_variant_id, applied_offer_id,
                    description_snapshot, sku_snapshot, quantity, unit_price_snapshot,
                    discount_amount_snapshot, tax_rate_bps, tax_included, line_subtotal,
                    line_tax, line_total, metadata, created_at
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
                RETURNING {ITEM_COLS}"
            ))
            .bind(item.id)
            .bind(tenant_id)
            .bind(inv_row.id)
            .bind(item.source_item_id)
            .bind(item.source_variant_id)
            .bind(item.applied_offer_id)
            .bind(&item.description_snapshot)
            .bind(&item.sku_snapshot)
            .bind(item.quantity)
            .bind(item.unit_price_snapshot)
            .bind(item.discount_amount_snapshot)
            .bind(item.tax_rate_bps)
            .bind(item.tax_included)
            .bind(item.line_subtotal)
            .bind(item.line_tax)
            .bind(item.line_total)
            .bind(&item.metadata)
            .bind(item.created_at)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to insert invoice item: {e}")))?;
            inserted_items.push(item_row.into());
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        assemble_invoice(inv_row, inserted_items)
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Invoice>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let inv_row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "SELECT {INV_COLS} FROM invoices WHERE id = $1 AND deleted_at IS NULL"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch invoice: {e}")))?;

        let Some(row) = inv_row else {
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;
            return Ok(None);
        };

        let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
            "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = $1 ORDER BY created_at ASC"
        ))
        .bind(row.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch invoice items: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(Some(assemble_invoice(
            row,
            item_rows.into_iter().map(Into::into).collect(),
        )?))
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Invoice>, u64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM invoices WHERE deleted_at IS NULL");
        if let Some(ref filters) = criteria.filter {
            count_qb.push(" AND ");
            append_invoice_filter(&mut count_qb, filters)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to count invoices: {e}")))?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(format!(
            "SELECT {INV_COLS} FROM invoices WHERE deleted_at IS NULL"
        ));
        if let Some(ref filters) = criteria.filter {
            data_qb.push(" AND ");
            append_invoice_filter(&mut data_qb, filters)?;
        }
        append_invoice_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;
        let pagination = criteria.pagination.unwrap_or_default();
        let limit = i64::try_from(pagination.sql_limit()).unwrap_or(20);
        let offset = i64::try_from(pagination.offset()).unwrap_or(0);
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows = data_qb
            .build_query_as::<InvoiceRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to search invoices: {e}")))?;

        let inv_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        let mut items_map: HashMap<Uuid, Vec<InvoiceItem>> = HashMap::new();
        if !inv_ids.is_empty() {
            let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
                "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = ANY($1) ORDER BY created_at ASC"
            ))
            .bind(&inv_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to load invoice items: {e}")))?;

            for item_row in item_rows {
                items_map
                    .entry(item_row.invoice_id)
                    .or_default()
                    .push(item_row.into());
            }
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        let mut invoices = Vec::with_capacity(rows.len());
        for row in rows {
            let items = items_map.remove(&row.id).unwrap_or_default();
            invoices.push(assemble_invoice(row, items)?);
        }

        Ok((invoices, u64::try_from(total.max(0)).unwrap_or(0)))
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
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "UPDATE invoices
             SET status = $2,
                 amount_paid = $3,
                 amount_refunded = $4,
                 paid_at = COALESCE($5, paid_at),
                 voided_at = COALESCE($6, voided_at),
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {INV_COLS}"
        ))
        .bind(invoice_id)
        .bind(status.as_str())
        .bind(amount_paid)
        .bind(amount_refunded)
        .bind(paid_at)
        .bind(voided_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update invoice status: {e}")))?
        .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
            "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = $1 ORDER BY created_at ASC"
        ))
        .bind(row.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch invoice items: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        assemble_invoice(row, item_rows.into_iter().map(Into::into).collect())
    }

    async fn update_metadata(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        metadata: &serde_json::Value,
    ) -> Result<Invoice, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "UPDATE invoices
             SET metadata = $2,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {INV_COLS}"
        ))
        .bind(invoice_id)
        .bind(metadata)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update invoice metadata: {e}")))?
        .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
            "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = $1 ORDER BY created_at ASC"
        ))
        .bind(row.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch invoice items: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        assemble_invoice(row, item_rows.into_iter().map(Into::into).collect())
    }

    async fn list_platform_subscription_invoices(
        &self,
        collector_tenant_id: Uuid,
        platform_subscription_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<Invoice>, AppError> {
        let clamped_limit = limit.clamp(1, 200);
        let mut tx = begin_tenant_tx(&self.pool, collector_tenant_id).await?;

        let inv_rows = match platform_subscription_id {
            Some(sub_id) => sqlx::query_as::<_, InvoiceRow>(&format!(
                "SELECT {INV_COLS}
                 FROM invoices
                 WHERE platform_subscription_id = $1
                   AND deleted_at IS NULL
                 ORDER BY created_at DESC
                 LIMIT $2"
            ))
            .bind(sub_id)
            .bind(clamped_limit)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to list platform subscription invoices: {e}"
                ))
            })?,
            None => sqlx::query_as::<_, InvoiceRow>(&format!(
                "SELECT {INV_COLS}
                 FROM invoices
                 WHERE platform_subscription_id IS NOT NULL
                   AND deleted_at IS NULL
                 ORDER BY created_at DESC
                 LIMIT $1"
            ))
            .bind(clamped_limit)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to list all platform subscription invoices: {e}"
                ))
            })?,
        };

        let inv_ids: Vec<Uuid> = inv_rows.iter().map(|r| r.id).collect();
        let mut items_map: HashMap<Uuid, Vec<InvoiceItem>> = HashMap::new();
        if !inv_ids.is_empty() {
            let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
                "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = ANY($1) ORDER BY created_at ASC"
            ))
            .bind(&inv_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!(
                    "Failed to fetch platform subscription invoice items: {e}"
                ))
            })?;
            for item in item_rows {
                items_map
                    .entry(item.invoice_id)
                    .or_default()
                    .push(item.into());
            }
        }

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        inv_rows
            .into_iter()
            .map(|r| {
                let id = r.id;
                let items = items_map.remove(&id).unwrap_or_default();
                assemble_invoice(r, items)
            })
            .collect()
    }

    async fn record_payment_settlement(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
        tx_to_insert: Option<&PaymentTransaction>,
        tx_to_update: Option<&UpdatePaymentTxSettlement>,
        allow_overpayment: bool,
    ) -> Result<AtomicPaymentSettlementResult, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        // 1. Lock the invoice row to serialize concurrent partial payments / webhooks
        let inv_row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "SELECT {INV_COLS}
             FROM invoices
             WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
             FOR UPDATE"
        ))
        .bind(invoice_id)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to lock invoice row: {e}")))?
        .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        let current_status = InvoiceStatus::from_str(&inv_row.status)?;
        let current_approved_sum: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount), 0)::BIGINT
             FROM payment_transactions
             WHERE invoice_id = $1 AND status = 'APPROVED'",
        )
        .bind(invoice_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to sum approved payments: {e}")))?;

        let effective_paid_before = std::cmp::max(inv_row.amount_paid, current_approved_sum);
        let amount_due = (inv_row.total_amount - effective_paid_before).max(0);

        if !allow_overpayment {
            if !matches!(
                current_status,
                InvoiceStatus::Open | InvoiceStatus::PartiallyPaid
            ) {
                return Err(AppError::Conflict(format!(
                    "Only OPEN or PARTIALLY_PAID invoices can initiate checkout (current status: {})",
                    current_status.as_str()
                )));
            }
            if let Some(new_tx) = tx_to_insert {
                if new_tx.amount <= 0 && inv_row.total_amount > 0 {
                    return Err(AppError::validation(
                        "Invalid payment amount",
                        [ValidationErrorDetail::new(
                            "amount",
                            "Payment amount must be greater than 0",
                        )],
                    ));
                }
                if new_tx.amount > amount_due {
                    return Err(AppError::Conflict(format!(
                        "Payment amount ({}) exceeds remaining invoice balance ({})",
                        new_tx.amount, amount_due
                    )));
                }
            }
        }

        // 2. Insert or update payment_transaction inside the same locked transaction
        let persisted_tx: PaymentTransaction = if let Some(upd) = tx_to_update {
            let row = sqlx::query_as::<_, SettlementTxRow>(&format!(
                "UPDATE payment_transactions
                 SET external_payment_id = COALESCE($2, external_payment_id),
                     status = $3,
                     payment_method_type = COALESCE($4, payment_method_type),
                     failure_code = $5,
                     failure_message = $6,
                     raw_provider_payload = $7,
                     processed_at = COALESCE($8, processed_at),
                     updated_at = NOW()
                 WHERE id = $1
                 RETURNING {TX_COLS}"
            ))
            .bind(upd.tx_id)
            .bind(upd.external_payment_id.as_deref())
            .bind(upd.status.as_str())
            .bind(upd.payment_method_type.as_deref())
            .bind(upd.failure_code.as_deref())
            .bind(upd.failure_message.as_deref())
            .bind(&upd.raw_payload)
            .bind(upd.processed_at)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to update payment transaction: {e}"))
            })?
            .ok_or_else(|| AppError::NotFound("Payment transaction not found".to_string()))?;
            row.try_into()?
        } else if let Some(new_tx) = tx_to_insert {
            let row = sqlx::query_as::<_, SettlementTxRow>(&format!(
                "INSERT INTO payment_transactions (
                    id, tenant_id, invoice_id, gateway_provider, payment_source, external_payment_id,
                    external_preference_id, checkout_url, status, amount, currency,
                    minor_unit_decimals, payment_method_type, reference, failure_code, failure_message,
                    raw_provider_payload, processed_at, created_at, updated_at
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
                RETURNING {TX_COLS}"
            ))
            .bind(new_tx.id)
            .bind(tenant_id)
            .bind(new_tx.invoice_id)
            .bind(new_tx.gateway_provider.as_str())
            .bind(new_tx.payment_source.as_str())
            .bind(&new_tx.external_payment_id)
            .bind(&new_tx.external_preference_id)
            .bind(&new_tx.checkout_url)
            .bind(new_tx.status.as_str())
            .bind(new_tx.amount)
            .bind(&new_tx.currency)
            .bind(new_tx.minor_unit_decimals)
            .bind(&new_tx.payment_method_type)
            .bind(&new_tx.reference)
            .bind(&new_tx.failure_code)
            .bind(&new_tx.failure_message)
            .bind(&new_tx.raw_provider_payload)
            .bind(new_tx.processed_at)
            .bind(new_tx.created_at)
            .bind(new_tx.updated_at)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to create payment transaction: {e}"))
            })?;
            row.try_into()?
        } else {
            return Err(AppError::InternalServerError(
                "record_payment_settlement requires either tx_to_insert or tx_to_update"
                    .to_string(),
            ));
        };

        // 3. Recompute authoritative paid total & metadata atomically
        let mut next_metadata = inv_row.metadata.clone();
        let mut next_status = current_status;
        let mut next_amount_paid = inv_row.amount_paid;
        let mut next_paid_at = inv_row.paid_at;
        let mut overpayment_amount = 0_i64;
        let mut became_paid = false;

        if persisted_tx.status == PaymentTransactionStatus::Approved {
            let new_approved_sum: i64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(amount), 0)::BIGINT
                 FROM payment_transactions
                 WHERE invoice_id = $1 AND status = 'APPROVED'",
            )
            .bind(invoice_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to recompute approved payments: {e}"))
            })?;

            next_amount_paid = new_approved_sum;
            overpayment_amount = (new_approved_sum - inv_row.total_amount).max(0);

            if let Some(obj) = next_metadata.as_object_mut() {
                // Clear stale checkout link whenever a payment settles on the invoice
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
                current_status,
                InvoiceStatus::Open | InvoiceStatus::PartiallyPaid | InvoiceStatus::Paid
            ) {
                let resolved = InvoiceStatus::resolve_for_amounts(
                    current_status,
                    inv_row.total_amount,
                    next_amount_paid,
                    inv_row.amount_refunded,
                );
                if current_status.can_transition_to(resolved) {
                    next_status = resolved;
                    if resolved == InvoiceStatus::Paid {
                        if current_status != InvoiceStatus::Paid {
                            became_paid = true;
                        }
                        if next_paid_at.is_none() {
                            next_paid_at = Some(Utc::now());
                        }
                    }
                }
            }
        } else if persisted_tx.status == PaymentTransactionStatus::Pending {
            if let Some(ref url) = persisted_tx.checkout_url {
                if let Some(obj) = next_metadata.as_object_mut() {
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

        let updated_inv_row = sqlx::query_as::<_, InvoiceRow>(&format!(
            "UPDATE invoices
             SET status = $2,
                 amount_paid = $3,
                 paid_at = COALESCE($4, paid_at),
                 metadata = $5,
                 updated_at = NOW()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING {INV_COLS}"
        ))
        .bind(invoice_id)
        .bind(next_status.as_str())
        .bind(next_amount_paid)
        .bind(next_paid_at)
        .bind(&next_metadata)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to update invoice settlement: {e}"))
        })?;

        let item_rows = sqlx::query_as::<_, InvoiceItemRow>(&format!(
            "SELECT {ITEM_COLS} FROM invoice_items WHERE invoice_id = $1 ORDER BY created_at ASC"
        ))
        .bind(invoice_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch invoice items: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        let invoice = assemble_invoice(
            updated_inv_row,
            item_rows.into_iter().map(Into::into).collect(),
        )?;

        Ok(AtomicPaymentSettlementResult {
            invoice,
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
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let inv_aggs = sqlx::query_as::<_, InvoiceSummaryAggRow>(
            "SELECT
                 currency,
                 MAX(minor_unit_decimals)::SMALLINT AS minor_unit_decimals,
                 COALESCE(SUM(CASE
                     WHEN status IN ('OPEN', 'PARTIALLY_PAID')
                     THEN GREATEST(total_amount - amount_paid, 0)
                     ELSE 0
                 END), 0)::BIGINT AS pending_amount,
                 COALESCE(SUM(CASE
                     WHEN status IN ('OPEN', 'PARTIALLY_PAID') AND due_at IS NOT NULL AND due_at < NOW()
                     THEN GREATEST(total_amount - amount_paid, 0)
                     ELSE 0
                 END), 0)::BIGINT AS overdue_amount,
                 COUNT(*) FILTER (WHERE status = 'OPEN')::BIGINT AS open_invoices_count,
                 COUNT(*) FILTER (WHERE status = 'PARTIALLY_PAID')::BIGINT AS partially_paid_invoices_count,
                 COUNT(*) FILTER (WHERE status = 'PAID')::BIGINT AS paid_invoices_count,
                 COUNT(*) FILTER (WHERE status IN ('OPEN', 'PARTIALLY_PAID') AND due_at IS NOT NULL AND due_at < NOW())::BIGINT AS overdue_invoices_count
             FROM invoices
             WHERE platform_subscription_id IS NULL
               AND deleted_at IS NULL
             GROUP BY currency",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to aggregate invoice summary: {e}")))?;

        let collected_aggs = sqlx::query_as::<_, CollectedSummaryAggRow>(
            "SELECT
                 pt.currency,
                 MAX(pt.minor_unit_decimals)::SMALLINT AS minor_unit_decimals,
                 COALESCE(SUM(pt.amount), 0)::BIGINT AS collected_in_period
             FROM payment_transactions pt
             JOIN invoices i ON i.id = pt.invoice_id
             WHERE i.platform_subscription_id IS NULL
               AND i.deleted_at IS NULL
               AND pt.status = 'APPROVED'
               AND COALESCE(pt.processed_at, pt.created_at) >= $1
               AND COALESCE(pt.processed_at, pt.created_at) < $2
             GROUP BY pt.currency",
        )
        .bind(period_start)
        .bind(period_end)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to aggregate collected summary: {e}"))
        })?;

        let sub_aggs = sqlx::query_as::<_, SubscriptionSummaryAggRow>(
            "SELECT
                 currency,
                 MAX(minor_unit_decimals)::SMALLINT AS minor_unit_decimals,
                 COUNT(*) FILTER (WHERE status IN ('ACTIVE', 'TRIALING'))::BIGINT AS active_subscriptions_count,
                 COUNT(*) FILTER (WHERE status = 'PAST_DUE')::BIGINT AS past_due_subscriptions_count
             FROM subscriptions
             WHERE deleted_at IS NULL
             GROUP BY currency",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to aggregate subscription summary: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        let mut by_currency: BTreeMap<String, CurrencyBillingSummary> = BTreeMap::new();

        for row in inv_aggs {
            let entry =
                by_currency
                    .entry(row.currency.clone())
                    .or_insert_with(|| CurrencyBillingSummary {
                        currency: row.currency,
                        minor_unit_decimals: row.minor_unit_decimals,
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
            entry.minor_unit_decimals = row.minor_unit_decimals;
            entry.pending_amount = row.pending_amount;
            entry.overdue_amount = row.overdue_amount;
            entry.open_invoices_count = row.open_invoices_count;
            entry.partially_paid_invoices_count = row.partially_paid_invoices_count;
            entry.paid_invoices_count = row.paid_invoices_count;
            entry.overdue_invoices_count = row.overdue_invoices_count;
        }

        for row in collected_aggs {
            let entry =
                by_currency
                    .entry(row.currency.clone())
                    .or_insert_with(|| CurrencyBillingSummary {
                        currency: row.currency,
                        minor_unit_decimals: row.minor_unit_decimals,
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
            entry.collected_in_period = row.collected_in_period;
        }

        for row in sub_aggs {
            let entry =
                by_currency
                    .entry(row.currency.clone())
                    .or_insert_with(|| CurrencyBillingSummary {
                        currency: row.currency,
                        minor_unit_decimals: row.minor_unit_decimals,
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
            entry.active_subscriptions_count = row.active_subscriptions_count;
            entry.past_due_subscriptions_count = row.past_due_subscriptions_count;
        }

        Ok(BillingSummary {
            period: period.to_string(),
            period_start,
            period_end,
            currencies: by_currency.into_values().collect(),
        })
    }
}
