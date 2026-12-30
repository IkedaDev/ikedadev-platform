use ikeda_core::criteria::{
    append_filter_group as core_append_filter_group, append_order_by as core_append_order_by,
    ColumnKind, FilterGroup, OrderBy, ResolvedField,
};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};

fn resolve_stock_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "warehouse_id" => Ok(ResolvedField::new("warehouse_id", ColumnKind::Uuid)),
        "catalog_item_id" => Ok(ResolvedField::new("catalog_item_id", ColumnKind::Uuid)),
        "variant_id" => Ok(ResolvedField::new("variant_id", ColumnKind::Uuid)),
        "on_hand" => Ok(ResolvedField::new("on_hand", ColumnKind::Int64)),
        "reserved" => Ok(ResolvedField::new("reserved", ColumnKind::Int64)),
        "reorder_point" => Ok(ResolvedField::new("reorder_point", ColumnKind::Int64)),
        "allow_backorder" => Ok(ResolvedField::new("allow_backorder", ColumnKind::Bool)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => Err(AppError::BadRequest(format!(
            "Unsupported filter/sort field on stock_levels: '{other}'"
        ))),
    }
}

fn resolve_movement_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "warehouse_id" => Ok(ResolvedField::new("warehouse_id", ColumnKind::Uuid)),
        "catalog_item_id" => Ok(ResolvedField::new("catalog_item_id", ColumnKind::Uuid)),
        "variant_id" => Ok(ResolvedField::new("variant_id", ColumnKind::Uuid)),
        "movement_type" => Ok(ResolvedField::new("movement_type", ColumnKind::Text)),
        "quantity_delta" => Ok(ResolvedField::new("quantity_delta", ColumnKind::Int64)),
        "balance_after" => Ok(ResolvedField::new("balance_after", ColumnKind::Int64)),
        "reason" => Ok(ResolvedField::new("reason", ColumnKind::Text)),
        "reference_type" => Ok(ResolvedField::new("reference_type", ColumnKind::Text)),
        "reference_id" => Ok(ResolvedField::new("reference_id", ColumnKind::Uuid)),
        "actor_id" => Ok(ResolvedField::new("actor_id", ColumnKind::Uuid)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        other => Err(AppError::BadRequest(format!(
            "Unsupported filter/sort field on stock_movements: '{other}'"
        ))),
    }
}

pub fn append_stock_filter<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_stock_field)
}

pub fn append_stock_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(
        qb,
        order_by,
        "updated_at DESC, id ASC",
        &resolve_stock_field,
    )
}

pub fn append_movement_filter<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_movement_field)
}

pub fn append_movement_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(
        qb,
        order_by,
        "created_at DESC, id DESC",
        &resolve_movement_field,
    )
}
