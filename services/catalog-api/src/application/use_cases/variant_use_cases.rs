use super::item_use_cases::normalize_optional_str;
use crate::domain::models::{validate_variant_attributes, CatalogItemVariant, NewVariantParams};
use crate::domain::repositories::CatalogItemRepository;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Deserializes an explicit JSON `null` as `Some(None)` while omitted fields default to `None`.
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<T>::deserialize(deserializer)?))
}

/// Request payload for adding a variant to a catalog item.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateVariantCommand {
    pub name: String,
    pub sku: Option<String>,
    pub price_override: Option<i64>,
    pub duration_override: Option<i32>,
    #[serde(default)]
    pub attributes: BTreeMap<String, String>,
    pub image_url: Option<String>,
    #[serde(default)]
    pub display_order: i32,
    pub is_active: Option<bool>,
}

/// Request payload for partially updating an existing variant.
///
/// For nullable fields (`sku`, `price_override`, `duration_override`, `image_url`):
/// - Omit the field to leave it unchanged.
/// - Pass `null` (or `""` for string fields) to explicitly clear it to `NULL`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateVariantCommand {
    pub name: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    #[schema(value_type = Option<String>, nullable = true)]
    pub sku: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    #[schema(value_type = Option<i64>, nullable = true)]
    pub price_override: Option<Option<i64>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    #[schema(value_type = Option<i32>, nullable = true)]
    pub duration_override: Option<Option<i32>>,
    pub attributes: Option<BTreeMap<String, String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    #[schema(value_type = Option<String>, nullable = true)]
    pub image_url: Option<Option<String>>,
    pub display_order: Option<i32>,
    pub is_active: Option<bool>,
}

pub struct ListVariantsUseCase {
    item_repo: Arc<dyn CatalogItemRepository>,
}

impl ListVariantsUseCase {
    pub fn new(item_repo: Arc<dyn CatalogItemRepository>) -> Self {
        Self { item_repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
    ) -> Result<Vec<CatalogItemVariant>, AppError> {
        if self
            .item_repo
            .find_by_id(tenant_id, item_id)
            .await?
            .is_none()
        {
            return Err(AppError::NotFound(format!(
                "Catalog item '{item_id}' not found"
            )));
        }

        self.item_repo.list_variants(tenant_id, item_id).await
    }
}

pub struct CreateVariantUseCase {
    item_repo: Arc<dyn CatalogItemRepository>,
    allow_http_urls: bool,
}

impl CreateVariantUseCase {
    pub fn new(item_repo: Arc<dyn CatalogItemRepository>) -> Self {
        Self {
            item_repo,
            allow_http_urls: false,
        }
    }

    #[must_use]
    pub fn with_allow_http_urls(mut self, allow_http_urls: bool) -> Self {
        self.allow_http_urls = allow_http_urls;
        self
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        cmd: CreateVariantCommand,
    ) -> Result<CatalogItemVariant, AppError> {
        if self
            .item_repo
            .find_by_id(tenant_id, item_id)
            .await?
            .is_none()
        {
            return Err(AppError::NotFound(format!(
                "Catalog item '{item_id}' not found"
            )));
        }

        let variant = CatalogItemVariant::new_with_options(
            NewVariantParams {
                tenant_id,
                item_id,
                name: cmd.name,
                sku: normalize_optional_str(cmd.sku),
                price_override: cmd.price_override,
                duration_override: cmd.duration_override,
                attributes: cmd.attributes,
                image_url: normalize_optional_str(cmd.image_url),
                display_order: cmd.display_order,
                is_active: cmd.is_active.unwrap_or(true),
            },
            self.allow_http_urls,
        )?;

        self.item_repo.add_variant(tenant_id, &variant).await
    }
}

pub struct UpdateVariantUseCase {
    item_repo: Arc<dyn CatalogItemRepository>,
    allow_http_urls: bool,
}

impl UpdateVariantUseCase {
    pub fn new(item_repo: Arc<dyn CatalogItemRepository>) -> Self {
        Self {
            item_repo,
            allow_http_urls: false,
        }
    }

    #[must_use]
    pub fn with_allow_http_urls(mut self, allow_http_urls: bool) -> Self {
        self.allow_http_urls = allow_http_urls;
        self
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
        cmd: UpdateVariantCommand,
    ) -> Result<CatalogItemVariant, AppError> {
        let mut variant = self
            .item_repo
            .find_variant_by_id(tenant_id, item_id, variant_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "Variant '{variant_id}' not found on item '{item_id}'"
                ))
            })?;

        if let Some(name) = cmd.name {
            variant.name = name.trim().to_string();
        }
        if let Some(raw_sku) = cmd.sku {
            variant.sku = normalize_optional_str(raw_sku);
        }
        if let Some(price_override) = cmd.price_override {
            variant.price_override = price_override;
        }
        if let Some(duration_override) = cmd.duration_override {
            variant.duration_override = duration_override;
        }
        if let Some(raw_attrs) = cmd.attributes {
            variant.attributes = validate_variant_attributes(&raw_attrs)?;
        }
        if let Some(raw_image_url) = cmd.image_url {
            variant.image_url = normalize_optional_str(raw_image_url);
        }
        if let Some(display_order) = cmd.display_order {
            variant.display_order = display_order;
        }
        if let Some(is_active) = cmd.is_active {
            variant.is_active = is_active;
        }

        variant.validate_with_options(self.allow_http_urls)?;
        self.item_repo.update_variant(tenant_id, &variant).await
    }
}

pub struct DeleteVariantUseCase {
    item_repo: Arc<dyn CatalogItemRepository>,
}

impl DeleteVariantUseCase {
    pub fn new(item_repo: Arc<dyn CatalogItemRepository>) -> Self {
        Self { item_repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<(), AppError> {
        let deleted = self
            .item_repo
            .delete_variant(tenant_id, item_id, variant_id)
            .await?;
        if !deleted {
            return Err(AppError::NotFound(format!(
                "Variant '{variant_id}' not found on item '{item_id}'"
            )));
        }
        Ok(())
    }
}
