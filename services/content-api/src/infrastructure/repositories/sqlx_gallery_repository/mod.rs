mod galleries;
mod items;
mod rows;

use crate::domain::models::{Gallery, GalleryItem, GalleryStatus};
use crate::domain::ports::{
    CreateGalleryData, CreateGalleryItemData, GalleryListFilter, GalleryRepository,
    UpdateGalleryData, UpdateGalleryItemData,
};
use async_trait::async_trait;
use ikeda_core::error::AppError;
use sqlx::PgPool;
use uuid::Uuid;

pub struct SqlxGalleryRepository {
    pub(super) pool: PgPool,
}

impl SqlxGalleryRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl GalleryRepository for SqlxGalleryRepository {
    async fn create(&self, data: CreateGalleryData) -> Result<Gallery, AppError> {
        self.create_gallery(data).await
    }

    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &GalleryListFilter,
    ) -> Result<Vec<Gallery>, AppError> {
        self.list_galleries(tenant_id, filter).await
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        include_items: bool,
    ) -> Result<Option<Gallery>, AppError> {
        self.find_gallery_by_id(tenant_id, id, include_items).await
    }

    async fn find_published_by_slug(
        &self,
        tenant_id: Uuid,
        slug: &str,
    ) -> Result<Option<Gallery>, AppError> {
        self.find_published_gallery_by_slug(tenant_id, slug).await
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateGalleryData,
    ) -> Result<Gallery, AppError> {
        self.update_gallery(tenant_id, id, data).await
    }

    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: GalleryStatus,
        updated_by: Option<Uuid>,
    ) -> Result<Gallery, AppError> {
        self.update_gallery_status(tenant_id, id, status, updated_by)
            .await
    }

    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        updated_by: Option<Uuid>,
    ) -> Result<(), AppError> {
        self.soft_delete_gallery(tenant_id, id, updated_by).await
    }

    async fn create_item(&self, data: CreateGalleryItemData) -> Result<GalleryItem, AppError> {
        self.create_gallery_item(data).await
    }

    async fn create_items_batch(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        items: Vec<CreateGalleryItemData>,
    ) -> Result<Vec<GalleryItem>, AppError> {
        self.create_gallery_items_batch(tenant_id, gallery_id, items)
            .await
    }

    async fn update_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
        data: UpdateGalleryItemData,
    ) -> Result<GalleryItem, AppError> {
        self.update_gallery_item(tenant_id, gallery_id, item_id, data)
            .await
    }

    async fn reorder_items(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        ordered_ids: &[Uuid],
    ) -> Result<Vec<GalleryItem>, AppError> {
        self.reorder_gallery_items(tenant_id, gallery_id, ordered_ids)
            .await
    }

    async fn soft_delete_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
    ) -> Result<(), AppError> {
        self.soft_delete_gallery_item(tenant_id, gallery_id, item_id)
            .await
    }
}
