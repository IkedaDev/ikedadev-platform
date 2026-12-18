use crate::domain::models::is_valid_option_key;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::{
    append_filter_group as core_append_filter_group, append_order_by as core_append_order_by,
    resolve_metadata_field, ColumnKind, FilterCondition, FilterGroup, FilterOperator, FilterRule,
    OrderBy, ResolvedField, MAX_FILTER_DEPTH, MAX_IN_VALUES, MAX_TOTAL_CONDITIONS,
};
use ikeda_core::error::AppError;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

/// Validates and maps a `catalog_items` API field name (whitelisted column or `metadata.<key>`)
/// to a safe SQL expression.
fn resolve_catalog_item_field(field: &str) -> Result<ResolvedField, AppError> {
    match field.trim() {
        "id" => Ok(ResolvedField::new("id", ColumnKind::Uuid)),
        "category_id" => Ok(ResolvedField::new("category_id", ColumnKind::Uuid)),
        "item_type" => Ok(ResolvedField::new("item_type", ColumnKind::Text)),
        "sku" => Ok(ResolvedField::new("sku", ColumnKind::Text)),
        "name" => Ok(ResolvedField::new("name", ColumnKind::Text)),
        "description" => Ok(ResolvedField::new("description", ColumnKind::Text)),
        "base_price" => Ok(ResolvedField::new("base_price", ColumnKind::Int64)),
        "currency" => Ok(ResolvedField::new("currency", ColumnKind::Text)),
        "tax_rate_bps" => Ok(ResolvedField::new("tax_rate_bps", ColumnKind::Int32)),
        "tax_included" => Ok(ResolvedField::new("tax_included", ColumnKind::Bool)),
        "duration_minutes" => Ok(ResolvedField::new("duration_minutes", ColumnKind::Int32)),
        "is_active" => Ok(ResolvedField::new("is_active", ColumnKind::Bool)),
        "created_at" => Ok(ResolvedField::new("created_at", ColumnKind::Timestamp)),
        "updated_at" => Ok(ResolvedField::new("updated_at", ColumnKind::Timestamp)),
        other => {
            if let Some(res) = resolve_metadata_field(other) {
                return res;
            }
            Err(AppError::BadRequest(format!(
                "Unsupported filter/sort field on catalog_items: '{other}'"
            )))
        }
    }
}

/// Parses and validates a `variant_attributes.<key>` field name (anti-SQLi).
///
/// Returns `None` if `field` does not start with `"variant_attributes."`.
/// Returns `Some(Err(AppError::BadRequest))` if `<key>` does not strictly match `[a-z0-9_-]` (1..=40 chars).
pub fn parse_variant_attribute_key(field: &str) -> Option<Result<String, AppError>> {
    let key = field.trim().strip_prefix("variant_attributes.")?;
    if is_valid_option_key(key) {
        Some(Ok(key.to_string()))
    } else {
        Some(Err(AppError::BadRequest(format!(
            "Invalid variant attribute key in filter: '{key}'"
        ))))
    }
}

fn escape_like_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn value_as_string(val: &serde_json::Value, field: &str) -> Result<String, AppError> {
    match val {
        serde_json::Value::String(s) => Ok(s.clone()),
        serde_json::Value::Number(n) => Ok(n.to_string()),
        serde_json::Value::Bool(b) => Ok(b.to_string()),
        _ => Err(AppError::BadRequest(format!(
            "Field '{field}' expects a scalar string/number/boolean value"
        ))),
    }
}

fn bind_typed_value(
    qb: &mut QueryBuilder<'_, Postgres>,
    kind: ColumnKind,
    val: &serde_json::Value,
    field: &str,
) -> Result<(), AppError> {
    match kind {
        ColumnKind::Text => {
            qb.push_bind(value_as_string(val, field)?);
        }
        ColumnKind::TextArray => {
            return Err(AppError::BadRequest(format!(
                "Direct scalar binding is not supported for array field '{field}'"
            )));
        }
        ColumnKind::Int64 => {
            let n = val.as_i64().ok_or_else(|| {
                AppError::BadRequest(format!("Field '{field}' expects an integer value"))
            })?;
            qb.push_bind(n);
        }
        ColumnKind::Int32 => {
            let n = val
                .as_i64()
                .and_then(|v| i32::try_from(v).ok())
                .ok_or_else(|| {
                    AppError::BadRequest(format!("Field '{field}' expects a 32-bit integer value"))
                })?;
            qb.push_bind(n);
        }
        ColumnKind::Bool => {
            let b = val.as_bool().ok_or_else(|| {
                AppError::BadRequest(format!("Field '{field}' expects a boolean value"))
            })?;
            qb.push_bind(b);
        }
        ColumnKind::Uuid => {
            let s = val.as_str().ok_or_else(|| {
                AppError::BadRequest(format!("Field '{field}' expects a UUID string"))
            })?;
            let id = Uuid::parse_str(s.trim()).map_err(|_| {
                AppError::BadRequest(format!("Field '{field}' contains invalid UUID: '{s}'"))
            })?;
            qb.push_bind(id);
        }
        ColumnKind::Timestamp => {
            let s = val.as_str().ok_or_else(|| {
                AppError::BadRequest(format!(
                    "Field '{field}' expects an ISO-8601 timestamp string"
                ))
            })?;
            let dt = DateTime::parse_from_rfc3339(s.trim())
                .map(|d| d.with_timezone(&Utc))
                .map_err(|_| {
                    AppError::BadRequest(format!(
                        "Field '{field}' contains invalid RFC3339 timestamp: '{s}'"
                    ))
                })?;
            qb.push_bind(dt);
        }
    }
    Ok(())
}

fn append_standard_condition(
    qb: &mut QueryBuilder<'_, Postgres>,
    cond: &FilterCondition,
) -> Result<(), AppError> {
    let resolved = resolve_catalog_item_field(&cond.field)?;

    match cond.operator {
        FilterOperator::IsNull => {
            qb.push(resolved.sql_expr);
            qb.push(" IS NULL");
        }
        FilterOperator::IsNotNull => {
            qb.push(resolved.sql_expr);
            qb.push(" IS NOT NULL");
        }
        FilterOperator::Contains | FilterOperator::StartsWith | FilterOperator::EndsWith => {
            if resolved.kind != ColumnKind::Text {
                return Err(AppError::BadRequest(format!(
                    "Operator {:?} is only supported on text/metadata fields (field '{}')",
                    cond.operator, cond.field
                )));
            }
            let raw = value_as_string(&cond.value, &cond.field)?;
            let escaped = escape_like_pattern(&raw);
            let pattern = match cond.operator {
                FilterOperator::Contains => format!("%{escaped}%"),
                FilterOperator::StartsWith => format!("{escaped}%"),
                FilterOperator::EndsWith => format!("%{escaped}"),
                _ => escaped,
            };
            qb.push(resolved.sql_expr);
            qb.push(" ILIKE ");
            qb.push_bind(pattern);
            qb.push(r" ESCAPE '\'");
        }
        FilterOperator::In | FilterOperator::NotIn => {
            let arr = cond.value.as_array().ok_or_else(|| {
                AppError::BadRequest(format!(
                    "Operator {:?} requires an array value for field '{}'",
                    cond.operator, cond.field
                ))
            })?;
            if arr.len() > MAX_IN_VALUES {
                return Err(AppError::BadRequest(format!(
                    "Operator {:?} exceeds maximum allowed array size of {MAX_IN_VALUES} for field '{}'",
                    cond.operator, cond.field
                )));
            }
            if arr.is_empty() {
                qb.push(if cond.operator == FilterOperator::In {
                    "FALSE"
                } else {
                    "TRUE"
                });
                return Ok(());
            }
            qb.push(resolved.sql_expr);
            qb.push(if cond.operator == FilterOperator::In {
                " IN ("
            } else {
                " NOT IN ("
            });
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    qb.push(", ");
                }
                bind_typed_value(qb, resolved.kind, item, &cond.field)?;
            }
            qb.push(")");
        }
        FilterOperator::Eq
        | FilterOperator::Neq
        | FilterOperator::Gt
        | FilterOperator::Gte
        | FilterOperator::Lt
        | FilterOperator::Lte => {
            let op_sql = match cond.operator {
                FilterOperator::Eq => " = ",
                FilterOperator::Neq => " != ",
                FilterOperator::Gt => " > ",
                FilterOperator::Gte => " >= ",
                FilterOperator::Lt => " < ",
                FilterOperator::Lte => " <= ",
                _ => " = ",
            };
            qb.push(resolved.sql_expr);
            qb.push(op_sql);
            bind_typed_value(qb, resolved.kind, &cond.value, &cond.field)?;
        }
    }

    Ok(())
}

fn append_variant_attribute_condition(
    qb: &mut QueryBuilder<'_, Postgres>,
    attr_key: String,
    cond: &FilterCondition,
) -> Result<(), AppError> {
    const EXISTS_PREFIX: &str = "EXISTS (SELECT 1 FROM catalog_item_variants v \
         WHERE v.item_id = catalog_items.id \
         AND v.tenant_id = catalog_items.tenant_id \
         AND v.deleted_at IS NULL \
         AND v.is_active = true \
         AND v.attributes ->> ";

    match cond.operator {
        FilterOperator::IsNull => {
            qb.push("NOT ");
            qb.push(EXISTS_PREFIX);
            qb.push_bind(attr_key);
            qb.push(" IS NOT NULL)");
        }
        FilterOperator::IsNotNull => {
            qb.push(EXISTS_PREFIX);
            qb.push_bind(attr_key);
            qb.push(" IS NOT NULL)");
        }
        FilterOperator::Contains | FilterOperator::StartsWith | FilterOperator::EndsWith => {
            let raw = value_as_string(&cond.value, &cond.field)?;
            let escaped = escape_like_pattern(&raw);
            let pattern = match cond.operator {
                FilterOperator::Contains => format!("%{escaped}%"),
                FilterOperator::StartsWith => format!("{escaped}%"),
                FilterOperator::EndsWith => format!("%{escaped}"),
                _ => escaped,
            };
            qb.push(EXISTS_PREFIX);
            qb.push_bind(attr_key);
            qb.push(" ILIKE ");
            qb.push_bind(pattern);
            qb.push(r" ESCAPE '\')");
        }
        FilterOperator::In | FilterOperator::NotIn => {
            let arr = cond.value.as_array().ok_or_else(|| {
                AppError::BadRequest(format!(
                    "Operator {:?} requires an array value for field '{}'",
                    cond.operator, cond.field
                ))
            })?;
            if arr.len() > MAX_IN_VALUES {
                return Err(AppError::BadRequest(format!(
                    "Operator {:?} exceeds maximum allowed array size of {MAX_IN_VALUES} for field '{}'",
                    cond.operator, cond.field
                )));
            }
            if arr.is_empty() {
                qb.push(if cond.operator == FilterOperator::In {
                    "FALSE"
                } else {
                    "TRUE"
                });
                return Ok(());
            }
            qb.push(EXISTS_PREFIX);
            qb.push_bind(attr_key);
            qb.push(if cond.operator == FilterOperator::In {
                " IN ("
            } else {
                " NOT IN ("
            });
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    qb.push(", ");
                }
                let val = value_as_string(item, &cond.field)?;
                qb.push_bind(val);
            }
            qb.push("))");
        }
        FilterOperator::Eq
        | FilterOperator::Neq
        | FilterOperator::Gt
        | FilterOperator::Gte
        | FilterOperator::Lt
        | FilterOperator::Lte => {
            let op_sql = match cond.operator {
                FilterOperator::Eq => " = ",
                FilterOperator::Neq => " != ",
                FilterOperator::Gt => " > ",
                FilterOperator::Gte => " >= ",
                FilterOperator::Lt => " < ",
                FilterOperator::Lte => " <= ",
                _ => " = ",
            };
            let val = value_as_string(&cond.value, &cond.field)?;
            qb.push(EXISTS_PREFIX);
            qb.push_bind(attr_key);
            qb.push(op_sql);
            qb.push_bind(val);
            qb.push(")");
        }
    }

    Ok(())
}

fn contains_variant_attr_filter(group: &FilterGroup) -> bool {
    let rules = match group {
        FilterGroup::And(r) | FilterGroup::Or(r) => r,
    };
    rules.iter().any(|rule| match rule {
        FilterRule::Condition(c) => c.field.trim().starts_with("variant_attributes."),
        FilterRule::Group(nested) => contains_variant_attr_filter(nested),
    })
}

fn append_filter_group_recursive(
    qb: &mut QueryBuilder<'_, Postgres>,
    group: &FilterGroup,
    depth: usize,
    total_conditions: &mut usize,
) -> Result<(), AppError> {
    if depth > MAX_FILTER_DEPTH {
        return Err(AppError::BadRequest(format!(
            "Filter nesting exceeds maximum allowed depth of {MAX_FILTER_DEPTH}"
        )));
    }

    let (conjunction, rules) = match group {
        FilterGroup::And(and) => (" AND ", and),
        FilterGroup::Or(or) => (" OR ", or),
    };

    if rules.is_empty() {
        qb.push("TRUE");
        return Ok(());
    }

    qb.push("(");
    for (idx, rule) in rules.iter().enumerate() {
        if idx > 0 {
            qb.push(conjunction);
        }
        *total_conditions += 1;
        if *total_conditions > MAX_TOTAL_CONDITIONS {
            return Err(AppError::BadRequest(format!(
                "Filter exceeds maximum allowed rule count of {MAX_TOTAL_CONDITIONS}"
            )));
        }
        match rule {
            FilterRule::Condition(cond) => {
                if let Some(attr_res) = parse_variant_attribute_key(&cond.field) {
                    let attr_key = attr_res?;
                    append_variant_attribute_condition(qb, attr_key, cond)?;
                } else {
                    append_standard_condition(qb, cond)?;
                }
            }
            FilterRule::Group(nested) => {
                append_filter_group_recursive(qb, nested, depth + 1, total_conditions)?;
            }
        }
    }
    qb.push(")");
    Ok(())
}

/// Appends a recursive `FilterGroup` (`AND`/`OR`) to an active `QueryBuilder` using the `catalog_items` whitelist,
/// plus parameterized `EXISTS` subqueries for `variant_attributes.<key>`.
pub fn append_filter_group<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    group: &'a FilterGroup,
) -> Result<(), AppError> {
    if !contains_variant_attr_filter(group) {
        return core_append_filter_group(qb, group, &resolve_catalog_item_field);
    }
    let mut total_conditions = 0usize;
    append_filter_group_recursive(qb, group, 0, &mut total_conditions)
}

/// Appends validated `ORDER BY` clauses to the query builder (defaults to `created_at DESC`).
pub fn append_order_by(
    qb: &mut QueryBuilder<'_, Postgres>,
    order_by: &[OrderBy],
) -> Result<(), AppError> {
    core_append_order_by(qb, order_by, "created_at DESC", &resolve_catalog_item_field)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_variant_attributes_sql_and_anti_sqli() {
        let group = FilterGroup::And(vec![
            FilterRule::Condition(FilterCondition::new(
                "item_type",
                FilterOperator::Eq,
                json!("PRODUCT"),
            )),
            FilterRule::Condition(FilterCondition::new(
                "variant_attributes.color",
                FilterOperator::Eq,
                json!("Negro"),
            )),
            FilterRule::Condition(FilterCondition::new(
                "variant_attributes.talla",
                FilterOperator::In,
                json!(["S", "M"]),
            )),
        ]);

        let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new("SELECT 1 WHERE ");
        append_filter_group(&mut qb, &group).unwrap();
        let sql = qb.sql();
        assert!(sql.contains("item_type = $1"));
        assert!(sql.contains(
            "EXISTS (SELECT 1 FROM catalog_item_variants v WHERE v.item_id = catalog_items.id AND v.tenant_id = catalog_items.tenant_id AND v.deleted_at IS NULL AND v.is_active = true AND v.attributes ->> $2 = $3)"
        ));
        assert!(sql.contains("v.attributes ->> $4 IN ($5, $6)"));

        // Reject SQL injection / invalid keys
        for bad_field in [
            "variant_attributes.",
            "variant_attributes.color' OR '1'='1",
            "variant_attributes.Color",
            "variant_attributes.foo; DROP TABLE catalog_items--",
            &format!("variant_attributes.{}", "a".repeat(41)),
        ] {
            let bad_group = FilterGroup::And(vec![FilterRule::Condition(FilterCondition::new(
                bad_field,
                FilterOperator::Eq,
                json!("x"),
            ))]);
            let mut qb_bad: QueryBuilder<'_, Postgres> = QueryBuilder::new("SELECT 1 WHERE ");
            assert!(
                matches!(
                    append_filter_group(&mut qb_bad, &bad_group),
                    Err(AppError::BadRequest(_))
                ),
                "Expected BadRequest for '{bad_field}'"
            );
        }

        // Reject variant_attributes.* in ORDER BY
        let mut qb_ord: QueryBuilder<'_, Postgres> = QueryBuilder::new("SELECT 1");
        assert!(matches!(
            append_order_by(&mut qb_ord, &[OrderBy::asc("variant_attributes.color")]),
            Err(AppError::BadRequest(_))
        ));
    }
}
