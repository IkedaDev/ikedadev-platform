use crate::application::rbac::{
    require_billing_read, require_billing_write, require_platform_admin,
};
use crate::domain::models::{BillingSummary, Invoice, InvoiceItem, InvoiceStatus};
use crate::domain::repositories::{IdempotencyRepository, InvoiceRepository};
use crate::domain::services::{
    calculate_invoice_totals, generate_invoice_number, hash_request_payload, InvoiceItemInput,
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateInvoiceCommand {
    #[serde(default)]
    pub client_id: Option<Uuid>,
    #[serde(default)]
    pub subscription_id: Option<Uuid>,
    #[serde(default)]
    pub platform_subscription_id: Option<Uuid>,
    #[serde(default)]
    pub booking_id: Option<Uuid>,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default = "default_open_status")]
    pub status: InvoiceStatus,
    #[serde(default)]
    pub due_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default = "default_json_obj")]
    pub metadata: serde_json::Value,
    pub items: Vec<InvoiceItemInput>,
}

fn default_currency() -> String {
    "CLP".to_string()
}

const fn default_open_status() -> InvoiceStatus {
    InvoiceStatus::Open
}

fn default_json_obj() -> serde_json::Value {
    serde_json::json!({})
}

pub struct InvoiceUseCases {
    invoice_repo: Arc<dyn InvoiceRepository>,
    idempotency_repo: Arc<dyn IdempotencyRepository>,
}

impl InvoiceUseCases {
    #[must_use]
    pub fn new(
        invoice_repo: Arc<dyn InvoiceRepository>,
        idempotency_repo: Arc<dyn IdempotencyRepository>,
    ) -> Self {
        Self {
            invoice_repo,
            idempotency_repo,
        }
    }

    pub async fn create(
        &self,
        ctx: &TenantContext,
        cmd: CreateInvoiceCommand,
        idempotency_key: Option<&str>,
    ) -> Result<Invoice, AppError> {
        require_billing_write(ctx)?;

        let touches_platform_subscription = cmd.platform_subscription_id.is_some()
            || cmd
                .metadata
                .as_object()
                .is_some_and(|m| m.contains_key("platform_subscription_tenant_id"));
        if touches_platform_subscription {
            require_platform_admin(ctx)?;
        }

        if !matches!(cmd.status, InvoiceStatus::Draft | InvoiceStatus::Open) {
            return Err(AppError::BadRequest(
                "New invoices can only be created with status DRAFT or OPEN".to_string(),
            ));
        }

        let req_hash = if idempotency_key.is_some() {
            Some(hash_request_payload(&cmd)?)
        } else {
            None
        };

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            if let Some(existing) = self.idempotency_repo.find(ctx.tenant_id, key).await? {
                if existing.request_hash != *hash {
                    return Err(AppError::Conflict(
                        "Idempotency-Key already used with a different request payload".to_string(),
                    ));
                }
                let cached: Invoice =
                    serde_json::from_value(existing.response_body).map_err(|e| {
                        AppError::InternalServerError(format!(
                            "Failed to decode cached idempotent invoice: {e}"
                        ))
                    })?;
                return Ok(cached);
            }
        }

        let totals = calculate_invoice_totals(&cmd.currency, &cmd.items)?;
        let now = Utc::now();
        let invoice_id = Uuid::new_v4();

        let items: Vec<InvoiceItem> = cmd
            .items
            .into_iter()
            .zip(totals.line_breakdowns)
            .map(|(input, breakdown)| InvoiceItem {
                id: Uuid::new_v4(),
                tenant_id: ctx.tenant_id,
                invoice_id,
                source_item_id: input.source_item_id,
                source_variant_id: input.source_variant_id,
                applied_offer_id: input.applied_offer_id,
                description_snapshot: input.description_snapshot.trim().to_string(),
                sku_snapshot: input.sku_snapshot,
                quantity: input.quantity,
                unit_price_snapshot: input.unit_price_snapshot,
                discount_amount_snapshot: input.discount_amount_snapshot,
                tax_rate_bps: input.tax_rate_bps,
                tax_included: input.tax_included,
                line_subtotal: breakdown.net_amount,
                line_tax: breakdown.tax_amount,
                line_total: breakdown.gross_amount,
                metadata: input.metadata.unwrap_or_else(|| serde_json::json!({})),
                created_at: now,
            })
            .collect();

        let invoice = Invoice {
            id: invoice_id,
            tenant_id: ctx.tenant_id,
            invoice_number: generate_invoice_number(now, invoice_id),
            client_id: cmd.client_id,
            subscription_id: cmd.subscription_id,
            platform_subscription_id: cmd.platform_subscription_id,
            booking_id: cmd.booking_id,
            status: cmd.status,
            currency: totals.currency.into_inner(),
            minor_unit_decimals: totals.minor_unit_decimals,
            subtotal: totals.subtotal,
            discount_total: totals.discount_total,
            tax_total: totals.tax_total,
            total_amount: totals.total_amount,
            amount_paid: 0,
            amount_refunded: 0,
            due_at: cmd.due_at,
            paid_at: None,
            voided_at: None,
            notes: cmd.notes,
            metadata: cmd.metadata,
            items,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created = self.invoice_repo.create(ctx.tenant_id, &invoice).await?;

        if let (Some(key), Some(ref hash)) = (idempotency_key, &req_hash) {
            let body = serde_json::to_value(&created).map_err(|e| {
                AppError::InternalServerError(format!("Failed to serialize invoice: {e}"))
            })?;
            self.idempotency_repo
                .save(
                    ctx.tenant_id,
                    key,
                    hash,
                    201,
                    &body,
                    Utc::now() + Duration::hours(24),
                )
                .await?;
        }

        Ok(created)
    }

    pub async fn get_by_id(&self, ctx: &TenantContext, id: Uuid) -> Result<Invoice, AppError> {
        require_billing_read(ctx)?;
        self.invoice_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))
    }

    pub async fn search(
        &self,
        ctx: &TenantContext,
        criteria: Criteria,
    ) -> Result<(Vec<Invoice>, u64), AppError> {
        require_billing_read(ctx)?;
        self.invoice_repo.search(ctx.tenant_id, &criteria).await
    }

    pub async fn void_invoice(&self, ctx: &TenantContext, id: Uuid) -> Result<Invoice, AppError> {
        require_billing_write(ctx)?;
        let invoice = self
            .invoice_repo
            .find_by_id(ctx.tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Invoice not found".to_string()))?;

        if invoice.amount_paid > 0 {
            return Err(AppError::Conflict(
                "Cannot void an invoice that already has approved payments; issue a refund instead"
                    .to_string(),
            ));
        }

        let next = invoice.status.transition_to(InvoiceStatus::Void)?;
        self.invoice_repo
            .update_status(
                ctx.tenant_id,
                invoice.id,
                next,
                invoice.amount_paid,
                invoice.amount_refunded,
                invoice.paid_at,
                Some(Utc::now()),
            )
            .await
    }

    pub async fn get_summary(
        &self,
        ctx: &TenantContext,
        month: Option<&str>,
    ) -> Result<BillingSummary, AppError> {
        require_billing_read(ctx)?;
        let (period, period_start, period_end) = parse_summary_period(month, Utc::now())?;
        self.invoice_repo
            .get_billing_summary(ctx.tenant_id, &period, period_start, period_end)
            .await
    }
}

/// Strictly validates an optional `YYYY-MM` period query parameter (`422` if malformed)
/// and returns `(period_label, period_start_inclusive, period_end_exclusive)` in UTC.
pub fn parse_summary_period(
    month: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(String, DateTime<Utc>, DateTime<Utc>), AppError> {
    let (year, month_num) = match month.map(str::trim).filter(|s| !s.is_empty()) {
        None => (now.year(), now.month()),
        Some(raw) => {
            let parts: Vec<&str> = raw.split('-').collect();
            if parts.len() != 2 || parts[0].len() != 4 || parts[1].len() != 2 {
                return Err(AppError::validation(
                    "Invalid month parameter",
                    [ValidationErrorDetail::new(
                        "month",
                        "month must be formatted as YYYY-MM (e.g. 2026-12)",
                    )],
                ));
            }
            let year = parts[0].parse::<i32>().map_err(|_| {
                AppError::validation(
                    "Invalid month parameter",
                    [ValidationErrorDetail::new(
                        "month",
                        "Year must be a valid 4-digit integer",
                    )],
                )
            })?;
            let month_num = parts[1].parse::<u32>().map_err(|_| {
                AppError::validation(
                    "Invalid month parameter",
                    [ValidationErrorDetail::new(
                        "month",
                        "Month must be between 01 and 12",
                    )],
                )
            })?;
            if !(2000..=2100).contains(&year) || !(1..=12).contains(&month_num) {
                return Err(AppError::validation(
                    "Invalid month parameter",
                    [ValidationErrorDetail::new(
                        "month",
                        "month must be a valid YYYY-MM between 2000-01 and 2100-12",
                    )],
                ));
            }
            (year, month_num)
        }
    };

    let start_naive = NaiveDate::from_ymd_opt(year, month_num, 1)
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .ok_or_else(|| {
            AppError::validation(
                "Invalid month parameter",
                [ValidationErrorDetail::new(
                    "month",
                    "Invalid calendar month",
                )],
            )
        })?;
    let (next_year, next_month) = if month_num == 12 {
        (year + 1, 1)
    } else {
        (year, month_num + 1)
    };
    let end_naive = NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .ok_or_else(|| {
            AppError::validation(
                "Invalid month parameter",
                [ValidationErrorDetail::new(
                    "month",
                    "Invalid next calendar month",
                )],
            )
        })?;

    let period = format!("{year:04}-{month_num:02}");
    let period_start = Utc.from_utc_datetime(&start_naive);
    let period_end = Utc.from_utc_datetime(&end_naive);
    Ok((period, period_start, period_end))
}
