use ikeda_core::criteria::{
    append_filter_group as core_append_filter_group, append_order_by as core_append_order_by,
    resolve_metadata_field, ColumnKind, FilterGroup, OrderBy, ResolvedField,
};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};

fn resolve_subscription_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "subscription_code" => Ok(ResolvedField::new("subscription_code", ColumnKind::Text)),
        "plan_id" => Ok(ResolvedField::new("plan_id", ColumnKind::Uuid)),
        "client_id" => Ok(ResolvedField::new("client_id", ColumnKind::Uuid)),
        "gateway_provider" => Ok(ResolvedField::new("gateway_provider", ColumnKind::Text)),
        "status" => Ok(ResolvedField::new("status", ColumnKind::Text)),
        "amount_snapshot" => Ok(ResolvedField::new("amount_snapshot", ColumnKind::Int64)),
        "discount_amount_snapshot" => Ok(ResolvedField::new(
            "discount_amount_snapshot",
            ColumnKind::Int64,
        )),
        "currency" => Ok(ResolvedField::new("currency", ColumnKind::Text)),
        "applied_offer_id" => Ok(ResolvedField::new("applied_offer_id", ColumnKind::Uuid)),
        "current_period_start" => Ok(ResolvedField::new(
            "current_period_start",
            ColumnKind::Timestamp,
        )),
        "current_period_end" => Ok(ResolvedField::new(
            "current_period_end",
            ColumnKind::Timestamp,
        )),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported filter/sort field on subscriptions: '{other}'"
            )))
        }
    }
}

fn resolve_invoice_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "invoice_number" => Ok(ResolvedField::new("invoice_number", ColumnKind::Text)),
        "client_id" => Ok(ResolvedField::new("client_id", ColumnKind::Uuid)),
        "subscription_id" => Ok(ResolvedField::new("subscription_id", ColumnKind::Uuid)),
        "platform_subscription_id" => Ok(ResolvedField::new(
            "platform_subscription_id",
            ColumnKind::Uuid,
        )),
        "booking_id" => Ok(ResolvedField::new("booking_id", ColumnKind::Uuid)),
        "status" => Ok(ResolvedField::new("status", ColumnKind::Text)),
        "currency" => Ok(ResolvedField::new("currency", ColumnKind::Text)),
        "subtotal" => Ok(ResolvedField::new("subtotal", ColumnKind::Int64)),
        "discount_total" => Ok(ResolvedField::new("discount_total", ColumnKind::Int64)),
        "tax_total" => Ok(ResolvedField::new("tax_total", ColumnKind::Int64)),
        "total_amount" => Ok(ResolvedField::new("total_amount", ColumnKind::Int64)),
        "amount_paid" => Ok(ResolvedField::new("amount_paid", ColumnKind::Int64)),
        "due_at" => Ok(ResolvedField::new("due_at", ColumnKind::Timestamp)),
        "paid_at" => Ok(ResolvedField::new("paid_at", ColumnKind::Timestamp)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported filter/sort field on invoices: '{other}'"
            )))
        }
    }
}

pub fn append_subscription_filter<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_subscription_field)
}

pub fn append_subscription_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(qb, order_by, "created_at DESC", &resolve_subscription_field)
}

pub fn append_invoice_filter<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_invoice_field)
}

pub fn append_invoice_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(qb, order_by, "created_at DESC", &resolve_invoice_field)
}
