mod items;
mod rows;
mod variants;

use crate::domain::models::{CatalogItem, CatalogItemVariant};
use crate::domain::repositories::{CatalogItemRepository, CatalogItemSearchPage};
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::PgPool;
use uuid::Uuid;

/// PostgreSQL + RLS implementation of `CatalogItemRepository`.
pub struct SqlxCatalogItemRepository {
    pub(super) pool: PgPool,
}

impl SqlxCatalogItemRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl CatalogItemRepository for SqlxCatalogItemRepository {
    async fn create(&self, tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        self.create_item(tenant_id, item).await
    }

    async fn create_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.create_items_batch(tenant_id, items).await
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<CatalogItem>, AppError> {
        self.find_item_by_id(tenant_id, id).await
    }

    async fn find_by_sku(
        &self,
        tenant_id: Uuid,
        sku: &str,
    ) -> Result<Option<CatalogItem>, AppError> {
        self.find_item_by_sku(tenant_id, sku).await
    }

    async fn find_by_skus_batch(
        &self,
        tenant_id: Uuid,
        skus: &[String],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.find_items_by_skus_batch(tenant_id, skus).await
    }

    async fn find_by_ids_batch(
        &self,
        tenant_id: Uuid,
        ids: &[Uuid],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.find_items_by_ids_batch(tenant_id, ids).await
    }

    async fn search_by_criteria(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<CatalogItemSearchPage, AppError> {
        self.search_items_by_criteria(tenant_id, criteria).await
    }

    async fn update(&self, tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        self.update_item(tenant_id, item).await
    }

    async fn update_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.update_items_batch(tenant_id, items).await
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        self.soft_delete_item(tenant_id, id).await
    }

    async fn list_variants(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
    ) -> Result<Vec<CatalogItemVariant>, AppError> {
        self.list_item_variants(tenant_id, item_id).await
    }

    async fn add_variant(
        &self,
        tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        self.add_item_variant(tenant_id, variant).await
    }

    async fn find_variant_by_id(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<Option<CatalogItemVariant>, AppError> {
        self.find_item_variant_by_id(tenant_id, item_id, variant_id)
            .await
    }

    async fn update_variant(
        &self,
        tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        self.update_item_variant(tenant_id, variant).await
    }

    async fn delete_variant(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<bool, AppError> {
        self.delete_item_variant(tenant_id, item_id, variant_id)
            .await
    }
}
