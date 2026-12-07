use ikeda_core::criteria::{
    append_filter_group as core_append_filter_group, append_order_by as core_append_order_by,
    resolve_metadata_field, ColumnKind, FilterGroup, OrderBy, ResolvedField,
};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};

fn resolve_delivery_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "target_tenant_id" => Ok(ResolvedField::new("target_tenant_id", ColumnKind::Uuid)),
        "provider" => Ok(ResolvedField::new("provider", ColumnKind::Text)),
        "status" => Ok(ResolvedField::new("status", ColumnKind::Text)),
        "from_email" => Ok(ResolvedField::new("from_email", ColumnKind::Text)),
        "to_emails" => Ok(ResolvedField::new("to_emails", ColumnKind::TextArray)),
        "subject" => Ok(ResolvedField::new("subject", ColumnKind::Text)),
        "template_key" => Ok(ResolvedField::new("template_key", ColumnKind::Text)),
        "idempotency_key" => Ok(ResolvedField::new("idempotency_key", ColumnKind::Text)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "sent_at" => Ok(ResolvedField::new("sent_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported filter/sort field on email deliveries: '{other}'"
            )))
        }
    }
}

pub fn append_delivery_filter<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    core_append_filter_group(qb, group, &resolve_delivery_field)
}

pub fn append_delivery_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(qb, order_by, "created_at DESC", &resolve_delivery_field)
}
