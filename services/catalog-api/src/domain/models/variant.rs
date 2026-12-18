use super::catalog_item::{is_valid_option_key, validate_image_url};
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of key-value attribute pairs per variant.
pub const MAX_VARIANT_ATTRIBUTES: usize = 10;

/// Maximum character length allowed for a variant attribute value.
pub const MAX_VARIANT_ATTR_VALUE_LEN: usize = 100;

/// Maximum serialized JSON byte size for variant `attributes`.
pub const MAX_VARIANT_ATTRIBUTES_JSON_BYTES: usize = 4_096;

/// Validates and normalizes structured variant attributes (`key` matching `[a-z0-9_-]`,
/// non-empty trimmed string values, bounded count and JSON byte size).
pub fn validate_variant_attributes(
    attrs: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, AppError> {
    if attrs.len() > MAX_VARIANT_ATTRIBUTES {
        return Err(AppError::BadRequest(format!(
            "Variant 'attributes' supports at most {MAX_VARIANT_ATTRIBUTES} entries (received {})",
            attrs.len()
        )));
    }

    let mut normalized = BTreeMap::new();
    for (raw_key, raw_val) in attrs {
        let key = raw_key.trim().to_string();
        if !is_valid_option_key(&key) {
            return Err(AppError::BadRequest(format!(
                "Variant attribute key '{key}' must be 1..=40 chars matching [a-z0-9_-]"
            )));
        }

        let val = raw_val.trim().to_string();
        if val.is_empty() || val.chars().count() > MAX_VARIANT_ATTR_VALUE_LEN {
            return Err(AppError::BadRequest(format!(
                "Variant attribute '{key}' value must be 1..={MAX_VARIANT_ATTR_VALUE_LEN} characters"
            )));
        }

        if normalized.insert(key.clone(), val).is_some() {
            return Err(AppError::BadRequest(format!(
                "Variant 'attributes' contains duplicate key '{key}'"
            )));
        }
    }

    let serialized_len = serde_json::to_vec(&normalized)
        .map_err(|e| AppError::BadRequest(format!("Invalid variant attributes JSON: {e}")))?
        .len();
    if serialized_len > MAX_VARIANT_ATTRIBUTES_JSON_BYTES {
        return Err(AppError::BadRequest(format!(
            "Variant 'attributes' exceeds maximum serialized size of {MAX_VARIANT_ATTRIBUTES_JSON_BYTES} bytes"
        )));
    }

    Ok(normalized)
}

/// Configurable variant of a `CatalogItem` (e.g. "60 min", "Negro / M").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CatalogItemVariant {
    /// Unique variant identifier.
    pub id: Uuid,
    /// Owning tenant identifier.
    pub tenant_id: Uuid,
    /// Parent catalog item identifier.
    pub item_id: Uuid,
    /// Variant display name.
    pub name: String,
    /// Optional SKU unique per tenant among active variants.
    pub sku: Option<String>,
    /// Optional price override in minimal currency units (`>= 0`).
    pub price_override: Option<i64>,
    /// Optional duration override in minutes (`> 0`).
    pub duration_override: Option<i32>,
    /// Structured flat key-value attributes (e.g. `{"color": "Negro", "talla": "M"}`).
    #[serde(default)]
    pub attributes: BTreeMap<String, String>,
    /// Optional variant-specific image URL (`https://`, or `http://` in local dev).
    pub image_url: Option<String>,
    /// Display ordering index (ascending).
    #[serde(default)]
    pub display_order: i32,
    /// Whether this variant is active.
    pub is_active: bool,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last modification timestamp in UTC.
    pub updated_at: DateTime<Utc>,
    /// Soft deletion timestamp (`None` if active).
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Parameters for instantiating a `CatalogItemVariant`.
#[derive(Debug, Clone)]
pub struct NewVariantParams {
    pub tenant_id: Uuid,
    pub item_id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    pub price_override: Option<i64>,
    pub duration_override: Option<i32>,
    pub attributes: BTreeMap<String, String>,
    pub image_url: Option<String>,
    pub display_order: i32,
    pub is_active: bool,
}

impl CatalogItemVariant {
    /// Creates and validates a new `CatalogItemVariant` (strict `https://` URL policy).
    pub fn new(params: NewVariantParams) -> Result<Self, AppError> {
        Self::new_with_options(params, false)
    }

    /// Creates and validates a new `CatalogItemVariant` with configurable HTTP URL policy.
    pub fn new_with_options(
        params: NewVariantParams,
        allow_http_urls: bool,
    ) -> Result<Self, AppError> {
        let name = params.name.trim().to_string();
        let attributes = validate_variant_attributes(&params.attributes)?;
        let image_url = params.image_url.and_then(|raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });

        let now = Utc::now();
        let variant = Self {
            id: Uuid::new_v4(),
            tenant_id: params.tenant_id,
            item_id: params.item_id,
            name,
            sku: params.sku,
            price_override: params.price_override,
            duration_override: params.duration_override,
            attributes,
            image_url,
            display_order: params.display_order,
            is_active: params.is_active,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        variant.validate_with_options(allow_http_urls)?;
        Ok(variant)
    }

    /// Validates all domain invariants on this variant (strict `https://` URL policy).
    pub fn validate(&self) -> Result<(), AppError> {
        self.validate_with_options(false)
    }

    /// Validates all domain invariants on this variant with configurable HTTP URL policy.
    pub fn validate_with_options(&self, allow_http_urls: bool) -> Result<(), AppError> {
        if self.name.trim().is_empty() {
            return Err(AppError::BadRequest(
                "Variant 'name' cannot be empty".to_string(),
            ));
        }
        if let Some(price) = self.price_override {
            if price < 0 {
                return Err(AppError::BadRequest(
                    "Variant 'price_override' must be >= 0".to_string(),
                ));
            }
        }
        if let Some(duration) = self.duration_override {
            if duration <= 0 {
                return Err(AppError::BadRequest(
                    "Variant 'duration_override' must be > 0".to_string(),
                ));
            }
        }
        validate_variant_attributes(&self.attributes)?;
        if let Some(ref url) = self.image_url {
            validate_image_url(url, "image_url", allow_http_urls)?;
        }
        Ok(())
    }

    /// Returns `true` if soft-deleted.
    #[must_use]
    pub fn is_deleted(&self) -> bool {
        self.deleted_at.is_some()
    }

    /// Marks the variant as soft-deleted.
    pub fn mark_deleted(&mut self) {
        let now = Utc::now();
        self.deleted_at = Some(now);
        self.updated_at = now;
    }
}
