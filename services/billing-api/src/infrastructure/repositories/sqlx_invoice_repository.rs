use crate::domain::models::{Invoice, InvoiceItem, InvoiceStatus};
use crate::domain::repositories::InvoiceRepository;
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql::{
    append_invoice_filter, append_invoice_order_by,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::collections::HashMap;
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
}
