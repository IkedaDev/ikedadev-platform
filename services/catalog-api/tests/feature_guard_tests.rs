use async_trait::async_trait;
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
};
use catalog_api::domain::models::{CatalogItem, CatalogItemVariant, CatalogWebhook, Category};
use catalog_api::domain::repositories::{
    CatalogItemRepository, CatalogItemSearchPage, CatalogWebhookRepository, CategoryRepository,
    CreateCatalogWebhookData, UpdateCatalogWebhookData,
};
use catalog_api::presentation::{create_router, AppState};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey};
use std::collections::HashSet;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

struct DummyCategoryRepo;
#[async_trait]
impl CategoryRepository for DummyCategoryRepo {
    async fn create(&self, _tenant_id: Uuid, cat: &Category) -> Result<Category, AppError> {
        Ok(cat.clone())
    }
    async fn list(&self, _tenant_id: Uuid) -> Result<Vec<Category>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(&self, _tenant_id: Uuid, _id: Uuid) -> Result<Option<Category>, AppError> {
        Ok(None)
    }
    async fn find_by_slug(
        &self,
        _tenant_id: Uuid,
        _slug: &str,
    ) -> Result<Option<Category>, AppError> {
        Ok(None)
    }
    async fn update(&self, _tenant_id: Uuid, cat: &Category) -> Result<Category, AppError> {
        Ok(cat.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
}

struct DummyItemRepo;
#[async_trait]
impl CatalogItemRepository for DummyItemRepo {
    async fn create(&self, _tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        Ok(item.clone())
    }
    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<CatalogItem>, AppError> {
        Ok(None)
    }
    async fn find_by_sku(
        &self,
        _tenant_id: Uuid,
        _sku: &str,
    ) -> Result<Option<CatalogItem>, AppError> {
        Ok(None)
    }
    async fn find_by_skus_batch(
        &self,
        _tenant_id: Uuid,
        _skus: &[String],
    ) -> Result<Vec<CatalogItem>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_ids_batch(
        &self,
        _tenant_id: Uuid,
        _ids: &[Uuid],
    ) -> Result<Vec<CatalogItem>, AppError> {
        Ok(Vec::new())
    }
    async fn create_batch(
        &self,
        _tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        Ok(items.to_vec())
    }
    async fn update_batch(
        &self,
        _tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        Ok(items.to_vec())
    }
    async fn search_by_criteria(
        &self,
        _tenant_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<CatalogItemSearchPage, AppError> {
        Ok(CatalogItemSearchPage {
            items: Vec::new(),
            total_items: 0,
        })
    }
    async fn update(&self, _tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        Ok(item.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
    async fn list_variants(
        &self,
        _tenant_id: Uuid,
        _item_id: Uuid,
    ) -> Result<Vec<CatalogItemVariant>, AppError> {
        Ok(Vec::new())
    }
    async fn add_variant(
        &self,
        _tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        Ok(variant.clone())
    }
    async fn find_variant_by_id(
        &self,
        _tenant_id: Uuid,
        _item_id: Uuid,
        _variant_id: Uuid,
    ) -> Result<Option<CatalogItemVariant>, AppError> {
        Ok(None)
    }
    async fn update_variant(
        &self,
        _tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        Ok(variant.clone())
    }
    async fn delete_variant(
        &self,
        _tenant_id: Uuid,
        _item_id: Uuid,
        _variant_id: Uuid,
    ) -> Result<bool, AppError> {
        Ok(false)
    }
}

struct DummyWebhookRepo;
#[async_trait]
impl CatalogWebhookRepository for DummyWebhookRepo {
    async fn create(&self, _data: CreateCatalogWebhookData) -> Result<CatalogWebhook, AppError> {
        Err(AppError::InternalServerError("noop".to_string()))
    }
    async fn list(&self, _tenant_id: Uuid) -> Result<Vec<CatalogWebhook>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<CatalogWebhook>, AppError> {
        Ok(None)
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _data: UpdateCatalogWebhookData,
    ) -> Result<CatalogWebhook, AppError> {
        Err(AppError::NotFound("noop".to_string()))
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
        Ok(())
    }
    async fn find_active_for_event(
        &self,
        _tenant_id: Uuid,
        _event: &str,
    ) -> Result<Vec<CatalogWebhook>, AppError> {
        Ok(Vec::new())
    }
    async fn mark_pending(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError> {
        Ok(None)
    }
    async fn claim_or_defer_scheduled_flush(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<catalog_api::domain::repositories::ScheduledFlushDecision, AppError> {
        Ok(catalog_api::domain::repositories::ScheduledFlushDecision::AlreadyFlushed)
    }
    async fn clear_scheduled_for(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _expected_scheduled_for: Option<chrono::DateTime<chrono::Utc>>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn claim_pending_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(CatalogWebhook, i32)>, AppError> {
        Ok(None)
    }
    async fn claim_all_pending(
        &self,
        _tenant_id: Uuid,
    ) -> Result<Vec<(CatalogWebhook, i32)>, AppError> {
        Ok(Vec::new())
    }
    async fn record_delivery(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _status_code: i16,
    ) -> Result<(), AppError> {
        Ok(())
    }
}

struct FeatureValidator {
    enabled: HashSet<String>,
}

#[async_trait]
impl ApiKeyValidator for FeatureValidator {
    async fn validate_key_hash(&self, _h: &str) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(Some(AuthenticatedKey {
            tenant_id: Uuid::new_v4(),
            scopes: vec!["catalog:read".to_string()],
            enabled_features: Some(self.enabled.clone()),
        }))
    }
}

#[tokio::test]
async fn test_catalog_api_blocks_disabled_module_and_keeps_health_exempt() {
    let validator = Arc::new(FeatureValidator {
        enabled: HashSet::from(["crm".to_string()]),
    });
    let state = AppState::new(
        Arc::new(DummyCategoryRepo),
        Arc::new(DummyItemRepo),
        Arc::new(DummyWebhookRepo),
        validator,
    );
    let app = create_router(state);

    // /v1/categories is blocked with 403 MODULE_DISABLED
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/categories")
                .header("X-Api-Key", "ik_test_no_catalog")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let json_body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json_body["code"], "MODULE_DISABLED");

    // /health remains exempt and returns 200
    let health = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health.status(), StatusCode::OK);
}
