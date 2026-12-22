use ikeda_core::criteria::{
    append_filter_group as core_append_filter_group, append_order_by as core_append_order_by,
    resolve_metadata_field, ColumnKind, FilterGroup, OrderBy, ResolvedField,
};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};

/// Strict whitelist of filterable/sortable columns on `offers` (plus safe `metadata.<key>`).
fn resolve_offer_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "offer_type" => Ok(ResolvedField::new("offer_type", ColumnKind::Text)),
        "code" => Ok(ResolvedField::new("code", ColumnKind::Text)),
        "name" => Ok(ResolvedField::new("name", ColumnKind::Text)),
        "discount_type" => Ok(ResolvedField::new("discount_type", ColumnKind::Text)),
        "discount_value" => Ok(ResolvedField::new("discount_value", ColumnKind::Int64)),
        "max_discount_amount" => Ok(ResolvedField::new("max_discount_amount", ColumnKind::Int64)),
        "currency" => Ok(ResolvedField::new("currency", ColumnKind::Text)),
        "starts_at" => Ok(ResolvedField::new("starts_at", ColumnKind::Timestamp)),
        "ends_at" => Ok(ResolvedField::new("ends_at", ColumnKind::Timestamp)),
        "min_subtotal_amount" => Ok(ResolvedField::new("min_subtotal_amount", ColumnKind::Int64)),
        "max_redemptions" => Ok(ResolvedField::new("max_redemptions", ColumnKind::Int32)),
        "max_redemptions_per_client" => Ok(ResolvedField::new(
            "max_redemptions_per_client",
            ColumnKind::Int32,
        )),
        "priority" => Ok(ResolvedField::new("priority", ColumnKind::Int32)),
        "is_stackable" => Ok(ResolvedField::new("is_stackable", ColumnKind::Bool)),
        "is_public" => Ok(ResolvedField::new("is_public", ColumnKind::Bool)),
        "is_active" => Ok(ResolvedField::new("is_active", ColumnKind::Bool)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported filter/sort field on offers: '{other}'"
            )))
        }
    }
}

pub fn append_filter_group<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_offer_field)
}

pub fn append_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(
        qb,
        order_by,
        "priority DESC, created_at DESC",
        &resolve_offer_field,
    )
}
