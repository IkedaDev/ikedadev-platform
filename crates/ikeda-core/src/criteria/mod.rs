pub mod filter;
pub mod operator;
pub mod order;
pub mod pagination;

#[cfg(feature = "sqlx")]
pub mod sqlx_builder;

#[cfg(test)]
mod tests;

pub use filter::{Criteria, FilterCondition, FilterGroup, FilterRule};
pub use operator::FilterOperator;
pub use order::{OrderBy, OrderDirection};
pub use pagination::{Pagination, DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, MAX_OFFSET};

#[cfg(feature = "sqlx")]
pub use sqlx_builder::{
    append_filter_group, append_filter_group_with_custom, append_order_by, escape_like_pattern,
    resolve_metadata_field, value_as_string, ColumnKind, CustomConditionOutcome, ResolvedField,
    MAX_FILTER_DEPTH, MAX_IN_VALUES, MAX_METADATA_KEY_LEN, MAX_ORDER_BY_FIELDS,
    MAX_TOTAL_CONDITIONS,
};
