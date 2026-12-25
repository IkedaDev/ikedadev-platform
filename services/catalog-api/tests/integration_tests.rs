use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use catalog_api::application::use_cases::{
    BatchCatalogItemsQuery, CreateCatalogItemCommand, CreateCategoryCommand, CreateVariantCommand,
};
use catalog_api::domain::models::{BundleComponent, ItemDetails};
use catalog_api::infrastructure::{
    SqlxApiKeyValidator, SqlxCatalogItemRepository, SqlxCategoryRepository,
};
use catalog_api::presentation::{create_router, ApiDoc, AppState};
use ikeda_core::criteria::{
    Criteria, FilterCondition, FilterGroup, FilterOperator, FilterRule, OrderBy, Pagination,
};
use ikeda_core::tenant::{hash_api_key, CachedApiKeyValidator, HEADER_API_KEY};
use std::sync::Arc;
use tower::ServiceExt;
use utoipa::OpenApi;
use uuid::Uuid;

#[test]
fn test_catalog_openapi_spec_generation() {
    let openapi = ApiDoc::openapi();
    assert_eq!(openapi.info.title, "IkedaDev Catalog API");
    assert!(openapi.paths.paths.contains_key("/health"));
    assert!(openapi.paths.paths.contains_key("/v1/categories"));
    assert!(openapi.paths.paths.contains_key("/v1/categories/{id}"));
    assert!(openapi.paths.paths.contains_key("/v1/items"));
    assert!(openapi.paths.paths.contains_key("/v1/items/{id}"));
    assert!(openapi.paths.paths.contains_key("/v1/items/search"));
    assert!(openapi.paths.paths.contains_key("/v1/items/batch"));
    assert!(openapi.paths.paths.contains_key("/v1/items/bulk"));
    assert!(openapi.paths.paths.contains_key("/v1/items/{id}/variants"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/items/{id}/variants/{variant_id}"));
}

#[tokio::test]
async fn test_catalog_rls_criteria_batch_and_soft_delete_on_postgres() {
    let db_url = std::env::var("CATALOG_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL catalog_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_cat_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_cat_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key) in [
        (tenant_a, "Tenant A Catalog Key", &key_a),
        (tenant_b, "Tenant B Catalog Key", &key_b),
    ] {
        let mut tx = pool.begin().await.expect("Failed to begin catalog key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_cat_key', $3, '{"*"}', true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .execute(&mut *tx)
        .await
        .expect("Failed to insert catalog API key");
        tx.commit().await.expect("Failed to commit catalog key tx");
    }

    let state = AppState::new(
        Arc::new(SqlxCategoryRepository::new(pool.clone())),
        Arc::new(SqlxCatalogItemRepository::new(pool.clone())),
        Arc::new(catalog_api::infrastructure::SqlxCatalogWebhookRepository::new(pool.clone())),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // 1. Tenant A creates a Category
    let res_cat = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/categories")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateCategoryCommand {
                        parent_id: None,
                        name: "Terapias Spa".to_string(),
                        slug: format!("spa-{}", Uuid::new_v4().simple()),
                        description: None,
                        display_order: 1,
                        is_active: Some(true),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_cat.status(), StatusCode::CREATED);
    let cat_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_cat.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let cat_id = Uuid::parse_str(cat_json["data"]["id"].as_str().unwrap()).unwrap();

    // 2. Tenant A creates SERVICE (35_000 CLP, metadata.featured = "true")
    let svc_sku = format!("SVC-{}", Uuid::new_v4().simple());
    let res_svc = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateCatalogItemCommand {
                        category_id: Some(cat_id),
                        sku: Some(svc_sku.clone()),
                        name: "Masaje Piedras Calientes".to_string(),
                        description: Some("Relajación profunda".to_string()),
                        image_url: Some(
                            "https://cdn.kropy.cl/catalog/masaje-piedras.webp".to_string(),
                        ),
                        gallery_urls: vec![
                            "https://cdn.kropy.cl/catalog/masaje-1.webp".to_string(),
                            "https://cdn.kropy.cl/catalog/masaje-2.webp".to_string(),
                        ],
                        base_price: 35_000,
                        currency: Some("CLP".to_string()),
                        tax_rate_bps: Some(1900),
                        tax_included: Some(true),
                        details: ItemDetails::Service {
                            duration_minutes: 60,
                            buffer_minutes: 15,
                        },
                        is_active: Some(true),
                        metadata: Some(serde_json::json!({ "featured": "true", "room": "zen" })),
                        option_schema: vec![],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_svc.status(), StatusCode::CREATED);
    let svc_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_svc.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let svc_id = Uuid::parse_str(svc_json["data"]["id"].as_str().unwrap()).unwrap();

    // Add a 90-min variant to SERVICE
    let res_var = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/items/{svc_id}/variants"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateVariantCommand {
                        name: "90 minutos".to_string(),
                        sku: Some(format!("VAR-{}", Uuid::new_v4().simple())),
                        price_override: Some(48_000),
                        duration_override: Some(90),
                        attributes: std::collections::BTreeMap::new(),
                        image_url: None,
                        display_order: 0,
                        is_active: Some(true),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_var.status(), StatusCode::CREATED);

    // 3. Tenant A creates PRODUCT (15_000 CLP) & BUNDLE (45_000 CLP)
    let res_prod = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateCatalogItemCommand {
                        category_id: Some(cat_id),
                        sku: Some(format!("PRD-{}", Uuid::new_v4().simple())),
                        name: "Crema Hidratante".to_string(),
                        description: None,
                        image_url: None,
                        gallery_urls: vec![],
                        base_price: 15_000,
                        currency: Some("CLP".to_string()),
                        tax_rate_bps: Some(1900),
                        tax_included: Some(true),
                        details: ItemDetails::Product {
                            unit_of_measure: Some("UNIT".to_string()),
                            track_inventory: true,
                        },
                        is_active: Some(true),
                        metadata: Some(serde_json::json!({ "featured": "false" })),
                        option_schema: vec![],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_prod.status(), StatusCode::CREATED);
    let prod_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_prod.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let prod_id = Uuid::parse_str(prod_json["data"]["id"].as_str().unwrap()).unwrap();

    let res_bundle = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateCatalogItemCommand {
                        category_id: Some(cat_id),
                        sku: Some(format!("BND-{}", Uuid::new_v4().simple())),
                        name: "Pack Spa Premium".to_string(),
                        description: None,
                        image_url: None,
                        gallery_urls: vec![],
                        base_price: 45_000,
                        currency: Some("CLP".to_string()),
                        tax_rate_bps: Some(1900),
                        tax_included: Some(true),
                        details: ItemDetails::Bundle {
                            items: vec![
                                BundleComponent {
                                    item_id: svc_id,
                                    quantity: 1,
                                },
                                BundleComponent {
                                    item_id: prod_id,
                                    quantity: 1,
                                },
                            ],
                        },
                        is_active: Some(true),
                        metadata: Some(serde_json::json!({ "featured": "true" })),
                        option_schema: vec![],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bundle.status(), StatusCode::CREATED);
    let bundle_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_bundle.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let bundle_id = Uuid::parse_str(bundle_json["data"]["id"].as_str().unwrap()).unwrap();

    // 4. RLS Isolation: Tenant B CANNOT read Tenant A's item or batch-load it
    let res_b_get = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/items/{svc_id}"))
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_get.status(), StatusCode::NOT_FOUND);

    let res_b_batch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/batch")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::from(
                    serde_json::to_string(&BatchCatalogItemsQuery {
                        ids: vec![svc_id, prod_id, bundle_id],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_batch.status(), StatusCode::OK);
    let b_batch_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_b_batch.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(b_batch_json["data"].as_array().unwrap().len(), 0);

    // 5. Tenant A Criteria search: metadata.featured == "true" AND base_price between 30_000 and 40_000
    let criteria = Criteria::new()
        .with_filter(FilterGroup::And(vec![
            FilterRule::Condition(FilterCondition::new(
                "metadata.featured",
                FilterOperator::Eq,
                serde_json::json!("true"),
            )),
            FilterRule::Condition(FilterCondition::new(
                "base_price",
                FilterOperator::Gte,
                serde_json::json!(30_000),
            )),
            FilterRule::Condition(FilterCondition::new(
                "base_price",
                FilterOperator::Lte,
                serde_json::json!(40_000),
            )),
        ]))
        .with_order_by(vec![OrderBy::asc("base_price")])
        .with_pagination(Pagination::new(1, 10));

    let res_search = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(serde_json::to_string(&criteria).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_search.status(), StatusCode::OK);
    let search_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_search.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let found_items = search_json["data"].as_array().unwrap();
    assert_eq!(found_items.len(), 1);
    assert_eq!(found_items[0]["id"], svc_id.to_string());
    assert_eq!(
        found_items[0]["image_url"],
        "https://cdn.kropy.cl/catalog/masaje-piedras.webp"
    );
    assert_eq!(found_items[0]["gallery_urls"].as_array().unwrap().len(), 2);
    assert_eq!(found_items[0]["variants"].as_array().unwrap().len(), 1);

    // 6. Batch lookup by Tenant A returns svc + bundle hydrated (including image fields)
    let res_batch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/batch")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&BatchCatalogItemsQuery {
                        ids: vec![svc_id, bundle_id],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_batch.status(), StatusCode::OK);
    let batch_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_batch.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let batch_items = batch_json["data"].as_array().unwrap();
    assert_eq!(batch_items.len(), 2);
    let batch_svc = batch_items
        .iter()
        .find(|it| it["id"] == svc_id.to_string())
        .unwrap();
    assert_eq!(
        batch_svc["image_url"],
        "https://cdn.kropy.cl/catalog/masaje-piedras.webp"
    );
    assert_eq!(batch_svc["gallery_urls"].as_array().unwrap().len(), 2);

    // 6b. PATCH clears image_url to null and updates gallery_urls
    let res_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/items/{svc_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "image_url": null,
                        "gallery_urls": ["https://cdn.kropy.cl/catalog/masaje-3.webp"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_patch.status(), StatusCode::OK);
    let patch_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_patch.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(patch_json["data"]["image_url"].is_null());
    assert_eq!(
        patch_json["data"]["gallery_urls"],
        serde_json::json!(["https://cdn.kropy.cl/catalog/masaje-3.webp"])
    );

    // 7. Soft Delete: delete svc_id -> disappears from GET and search
    let res_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/items/{svc_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_del.status(), StatusCode::OK);

    let res_get_deleted = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/items/{svc_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_get_deleted.status(), StatusCode::NOT_FOUND);

    let res_search_after = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(serde_json::to_string(&criteria).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_search_after.status(), StatusCode::OK);
    let search_after_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_search_after.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_after_json["data"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_catalog_bulk_http_rbac_feature_guard_and_limit() {
    use catalog_api::domain::models::{CatalogItem, CatalogItemVariant, Category};
    use catalog_api::domain::repositories::{
        CatalogItemRepository, CatalogItemSearchPage, CategoryRepository,
    };
    use ikeda_core::error::AppError;
    use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey};
    use std::collections::{HashMap, HashSet};

    struct StubCatRepo;
    #[async_trait::async_trait]
    impl CategoryRepository for StubCatRepo {
        async fn create(&self, _t: Uuid, c: &Category) -> Result<Category, AppError> {
            Ok(c.clone())
        }
        async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<Category>, AppError> {
            Ok(None)
        }
        async fn find_by_slug(&self, _t: Uuid, _s: &str) -> Result<Option<Category>, AppError> {
            Ok(None)
        }
        async fn list(&self, _t: Uuid) -> Result<Vec<Category>, AppError> {
            Ok(vec![])
        }
        async fn update(&self, _t: Uuid, c: &Category) -> Result<Category, AppError> {
            Ok(c.clone())
        }
        async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    struct StubItemRepo;
    #[async_trait::async_trait]
    impl CatalogItemRepository for StubItemRepo {
        async fn create(&self, _t: Uuid, i: &CatalogItem) -> Result<CatalogItem, AppError> {
            Ok(i.clone())
        }
        async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<CatalogItem>, AppError> {
            Ok(None)
        }
        async fn find_by_sku(&self, _t: Uuid, _s: &str) -> Result<Option<CatalogItem>, AppError> {
            Ok(None)
        }
        async fn find_by_skus_batch(
            &self,
            _t: Uuid,
            _skus: &[String],
        ) -> Result<Vec<CatalogItem>, AppError> {
            Ok(vec![])
        }
        async fn find_by_ids_batch(
            &self,
            _t: Uuid,
            _ids: &[Uuid],
        ) -> Result<Vec<CatalogItem>, AppError> {
            Ok(vec![])
        }
        async fn create_batch(
            &self,
            _t: Uuid,
            items: &[CatalogItem],
        ) -> Result<Vec<CatalogItem>, AppError> {
            Ok(items.to_vec())
        }
        async fn update_batch(
            &self,
            _t: Uuid,
            items: &[CatalogItem],
        ) -> Result<Vec<CatalogItem>, AppError> {
            Ok(items.to_vec())
        }
        async fn search_by_criteria(
            &self,
            _t: Uuid,
            _c: &Criteria,
        ) -> Result<CatalogItemSearchPage, AppError> {
            Ok(CatalogItemSearchPage {
                items: vec![],
                total_items: 0,
            })
        }
        async fn update(&self, _t: Uuid, i: &CatalogItem) -> Result<CatalogItem, AppError> {
            Ok(i.clone())
        }
        async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
            Ok(true)
        }
        async fn list_variants(
            &self,
            _t: Uuid,
            _item_id: Uuid,
        ) -> Result<Vec<CatalogItemVariant>, AppError> {
            Ok(vec![])
        }
        async fn add_variant(
            &self,
            _t: Uuid,
            v: &CatalogItemVariant,
        ) -> Result<CatalogItemVariant, AppError> {
            Ok(v.clone())
        }
        async fn find_variant_by_id(
            &self,
            _t: Uuid,
            _item_id: Uuid,
            _vid: Uuid,
        ) -> Result<Option<CatalogItemVariant>, AppError> {
            Ok(None)
        }
        async fn update_variant(
            &self,
            _t: Uuid,
            v: &CatalogItemVariant,
        ) -> Result<CatalogItemVariant, AppError> {
            Ok(v.clone())
        }
        async fn delete_variant(
            &self,
            _t: Uuid,
            _item_id: Uuid,
            _vid: Uuid,
        ) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    struct StubWebhookRepo;
    #[async_trait::async_trait]
    impl catalog_api::domain::repositories::CatalogWebhookRepository for StubWebhookRepo {
        async fn create(
            &self,
            _data: catalog_api::domain::repositories::CreateCatalogWebhookData,
        ) -> Result<catalog_api::domain::models::CatalogWebhook, AppError> {
            unimplemented!()
        }
        async fn list(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<catalog_api::domain::models::CatalogWebhook>, AppError> {
            Ok(vec![])
        }
        async fn find_by_id(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
        ) -> Result<Option<catalog_api::domain::models::CatalogWebhook>, AppError> {
            Ok(None)
        }
        async fn find_active_for_event(
            &self,
            _tenant_id: Uuid,
            _event_name: &str,
        ) -> Result<Vec<catalog_api::domain::models::CatalogWebhook>, AppError> {
            Ok(vec![])
        }
        async fn update(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: catalog_api::domain::repositories::UpdateCatalogWebhookData,
        ) -> Result<catalog_api::domain::models::CatalogWebhook, AppError> {
            unimplemented!()
        }
        async fn record_delivery(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _status_code: i16,
        ) -> Result<(), AppError> {
            Ok(())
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
        ) -> Result<Option<(catalog_api::domain::models::CatalogWebhook, i32)>, AppError> {
            Ok(None)
        }
        async fn claim_all_pending(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<(catalog_api::domain::models::CatalogWebhook, i32)>, AppError> {
            Ok(vec![])
        }
        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            Ok(())
        }
    }

    struct MapKeyValidator(HashMap<String, AuthenticatedKey>);
    #[async_trait::async_trait]
    impl ApiKeyValidator for MapKeyValidator {
        async fn validate_key_hash(
            &self,
            key_hash: &str,
        ) -> Result<Option<AuthenticatedKey>, AppError> {
            Ok(self.0.get(key_hash).cloned())
        }
    }

    let tid = Uuid::new_v4();
    let mut keys = HashMap::new();
    keys.insert(
        hash_api_key("cat_readonly"),
        AuthenticatedKey {
            tenant_id: tid,
            scopes: vec!["catalog:read".to_string()],
            enabled_features: Some(HashSet::from(["catalog".to_string()])),
        },
    );
    keys.insert(
        hash_api_key("cat_disabled"),
        AuthenticatedKey {
            tenant_id: tid,
            scopes: vec!["catalog:write".to_string()],
            enabled_features: Some(HashSet::from(["crm".to_string()])),
        },
    );
    keys.insert(
        hash_api_key("cat_write"),
        AuthenticatedKey {
            tenant_id: tid,
            scopes: vec!["catalog:write".to_string()],
            enabled_features: Some(HashSet::from(["catalog".to_string()])),
        },
    );

    let state = AppState::new(
        Arc::new(StubCatRepo),
        Arc::new(StubItemRepo),
        Arc::new(StubWebhookRepo),
        Arc::new(MapKeyValidator(keys)),
    );
    let app = create_router(state);

    let valid_body = serde_json::json!({
        "duplicate_mode": "SKIP",
        "items": [{ "item_type": "PRODUCT", "name": "Shampoo", "base_price": 5000 }]
    });

    // 1. Missing catalog:write -> 403 Forbidden
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/bulk")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, "cat_readonly")
                .body(Body::from(valid_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);

    // 2. Module catalog disabled -> 403 MODULE_DISABLED
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/bulk")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, "cat_disabled")
                .body(Body::from(valid_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(json["code"], "MODULE_DISABLED");

    // 3. > 200 items -> 422 Unprocessable Entity
    let items: Vec<serde_json::Value> = (0..201)
        .map(|i| serde_json::json!({ "item_type": "PRODUCT", "name": format!("Prod {i}"), "base_price": 1000 }))
        .collect();
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/bulk")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, "cat_write")
                .body(Body::from(
                    serde_json::json!({ "duplicate_mode": "SKIP", "items": items }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn test_catalog_bulk_rls_isolation_on_postgres() {
    let db_url = std::env::var("CATALOG_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!(
                "PostgreSQL catalog_db not reachable at {db_url}. Skipping live bulk RLS test."
            );
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_cat_bulk_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_cat_bulk_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key) in [
        (tenant_a, "Cat Bulk A", &key_a),
        (tenant_b, "Cat Bulk B", &key_b),
    ] {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active) VALUES ($1, $2, 'ik_cblk', $3, '{\"catalog:read\",\"catalog:write\"}', true)",
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    let state = AppState::new(
        Arc::new(SqlxCategoryRepository::new(pool.clone())),
        Arc::new(SqlxCatalogItemRepository::new(pool.clone())),
        Arc::new(catalog_api::infrastructure::SqlxCatalogWebhookRepository::new(pool.clone())),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // Tenant B creates a category and a product with SKU
    let cat_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/categories")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Privada B",
                        "slug": format!("privada-b-{}", Uuid::new_v4().simple())
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cat_res.status(), StatusCode::CREATED);
    let cat_b_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(cat_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let cat_b_id = cat_b_json["data"]["id"].as_str().unwrap().to_string();

    let shared_sku = format!("SKU-{}", Uuid::new_v4().simple());
    let res_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/bulk")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::from(
                    serde_json::json!({
                        "duplicate_mode": "UPSERT",
                        "items": [{
                            "item_type": "PRODUCT",
                            "name": "Tenant B Product",
                            "sku": shared_sku,
                            "category_id": cat_b_id,
                            "base_price": 25000
                        }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b.status(), StatusCode::OK);

    // Tenant A imports in UPSERT mode with same SKU + another row targeting Tenant B's category_id
    let res_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/bulk")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "duplicate_mode": "UPSERT",
                        "items": [
                            {
                                "row_number": 2,
                                "tenant_id": tenant_b,
                                "item_type": "PRODUCT",
                                "name": "Tenant A Own Product",
                                "sku": shared_sku,
                                "base_price": 9900
                            },
                            {
                                "row_number": 3,
                                "item_type": "PRODUCT",
                                "name": "Cross Tenant Cat",
                                "category_id": cat_b_id,
                                "base_price": 5000
                            }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_a.status(), StatusCode::OK);
    let body_a: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_a.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body_a["data"]["created"], 1);
    assert_eq!(body_a["data"]["updated"], 0);
    assert_eq!(body_a["data"]["failed"], 1);
    assert_eq!(body_a["data"]["errors"][0]["row"], 3);
}

#[tokio::test]
async fn test_structured_variants_retrocompat_null_clear_criteria_and_rls_on_postgres() {
    let db_url = std::env::var("CATALOG_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL catalog_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_var_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_var_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key) in [
        (tenant_a, "Tenant A Variants Key", &key_a),
        (tenant_b, "Tenant B Variants Key", &key_b),
    ] {
        let mut tx = pool.begin().await.expect("begin tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("set RLS");
        sqlx::query(
            "INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active) \
             VALUES ($1, $2, 'ik_var_key', $3, '{\"*\"}', true)",
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .execute(&mut *tx)
        .await
        .expect("insert key");
        tx.commit().await.expect("commit key");
    }

    let state = AppState::new(
        Arc::new(SqlxCategoryRepository::new(pool.clone())),
        Arc::new(SqlxCatalogItemRepository::new(pool.clone())),
        Arc::new(catalog_api::infrastructure::SqlxCatalogWebhookRepository::new(pool.clone())),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // 1. Retrocompatibility: legacy item + legacy variant payloads (omitting new fields)
    let legacy_item_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Producto Legacy",
                        "base_price": 10_000,
                        "item_type": "PRODUCT"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(legacy_item_res.status(), StatusCode::CREATED);
    let legacy_item_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(legacy_item_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        legacy_item_json["data"]["option_schema"],
        serde_json::json!([])
    );
    let legacy_item_id = legacy_item_json["data"]["id"].as_str().unwrap().to_string();

    let legacy_var_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/items/{legacy_item_id}/variants"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({ "name": "Estándar" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(legacy_var_res.status(), StatusCode::CREATED);
    let legacy_var_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(legacy_var_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(legacy_var_json["data"]["attributes"], serde_json::json!({}));
    assert!(legacy_var_json["data"]["image_url"].is_null());
    assert_eq!(legacy_var_json["data"]["display_order"], 0);

    // 2. Full structured variants lifecycle (Polera Color x Talla)
    let polera_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Polera Algodón Premium",
                        "sku": format!("POL-{}", Uuid::new_v4().simple()),
                        "base_price": 16_990,
                        "currency": "CLP",
                        "item_type": "PRODUCT",
                        "option_schema": [
                            { "key": "color", "label": "Color", "values": ["Negro", "Blanco"] },
                            { "key": "talla", "label": "Talla", "values": ["S", "M", "L"] }
                        ]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(polera_res.status(), StatusCode::CREATED);
    let polera_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(polera_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let polera_id = polera_json["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        polera_json["data"]["option_schema"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Create 3 variants out of display_order (2, 0, 1) where one is inactive
    let v_negro_l = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/items/{polera_id}/variants"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Negro / L",
                        "sku": format!("POL-NL-{}", Uuid::new_v4().simple()),
                        "price_override": 18_990,
                        "attributes": { "color": "Negro", "talla": "L" },
                        "image_url": "https://cdn.kropy.cl/polera-negra.webp",
                        "display_order": 2,
                        "is_active": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(v_negro_l.status(), StatusCode::CREATED);
    let v_negro_l_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(v_negro_l.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let v_negro_l_id = v_negro_l_json["data"]["id"].as_str().unwrap().to_string();

    let v_negro_m = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/items/{polera_id}/variants"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Negro / M",
                        "sku": format!("POL-NM-{}", Uuid::new_v4().simple()),
                        "attributes": { "color": "Negro", "talla": "M" },
                        "image_url": "https://cdn.kropy.cl/polera-negra.webp",
                        "display_order": 0,
                        "is_active": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(v_negro_m.status(), StatusCode::CREATED);

    let v_rojo_s_inactive = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/items/{polera_id}/variants"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Rojo / S (Inactiva)",
                        "attributes": { "color": "Rojo", "talla": "S" },
                        "display_order": 1,
                        "is_active": false
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(v_rojo_s_inactive.status(), StatusCode::CREATED);

    // Verify ordering in GET /v1/items/{id}/variants
    let list_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/items/{polera_id}/variants"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_res.status(), StatusCode::OK);
    let list_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(list_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let names: Vec<&str> = list_json["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["Negro / M", "Rojo / S (Inactiva)", "Negro / L"]);

    // Verify ordering in GET /v1/items/{id}
    let get_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/items/{polera_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    let get_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(get_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(get_json["data"]["variants"][0]["name"], "Negro / M");
    assert_eq!(get_json["data"]["variants"][2]["name"], "Negro / L");

    // 3. Explicit null clearing on PATCH vs omitting
    let patch_keep = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/items/{polera_id}/variants/{v_negro_l_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({ "display_order": 3 }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(patch_keep.status(), StatusCode::OK);
    let patch_keep_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(patch_keep.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(patch_keep_json["data"]["price_override"], 18_990);
    assert_eq!(
        patch_keep_json["data"]["image_url"],
        "https://cdn.kropy.cl/polera-negra.webp"
    );

    let patch_clear = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/items/{polera_id}/variants/{v_negro_l_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::json!({
                        "price_override": null,
                        "image_url": null,
                        "sku": null
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(patch_clear.status(), StatusCode::OK);
    let patch_clear_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(patch_clear.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(patch_clear_json["data"]["price_override"].is_null());
    assert!(patch_clear_json["data"]["image_url"].is_null());
    assert!(patch_clear_json["data"]["sku"].is_null());

    // 4. Criteria filter by variant_attributes.color = "Negro" matches polera,
    //    while variant_attributes.color = "Rojo" (inactive variant) returns 0 items.
    let search_negro = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&Criteria::new().with_filter(FilterGroup::And(vec![
                        FilterRule::Condition(FilterCondition::new(
                            "variant_attributes.color",
                            FilterOperator::Eq,
                            serde_json::json!("Negro"),
                        )),
                        FilterRule::Condition(FilterCondition::new(
                            "variant_attributes.talla",
                            FilterOperator::Eq,
                            serde_json::json!("M"),
                        )),
                    ])))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(search_negro.status(), StatusCode::OK);
    let search_negro_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(search_negro.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_negro_json["data"].as_array().unwrap().len(), 1);
    assert_eq!(search_negro_json["data"][0]["id"], polera_id);

    let search_rojo_inactive = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&Criteria::new().with_filter(FilterGroup::And(vec![
                        FilterRule::Condition(FilterCondition::new(
                            "variant_attributes.color",
                            FilterOperator::Eq,
                            serde_json::json!("Rojo"),
                        )),
                    ])))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(search_rojo_inactive.status(), StatusCode::OK);
    let search_rojo_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(search_rojo_inactive.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_rojo_json["data"].as_array().unwrap().len(), 0);

    // 5. RLS isolation: Tenant B cannot list, create, patch, delete or search Tenant A's variants
    for (method, uri, body) in [
        (
            "GET",
            format!("/v1/items/{polera_id}/variants"),
            String::new(),
        ),
        (
            "POST",
            format!("/v1/items/{polera_id}/variants"),
            serde_json::json!({ "name": "Hijack" }).to_string(),
        ),
        (
            "PATCH",
            format!("/v1/items/{polera_id}/variants/{v_negro_l_id}"),
            serde_json::json!({ "name": "Hijack" }).to_string(),
        ),
        (
            "DELETE",
            format!("/v1/items/{polera_id}/variants/{v_negro_l_id}"),
            String::new(),
        ),
    ] {
        let mut req = Request::builder()
            .method(method)
            .uri(uri)
            .header(HEADER_API_KEY, &key_b);
        if !body.is_empty() {
            req = req.header(header::CONTENT_TYPE, "application/json");
        }
        let resp = app
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    let search_b = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/items/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::from(
                    serde_json::to_string(&Criteria::new().with_filter(FilterGroup::And(vec![
                        FilterRule::Condition(FilterCondition::new(
                            "variant_attributes.color",
                            FilterOperator::Eq,
                            serde_json::json!("Negro"),
                        )),
                    ])))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(search_b.status(), StatusCode::OK);
    let search_b_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(search_b.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_b_json["data"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_catalog_sliding_debounce_postgres_rls_max_wait_threshold_and_anti_amplification() {
    use catalog_api::application::use_cases::webhook_use_cases::{
        execute_scheduled_flush, flush_all_webhooks,
    };
    use catalog_api::domain::repositories::{CatalogWebhookRepository, CreateCatalogWebhookData};
    use catalog_api::infrastructure::SqlxCatalogWebhookRepository;
    use ikeda_core::tenant::TenantContext;
    use ikeda_core::webhooks::{WebhookDelayScheduler, WebhookFlushPayload, WebhookTriggerMode};
    use std::sync::Mutex;

    let db_url = std::env::var("CATALOG_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
            .to_string()
    });
    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL catalog_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    struct SpyScheduler {
        delays: Mutex<Vec<u64>>,
    }

    #[async_trait::async_trait]
    impl WebhookDelayScheduler for SpyScheduler {
        async fn schedule_flush(
            &self,
            _payload: WebhookFlushPayload,
            delay_seconds: u64,
        ) -> Result<(), ikeda_core::error::AppError> {
            self.delays.lock().unwrap().push(delay_seconds);
            Ok(())
        }
        fn verify_callback_signature(
            &self,
            _signature_header: &str,
            _raw_body: &[u8],
        ) -> Result<(), ikeda_core::error::AppError> {
            Ok(())
        }
    }

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let repo = SqlxCatalogWebhookRepository::new(pool.clone());
    let scheduler = SpyScheduler {
        delays: Mutex::new(Vec::new()),
    };

    let hook = repo
        .create(CreateCatalogWebhookData {
            tenant_id: tenant_a,
            name: "Catalog Sliding Hook".to_string(),
            target_url: "https://localhost/blocked-ssrf-fast-test".to_string(),
            events: vec!["catalog.item.changed".to_string()],
            is_active: true,
            trigger_mode: WebhookTriggerMode::Debounced,
            cooldown_seconds: 60,
        })
        .await
        .expect("create catalog webhook");

    // 1. Mark pending twice: 1st schedules, 2nd coalesces
    let (first, cd) = repo.mark_pending(tenant_a, hook.id).await.unwrap().unwrap();
    assert!(first);
    assert_eq!(cd, 60);
    let (second, _) = repo.mark_pending(tenant_a, hook.id).await.unwrap().unwrap();
    assert!(!second);

    // 2. Callback arrives with last_change_at 20s ago -> defers by ~40s
    {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tenant_a.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            UPDATE catalog_webhooks
            SET pending_since = NOW() - INTERVAL '60 seconds',
                last_change_at = NOW() - INTERVAL '20 seconds',
                scheduled_for = NOW()
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(hook.id)
        .bind(tenant_a)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    let payload_a = WebhookFlushPayload {
        tenant_id: tenant_a,
        webhook_id: hook.id,
    };

    let res_defer = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(res_defer.flushed_count, 0);
    {
        let delays = scheduler.delays.lock().unwrap();
        assert_eq!(delays.len(), 1);
        assert!(
            (38..=42).contains(&delays[0]),
            "Expected ~40s deferred delay, got {}",
            delays[0]
        );
    }

    // 3. Duplicate callback in same cycle -> no-op, zero QStash amplification
    let res_dup = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(res_dup.flushed_count, 0);
    assert_eq!(scheduler.delays.lock().unwrap().len(), 1);

    // 4. RLS Isolation: Tenant B cannot see or claim Tenant A's webhook
    let res_rls = execute_scheduled_flush(
        &repo,
        &scheduler,
        WebhookFlushPayload {
            tenant_id: tenant_b,
            webhook_id: hook.id,
        },
    )
    .await
    .unwrap();
    assert_eq!(res_rls.flushed_count, 0);

    // 5. Threshold <= 5s -> claims & delivers immediately without re-scheduling
    {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tenant_a.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            UPDATE catalog_webhooks
            SET pending_since = NOW() - INTERVAL '80 seconds',
                last_change_at = NOW() - INTERVAL '57 seconds',
                scheduled_for = NOW()
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(hook.id)
        .bind(tenant_a)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    let res_threshold = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(res_threshold.flushed_count, 1);
    assert_eq!(res_threshold.results[0].flushed_changes, 2);
    assert_eq!(scheduler.delays.lock().unwrap().len(), 1);

    // 6. Anti-starvation max_wait ceiling (cooldown=60 -> max_wait=180s)
    repo.mark_pending(tenant_a, hook.id).await.unwrap();
    {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tenant_a.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            UPDATE catalog_webhooks
            SET pending_since = NOW() - INTERVAL '185 seconds',
                last_change_at = NOW(),
                scheduled_for = NOW()
            WHERE id = $1 AND tenant_id = $2
            "#,
        )
        .bind(hook.id)
        .bind(tenant_a)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    let res_max_wait = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(res_max_wait.flushed_count, 1);
    assert_eq!(scheduler.delays.lock().unwrap().len(), 1);

    // 7. Manual flush vs scheduled callback concurrency -> zero double-fire
    repo.mark_pending(tenant_a, hook.id).await.unwrap();
    let admin_ctx = TenantContext::new(tenant_a)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["catalog"]);
    let manual = flush_all_webhooks(&repo, &admin_ctx).await.unwrap();
    assert_eq!(manual.flushed_count, 1);

    let after_manual = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(after_manual.flushed_count, 0);
}

#[tokio::test]
async fn test_catalog_repository_batch_methods_rls_isolation_and_empty_slices() {
    use catalog_api::domain::models::{CatalogItem, NewCatalogItemParams};
    use catalog_api::domain::repositories::CatalogItemRepository;

    let db_url = std::env::var("CATALOG_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/catalog_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL catalog_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let repo = SqlxCatalogItemRepository::new(pool);
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();

    // Empty-slice short-circuits must succeed without querying DB
    assert!(repo
        .find_by_skus_batch(tenant_a, &[])
        .await
        .unwrap()
        .is_empty());
    assert!(repo
        .find_by_ids_batch(tenant_a, &[])
        .await
        .unwrap()
        .is_empty());
    assert!(repo.create_batch(tenant_a, &[]).await.unwrap().is_empty());
    assert!(repo.update_batch(tenant_a, &[]).await.unwrap().is_empty());

    let shared_sku = format!("BATCH-RLS-{}", Uuid::new_v4().simple());
    let mut item_a = CatalogItem::new(NewCatalogItemParams {
        tenant_id: tenant_a,
        category_id: None,
        sku: Some(shared_sku.clone()),
        name: "Batch Item A".to_string(),
        description: None,
        image_url: None,
        gallery_urls: vec![],
        base_price: 9_990,
        currency: "CLP".to_string(),
        tax_rate_bps: 1900,
        tax_included: true,
        details: ItemDetails::Product {
            unit_of_measure: Some("UNIT".to_string()),
            track_inventory: false,
        },
        is_active: true,
        metadata: serde_json::json!({ "origin": "batch" }),
        option_schema: vec![],
    })
    .unwrap();

    let created = repo
        .create_batch(tenant_a, std::slice::from_ref(&item_a))
        .await
        .unwrap();
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].id, item_a.id);

    // Tenant A finds by SKU batch; Tenant B sees nothing under RLS
    let found_a = repo
        .find_by_skus_batch(tenant_a, std::slice::from_ref(&shared_sku))
        .await
        .unwrap();
    assert_eq!(found_a.len(), 1);
    let found_b = repo
        .find_by_skus_batch(tenant_b, std::slice::from_ref(&shared_sku))
        .await
        .unwrap();
    assert!(found_b.is_empty());

    // Tenant B attempting update_batch on Tenant A's item updates 0 rows under RLS
    item_a.name = "Hijacked By B".to_string();
    let updated_by_b = repo
        .update_batch(tenant_b, std::slice::from_ref(&item_a))
        .await
        .unwrap();
    assert!(updated_by_b.is_empty());

    // Tenant A updating its own item via update_batch succeeds
    item_a.name = "Updated By A".to_string();
    item_a.base_price = 12_990;
    let updated_by_a = repo
        .update_batch(tenant_a, std::slice::from_ref(&item_a))
        .await
        .unwrap();
    assert_eq!(updated_by_a.len(), 1);
    assert_eq!(updated_by_a[0].name, "Updated By A");
    assert_eq!(updated_by_a[0].base_price, 12_990);
}
