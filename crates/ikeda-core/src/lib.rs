//! # Ikeda Core
//!
//! Shared core library for the `ikedadev-platform` microservices ecosystem.
//! Provides uniform API responses, centralized error handling, multi-tenant
//! request context extraction, and dynamic criteria filtering.

pub mod criteria;
pub mod crypto;
#[cfg(feature = "sqlx")]
pub mod database;
pub mod error;
pub mod http_cache;
pub mod money;
pub mod observability;
pub mod prelude;
pub mod response;
pub mod runtime;
pub mod tenant;
pub mod webhooks;

pub use criteria::{
    Criteria, FilterCondition, FilterGroup, FilterOperator, FilterRule, OrderBy, OrderDirection,
    Pagination,
};
pub use crypto::{AesGcmSecretCipher, SECRET_ENVELOPE_VERSION};
#[cfg(feature = "sqlx")]
pub use database::{begin_tenant_tx, create_pool, DatabaseConfig};
pub use error::{AppError, ValidationErrorDetail};
pub use http_cache::{build_etag, etag_matches};
pub use money::{
    calculate_line_monetary_breakdown, calculate_tax_on_amount, ensure_consistent_currency,
    minor_unit_decimals_for, CurrencyCode, MonetaryBreakdown,
};
pub use observability::{http_trace_layer, init_tracing, request_id_layer, REQUEST_ID_HEADER};
pub use response::{ApiResponse, PaginatedApiResponse, PaginationMeta};
pub use runtime::{shutdown_signal, RouterOptions, SharedAuth};
pub use tenant::{ActorType, AuthSource, CustomerContext, TenantContext};
