use super::use_cases::*;
use crate::domain::models::{
    BundleComponent, CatalogItem, CatalogItemVariant, Category, ItemDetails,
};
use crate::domain::repositories::{
    CatalogItemRepository, CatalogItemSearchPage, CategoryRepository,
};
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct MockCategoryRepo {
    categories: Mutex<Vec<Category>>,
}

#[async_trait]
impl CategoryRepository for MockCategoryRepo {
    async fn create(&self, _tenant_id: Uuid, category: &Category) -> Result<Category, AppError> {
        self.categories.lock().unwrap().push(category.clone());
        Ok(category.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Category>, AppError> {
        Ok(self
            .categories
            .lock()
            .unwrap()
            .iter()
            .find(|c| c.tenant_id == tenant_id && c.id == id && !c.is_deleted())
            .cloned())
    }

    async fn find_by_slug(
        &self,
        tenant_id: Uuid,
        slug: &str,
    ) -> Result<Option<Category>, AppError> {
        Ok(self
            .categories
            .lock()
            .unwrap()
            .iter()
            .find(|c| c.tenant_id == tenant_id && c.slug == slug && !c.is_deleted())
            .cloned())
    }

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<Category>, AppError> {
        Ok(self
            .categories
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.tenant_id == tenant_id && !c.is_deleted())
            .cloned()
            .collect())
    }

    async fn update(&self, tenant_id: Uuid, category: &Category) -> Result<Category, AppError> {
        let mut lock = self.categories.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|c| c.tenant_id == tenant_id && c.id == category.id && !c.is_deleted())
        {
            lock[pos] = category.clone();
            Ok(category.clone())
        } else {
            Err(AppError::NotFound("Category not found".into()))
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.categories.lock().unwrap();
        if let Some(c) = lock
            .iter_mut()
            .find(|c| c.tenant_id == tenant_id && c.id == id && !c.is_deleted())
        {
            c.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Default)]
struct MockItemRepo {
    items: Mutex<Vec<CatalogItem>>,
    variants: Mutex<Vec<CatalogItemVariant>>,
    fail_create_batch: AtomicBool,
    fail_create_sku: Mutex<Option<String>>,
    create_batch_calls: AtomicUsize,
    update_batch_calls: AtomicUsize,
    find_by_sku_calls: AtomicUsize,
    find_by_ids_batch_calls: AtomicUsize,
}

#[async_trait]
impl CatalogItemRepository for MockItemRepo {
    async fn create(&self, _tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        if let Some(ref fail_sku) = *self.fail_create_sku.lock().unwrap() {
            if item.sku.as_deref() == Some(fail_sku.as_str()) {
                return Err(AppError::Conflict(
                    "Simulated concurrent duplicate SKU".to_string(),
                ));
            }
        }
        self.items.lock().unwrap().push(item.clone());
        Ok(item.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<CatalogItem>, AppError> {
        let item = self
            .items
            .lock()
            .unwrap()
            .iter()
            .find(|i| i.tenant_id == tenant_id && i.id == id && !i.is_deleted())
            .cloned();
        Ok(item.map(|mut i| {
            i.variants = self
                .variants
                .lock()
                .unwrap()
                .iter()
                .filter(|v| v.tenant_id == tenant_id && v.item_id == id && !v.is_deleted())
                .cloned()
                .collect();
            i
        }))
    }

    async fn find_by_sku(
        &self,
        tenant_id: Uuid,
        sku: &str,
    ) -> Result<Option<CatalogItem>, AppError> {
        self.find_by_sku_calls.fetch_add(1, Ordering::SeqCst);
        Ok(self
            .items
            .lock()
            .unwrap()
            .iter()
            .find(|i| i.tenant_id == tenant_id && i.sku.as_deref() == Some(sku) && !i.is_deleted())
            .cloned())
    }

    async fn find_by_skus_batch(
        &self,
        tenant_id: Uuid,
        skus: &[String],
    ) -> Result<Vec<CatalogItem>, AppError> {
        if skus.is_empty() {
            return Ok(Vec::new());
        }
        Ok(self
            .items
            .lock()
            .unwrap()
            .iter()
            .filter(|i| {
                i.tenant_id == tenant_id
                    && !i.is_deleted()
                    && i.sku
                        .as_deref()
                        .is_some_and(|s| skus.iter().any(|cand| cand == s))
            })
            .cloned()
            .collect())
    }

    async fn find_by_ids_batch(
        &self,
        tenant_id: Uuid,
        ids: &[Uuid],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.find_by_ids_batch_calls.fetch_add(1, Ordering::SeqCst);
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        Ok(self
            .items
            .lock()
            .unwrap()
            .iter()
            .filter(|i| i.tenant_id == tenant_id && !i.is_deleted() && ids.contains(&i.id))
            .cloned()
            .collect())
    }

    async fn create_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.create_batch_calls.fetch_add(1, Ordering::SeqCst);
        if items.is_empty() {
            return Ok(Vec::new());
        }
        if self.fail_create_batch.load(Ordering::SeqCst) {
            return Err(AppError::Conflict(
                "Simulated batch catalog insert conflict".into(),
            ));
        }
        let mut lock = self.items.lock().unwrap();
        let mut created = Vec::with_capacity(items.len());
        for item in items {
            assert_eq!(item.tenant_id, tenant_id);
            lock.push(item.clone());
            created.push(item.clone());
        }
        Ok(created)
    }

    async fn update_batch(
        &self,
        tenant_id: Uuid,
        items: &[CatalogItem],
    ) -> Result<Vec<CatalogItem>, AppError> {
        self.update_batch_calls.fetch_add(1, Ordering::SeqCst);
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let mut lock = self.items.lock().unwrap();
        let mut updated = Vec::with_capacity(items.len());
        for item in items {
            if let Some(pos) = lock
                .iter()
                .position(|i| i.tenant_id == tenant_id && i.id == item.id && !i.is_deleted())
            {
                lock[pos] = item.clone();
                updated.push(item.clone());
            } else {
                return Err(AppError::NotFound("Item not found".into()));
            }
        }
        Ok(updated)
    }

    async fn search_by_criteria(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<CatalogItemSearchPage, AppError> {
        let all: Vec<CatalogItem> = self
            .items
            .lock()
            .unwrap()
            .iter()
            .filter(|i| i.tenant_id == tenant_id && !i.is_deleted())
            .cloned()
            .collect();
        let total_items = all.len() as u64;
        let pagination = criteria.pagination.unwrap_or_default();
        let items = all
            .into_iter()
            .skip(pagination.offset() as usize)
            .take(pagination.sql_limit() as usize)
            .collect();
        Ok(CatalogItemSearchPage { items, total_items })
    }

    async fn update(&self, tenant_id: Uuid, item: &CatalogItem) -> Result<CatalogItem, AppError> {
        let mut lock = self.items.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|i| i.tenant_id == tenant_id && i.id == item.id && !i.is_deleted())
        {
            lock[pos] = item.clone();
            Ok(item.clone())
        } else {
            Err(AppError::NotFound("Item not found".into()))
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.items.lock().unwrap();
        if let Some(i) = lock
            .iter_mut()
            .find(|i| i.tenant_id == tenant_id && i.id == id && !i.is_deleted())
        {
            i.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    async fn list_variants(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
    ) -> Result<Vec<CatalogItemVariant>, AppError> {
        let mut list: Vec<CatalogItemVariant> = self
            .variants
            .lock()
            .unwrap()
            .iter()
            .filter(|v| v.tenant_id == tenant_id && v.item_id == item_id && !v.is_deleted())
            .cloned()
            .collect();
        list.sort_by(|a, b| {
            a.display_order
                .cmp(&b.display_order)
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
        Ok(list)
    }

    async fn add_variant(
        &self,
        _tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        self.variants.lock().unwrap().push(variant.clone());
        Ok(variant.clone())
    }

    async fn find_variant_by_id(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<Option<CatalogItemVariant>, AppError> {
        Ok(self
            .variants
            .lock()
            .unwrap()
            .iter()
            .find(|v| {
                v.tenant_id == tenant_id
                    && v.item_id == item_id
                    && v.id == variant_id
                    && !v.is_deleted()
            })
            .cloned())
    }

    async fn update_variant(
        &self,
        tenant_id: Uuid,
        variant: &CatalogItemVariant,
    ) -> Result<CatalogItemVariant, AppError> {
        let mut lock = self.variants.lock().unwrap();
        if let Some(pos) = lock.iter().position(|v| {
            v.tenant_id == tenant_id
                && v.item_id == variant.item_id
                && v.id == variant.id
                && !v.is_deleted()
        }) {
            lock[pos] = variant.clone();
            Ok(variant.clone())
        } else {
            Err(AppError::NotFound("Variant not found".into()))
        }
    }

    async fn delete_variant(
        &self,
        tenant_id: Uuid,
        item_id: Uuid,
        variant_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut lock = self.variants.lock().unwrap();
        if let Some(v) = lock.iter_mut().find(|v| {
            v.tenant_id == tenant_id
                && v.item_id == item_id
                && v.id == variant_id
                && !v.is_deleted()
        }) {
            v.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[tokio::test]
async fn test_create_service_product_and_bundle_with_validations() {
    let cat_repo = Arc::new(MockCategoryRepo::default());
    let item_repo = Arc::new(MockItemRepo::default());
    let create_item = CreateCatalogItemUseCase::new(cat_repo, item_repo.clone());
    let tenant_id = Uuid::new_v4();

    // 1. Create SERVICE
    let svc = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("SVC-MASAJE-60".to_string()),
                name: "Masaje Descontracturante".to_string(),
                description: Some("Sesión de 60 minutos".to_string()),
                image_url: Some("https://cdn.example.com/catalog/masaje.webp".to_string()),
                gallery_urls: vec!["https://cdn.example.com/catalog/masaje-2.webp".to_string()],
                base_price: 35_000,
                currency: Some("CLP".to_string()),
                tax_rate_bps: Some(1900),
                tax_included: Some(true),
                details: ItemDetails::Service {
                    duration_minutes: 60,
                    buffer_minutes: 10,
                },
                is_active: Some(true),
                metadata: Some(serde_json::json!({ "room_type": "spa" })),
                option_schema: vec![],
            },
        )
        .await
        .unwrap();
    assert_eq!(svc.details.item_type_str(), "SERVICE");
    assert_eq!(
        svc.image_url.as_deref(),
        Some("https://cdn.example.com/catalog/masaje.webp")
    );
    assert_eq!(svc.gallery_urls.len(), 1);

    // 2. Create PRODUCT
    let prod = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("PRD-ACEITE-250".to_string()),
                name: "Aceite Esencial Lavanda".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 12_990,
                currency: Some("CLP".to_string()),
                tax_rate_bps: Some(1900),
                tax_included: Some(true),
                details: ItemDetails::Product {
                    unit_of_measure: Some("ML".to_string()),
                    track_inventory: true,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();
    assert_eq!(prod.details.item_type_str(), "PRODUCT");

    // 3. Create BUNDLE combining svc + prod
    let bundle = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("BND-RELAX-01".to_string()),
                name: "Pack Relax Completo".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 42_000,
                currency: Some("CLP".to_string()),
                tax_rate_bps: Some(1900),
                tax_included: Some(true),
                details: ItemDetails::Bundle {
                    items: vec![
                        BundleComponent {
                            item_id: svc.id,
                            quantity: 1,
                        },
                        BundleComponent {
                            item_id: prod.id,
                            quantity: 1,
                        },
                    ],
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();
    assert_eq!(bundle.details.item_type_str(), "BUNDLE");

    // 4. Duplicate SKU in same tenant -> 409 Conflict
    let dup = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("SVC-MASAJE-60".to_string()),
                name: "Otro Servicio".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 20_000,
                currency: None,
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Service {
                    duration_minutes: 30,
                    buffer_minutes: 0,
                },
                is_active: None,
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(dup, AppError::Conflict(_)));

    // 5. Invalid SERVICE duration (0) -> 400 BadRequest
    let bad_dur = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: None,
                name: "Bad Service".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 10_000,
                currency: None,
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Service {
                    duration_minutes: 0,
                    buffer_minutes: 0,
                },
                is_active: None,
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_dur, AppError::BadRequest(_)));

    // 6. Negative base_price -> 400 BadRequest
    let bad_price = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: None,
                name: "Negative Price".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: -100,
                currency: None,
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: None,
                    track_inventory: false,
                },
                is_active: None,
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_price, AppError::BadRequest(_)));

    // 7. Batch lookup returns requested items & rejects > 100 IDs
    let batch_uc = GetCatalogItemsBatchUseCase::new(item_repo);
    let found = batch_uc
        .execute(tenant_id, vec![svc.id, prod.id])
        .await
        .unwrap();
    assert_eq!(found.len(), 2);

    let too_many: Vec<Uuid> = (0..=MAX_BATCH_IDS).map(|_| Uuid::new_v4()).collect();
    let batch_err = batch_uc.execute(tenant_id, too_many).await.unwrap_err();
    assert!(matches!(batch_err, AppError::BadRequest(_)));
}

#[tokio::test]
async fn test_image_url_validation_gallery_limits_and_patch_clear() {
    use crate::domain::models::{validate_gallery_urls, validate_image_url, MAX_IMAGE_URL_LEN};

    // Valid HTTPS URL
    assert!(validate_image_url("https://cdn.kropy.cl/img.webp", "image_url", false).is_ok());

    // HTTP rejected when allow_http=false, allowed when allow_http=true
    assert!(matches!(
        validate_image_url(
            "http://localhost:8087/v1/media/local/asset.webp",
            "image_url",
            false
        ),
        Err(AppError::BadRequest(_))
    ));
    assert!(validate_image_url(
        "http://localhost:8087/v1/media/local/asset.webp",
        "image_url",
        true
    )
    .is_ok());

    // Unsafe schemes and protocol-relative URLs rejected even when allow_http=true
    for bad in [
        "javascript:alert(1)",
        "data:image/svg+xml,<svg onload=alert(1)>",
        "//evil.example/img.png",
        "ftp://files.example/img.png",
        "not-a-url",
    ] {
        assert!(
            matches!(
                validate_image_url(bad, "image_url", true),
                Err(AppError::BadRequest(_))
            ),
            "Expected BadRequest for '{bad}'"
        );
    }

    // Overlong URL (> 2048 chars) rejected
    let overlong = format!("https://cdn.kropy.cl/{}", "a".repeat(MAX_IMAGE_URL_LEN));
    assert!(matches!(
        validate_image_url(&overlong, "image_url", true),
        Err(AppError::BadRequest(_))
    ));

    // Gallery: max 8 allowed, 9 rejected, duplicates rejected
    let eight: Vec<String> = (1..=8)
        .map(|i| format!("https://cdn.kropy.cl/item-{i}.webp"))
        .collect();
    assert_eq!(validate_gallery_urls(&eight, false).unwrap().len(), 8);

    let mut nine = eight.clone();
    nine.push("https://cdn.kropy.cl/item-9.webp".to_string());
    assert!(matches!(
        validate_gallery_urls(&nine, false),
        Err(AppError::BadRequest(_))
    ));

    let dup_gallery = vec![
        "https://cdn.kropy.cl/item-1.webp".to_string(),
        "https://cdn.kropy.cl/item-1.webp".to_string(),
    ];
    assert!(matches!(
        validate_gallery_urls(&dup_gallery, false),
        Err(AppError::BadRequest(_))
    ));

    // UpdateCatalogItemUseCase: omitting image_url preserves it, explicit null clears it
    let cat_repo = Arc::new(MockCategoryRepo::default());
    let item_repo = Arc::new(MockItemRepo::default());
    let create_uc = CreateCatalogItemUseCase::new(cat_repo.clone(), item_repo.clone());
    let update_uc = UpdateCatalogItemUseCase::new(cat_repo, item_repo);
    let tenant_id = Uuid::new_v4();

    let created = create_uc
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: None,
                name: "Shampoo Orgánico".to_string(),
                description: None,
                image_url: Some("https://cdn.kropy.cl/shampoo.webp".to_string()),
                gallery_urls: vec!["https://cdn.kropy.cl/shampoo-2.webp".to_string()],
                base_price: 9_990,
                currency: Some("CLP".to_string()),
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: Some("ML".to_string()),
                    track_inventory: true,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();

    // Omitting image_url in PATCH JSON leaves it untouched
    let cmd_keep: UpdateCatalogItemCommand =
        serde_json::from_str(r#"{"name": "Shampoo Orgánico 500ml"}"#).unwrap();
    let kept = update_uc
        .execute(tenant_id, created.id, cmd_keep)
        .await
        .unwrap();
    assert_eq!(
        kept.image_url.as_deref(),
        Some("https://cdn.kropy.cl/shampoo.webp")
    );
    assert_eq!(kept.gallery_urls.len(), 1);

    // Passing image_url: null clears image_url and gallery_urls: [] clears gallery
    let cmd_clear: UpdateCatalogItemCommand =
        serde_json::from_str(r#"{"image_url": null, "gallery_urls": []}"#).unwrap();
    let cleared = update_uc
        .execute(tenant_id, created.id, cmd_clear)
        .await
        .unwrap();
    assert_eq!(cleared.image_url, None);
    assert!(cleared.gallery_urls.is_empty());
}

#[tokio::test]
async fn test_bulk_import_catalog_tenant_isolation_anti_idor_and_validation() {
    let cat_repo = Arc::new(MockCategoryRepo::default());
    let item_repo = Arc::new(MockItemRepo::default());

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();

    let create_cat = CreateCategoryUseCase::new(cat_repo.clone());
    let cat_a = create_cat
        .execute(
            tenant_a,
            CreateCategoryCommand {
                parent_id: None,
                name: "Peluquería".to_string(),
                slug: "peluqueria".to_string(),
                description: None,
                display_order: 0,
                is_active: None,
            },
        )
        .await
        .unwrap();
    let cat_b = create_cat
        .execute(
            tenant_b,
            CreateCategoryCommand {
                parent_id: None,
                name: "Privada B".to_string(),
                slug: "privada-b".to_string(),
                description: None,
                display_order: 0,
                is_active: None,
            },
        )
        .await
        .unwrap();

    // Tenant B has an existing product with SKU "SKU-SHARED"
    let create_item = CreateCatalogItemUseCase::new(cat_repo.clone(), item_repo.clone());
    let item_b = create_item
        .execute(
            tenant_b,
            CreateCatalogItemCommand {
                category_id: Some(cat_b.id),
                sku: Some("SKU-SHARED".to_string()),
                name: "Original Tenant B Product".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 50000,
                currency: Some("CLP".to_string()),
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: Some("UNIT".to_string()),
                    track_inventory: false,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();

    let bulk_uc = BulkImportCatalogItemsUseCase::new(cat_repo.clone(), item_repo.clone());

    let raw_json = serde_json::json!({
        "duplicate_mode": "UPSERT",
        "items": [
            {
                "row_number": 2,
                "tenant_id": tenant_b,
                "item_type": "PRODUCT",
                "name": "Tenant A Same SKU",
                "sku": "SKU-SHARED",
                "category_name": "peluquería",
                "base_price": 12000,
                "currency": "CLP"
            },
            {
                "row_number": 3,
                "item_type": "SERVICE",
                "name": "Corte Sin SKU",
                "base_price": 15000,
                "duration_minutes": 30
            },
            {
                "row_number": 4,
                "item_type": "SERVICE",
                "name": "Corte Sin SKU",
                "base_price": 15000,
                "duration_minutes": 30
            },
            {
                "row_number": 5,
                "item_type": "PRODUCT",
                "name": "Cross Tenant Category Attack",
                "category_id": cat_b.id,
                "base_price": 1000
            },
            {
                "row_number": 6,
                "item_type": "PRODUCT",
                "name": "XSS Image",
                "image_url": "javascript:alert(1)",
                "base_price": 1000
            },
            {
                "row_number": 7,
                "item_type": "PRODUCT",
                "name": "Bad Currency",
                "base_price": 1000,
                "currency": "INVALID"
            },
            {
                "row_number": 8,
                "item_type": "PRODUCT",
                "name": "Negative Price",
                "base_price": -100,
                "currency": "CLP"
            }
        ]
    });
    let cmd: BulkImportCatalogItemsCommand = serde_json::from_value(raw_json).unwrap();
    let res = bulk_uc.execute(tenant_a, cmd).await.unwrap();

    assert_eq!(res.created, 3);
    assert_eq!(res.updated, 0);
    assert_eq!(res.skipped, 0);
    assert_eq!(res.failed, 4);
    assert_eq!(
        res.errors.iter().map(|e| e.row).collect::<Vec<_>>(),
        vec![5, 6, 7, 8]
    );

    // Tenant B item must be completely untouched
    let reloaded_b = item_repo
        .find_by_id(tenant_b, item_b.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reloaded_b.name, "Original Tenant B Product");
    assert_eq!(reloaded_b.base_price, 50000);

    // Tenant A item resolved category_name to cat_a.id
    let created_a = item_repo
        .find_by_sku(tenant_a, "SKU-SHARED")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(created_a.category_id, Some(cat_a.id));

    // > 200 items must fail with 422 UnprocessableEntity
    let too_many: Vec<BulkCatalogItemInput> = (0..201)
        .map(|i| BulkCatalogItemInput {
            item_type: "PRODUCT".to_string(),
            name: format!("Item {i}"),
            base_price: 1000,
            ..Default::default()
        })
        .collect();
    let err = bulk_uc
        .execute(
            tenant_a,
            BulkImportCatalogItemsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: too_many,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));
}

#[tokio::test]
async fn test_option_schema_variant_attributes_image_url_and_double_option_patch() {
    use crate::domain::models::{
        validate_option_schema, validate_variant_attributes, CatalogOptionAxis, MAX_OPTION_AXES,
        MAX_OPTION_VALUES_PER_AXIS, MAX_VARIANT_ATTRIBUTES,
    };
    use std::collections::BTreeMap;

    // 1. Valid option_schema
    let valid_schema = vec![
        CatalogOptionAxis {
            key: "color".to_string(),
            label: "Color".to_string(),
            values: vec!["Negro".to_string(), "Blanco".to_string()],
        },
        CatalogOptionAxis {
            key: "talla".to_string(),
            label: "Talla".to_string(),
            values: vec!["S".to_string(), "M".to_string(), "L".to_string()],
        },
    ];
    assert_eq!(validate_option_schema(&valid_schema).unwrap().len(), 2);

    // 2. Duplicate axis keys -> BadRequest
    let dup_axis = vec![
        CatalogOptionAxis {
            key: "color".to_string(),
            label: "Color".to_string(),
            values: vec!["Negro".to_string()],
        },
        CatalogOptionAxis {
            key: "color".to_string(),
            label: "Color 2".to_string(),
            values: vec!["Blanco".to_string()],
        },
    ];
    assert!(matches!(
        validate_option_schema(&dup_axis),
        Err(AppError::BadRequest(_))
    ));

    // 3. Invalid key characters -> BadRequest
    let bad_key = vec![CatalogOptionAxis {
        key: "Color!".to_string(),
        label: "Color".to_string(),
        values: vec!["Negro".to_string()],
    }];
    assert!(matches!(
        validate_option_schema(&bad_key),
        Err(AppError::BadRequest(_))
    ));

    // 4. Too many axes -> BadRequest
    let too_many_axes: Vec<CatalogOptionAxis> = (0..=MAX_OPTION_AXES)
        .map(|i| CatalogOptionAxis {
            key: format!("axis_{i}"),
            label: format!("Axis {i}"),
            values: vec!["A".to_string()],
        })
        .collect();
    assert!(matches!(
        validate_option_schema(&too_many_axes),
        Err(AppError::BadRequest(_))
    ));

    // 5. Too many values in an axis or empty values -> BadRequest
    let too_many_vals = vec![CatalogOptionAxis {
        key: "talla".to_string(),
        label: "Talla".to_string(),
        values: (0..=MAX_OPTION_VALUES_PER_AXIS)
            .map(|i| format!("V{i}"))
            .collect(),
    }];
    assert!(matches!(
        validate_option_schema(&too_many_vals),
        Err(AppError::BadRequest(_))
    ));
    let empty_vals = vec![CatalogOptionAxis {
        key: "talla".to_string(),
        label: "Talla".to_string(),
        values: vec![],
    }];
    assert!(matches!(
        validate_option_schema(&empty_vals),
        Err(AppError::BadRequest(_))
    ));

    // 6. Variant attributes limits & validation
    let mut too_many_attrs = BTreeMap::new();
    for i in 0..=MAX_VARIANT_ATTRIBUTES {
        too_many_attrs.insert(format!("k_{i}"), "val".to_string());
    }
    assert!(matches!(
        validate_variant_attributes(&too_many_attrs),
        Err(AppError::BadRequest(_))
    ));
    let mut bad_attr_key = BTreeMap::new();
    bad_attr_key.insert("Color".to_string(), "Negro".to_string());
    assert!(matches!(
        validate_variant_attributes(&bad_attr_key),
        Err(AppError::BadRequest(_))
    ));

    // 7. Create/Update variant with image_url safety & double-option clearing
    let cat_repo = Arc::new(MockCategoryRepo::default());
    let item_repo = Arc::new(MockItemRepo::default());
    let create_item = CreateCatalogItemUseCase::new(cat_repo, item_repo.clone());
    let create_var = CreateVariantUseCase::new(item_repo.clone());
    let update_var = UpdateVariantUseCase::new(item_repo.clone());
    let list_var = ListVariantsUseCase::new(item_repo.clone());
    let tenant_id = Uuid::new_v4();

    let item = create_item
        .execute(
            tenant_id,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("POL-BASE".to_string()),
                name: "Polera Básica".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 14_990,
                currency: Some("CLP".to_string()),
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: Some("UNIT".to_string()),
                    track_inventory: false,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: valid_schema,
            },
        )
        .await
        .unwrap();

    // Unsafe variant image_url rejected
    let bad_img = create_var
        .execute(
            tenant_id,
            item.id,
            CreateVariantCommand {
                name: "Negro / M".to_string(),
                sku: Some("POL-NEG-M".to_string()),
                price_override: Some(15_990),
                duration_override: None,
                attributes: BTreeMap::from([
                    ("color".to_string(), "Negro".to_string()),
                    ("talla".to_string(), "M".to_string()),
                ]),
                image_url: Some("javascript:alert(1)".to_string()),
                display_order: 1,
                is_active: Some(true),
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_img, AppError::BadRequest(_)));

    // Valid variant created
    let v1 = create_var
        .execute(
            tenant_id,
            item.id,
            CreateVariantCommand {
                name: "Negro / M".to_string(),
                sku: Some("POL-NEG-M".to_string()),
                price_override: Some(15_990),
                duration_override: Some(60),
                attributes: BTreeMap::from([
                    ("color".to_string(), "Negro".to_string()),
                    ("talla".to_string(), "M".to_string()),
                ]),
                image_url: Some("https://cdn.kropy.cl/polera-negra.webp".to_string()),
                display_order: 2,
                is_active: Some(true),
            },
        )
        .await
        .unwrap();

    let _v2 = create_var
        .execute(
            tenant_id,
            item.id,
            CreateVariantCommand {
                name: "Blanco / S".to_string(),
                sku: Some("POL-BLA-S".to_string()),
                price_override: None,
                duration_override: None,
                attributes: BTreeMap::from([
                    ("color".to_string(), "Blanco".to_string()),
                    ("talla".to_string(), "S".to_string()),
                ]),
                image_url: None,
                display_order: 1,
                is_active: Some(true),
            },
        )
        .await
        .unwrap();

    // ListVariantsUseCase orders by display_order ASC
    let listed = list_var.execute(tenant_id, item.id).await.unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].name, "Blanco / S");
    assert_eq!(listed[1].name, "Negro / M");

    // PATCH omitting nullable fields keeps existing values
    let cmd_keep: UpdateVariantCommand =
        serde_json::from_str(r#"{"name": "Negro / M (Edición)"}"#).unwrap();
    let kept = update_var
        .execute(tenant_id, item.id, v1.id, cmd_keep)
        .await
        .unwrap();
    assert_eq!(kept.sku.as_deref(), Some("POL-NEG-M"));
    assert_eq!(kept.price_override, Some(15_990));
    assert_eq!(kept.duration_override, Some(60));
    assert_eq!(
        kept.image_url.as_deref(),
        Some("https://cdn.kropy.cl/polera-negra.webp")
    );

    // PATCH passing explicit null clears sku, price_override, duration_override, image_url
    let cmd_clear: UpdateVariantCommand = serde_json::from_str(
        r#"{"sku": null, "price_override": null, "duration_override": null, "image_url": null}"#,
    )
    .unwrap();
    let cleared = update_var
        .execute(tenant_id, item.id, v1.id, cmd_clear)
        .await
        .unwrap();
    assert_eq!(cleared.sku, None);
    assert_eq!(cleared.price_override, None);
    assert_eq!(cleared.duration_override, None);
    assert_eq!(cleared.image_url, None);
}

#[tokio::test]
async fn test_bulk_import_items_intra_batch_duplicates_bundle_preload_and_fallback() {
    let cat_repo = Arc::new(MockCategoryRepo::default());
    let item_repo = Arc::new(MockItemRepo::default());
    let bulk_uc = BulkImportCatalogItemsUseCase::new(cat_repo.clone(), item_repo.clone());
    let tenant = Uuid::new_v4();

    // Seed two existing component items for bundle validation
    let create_item = CreateCatalogItemUseCase::new(cat_repo, item_repo.clone());
    let comp1 = create_item
        .execute(
            tenant,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("COMP-1".to_string()),
                name: "Componente 1".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 5_000,
                currency: Some("CLP".to_string()),
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: Some("UNIT".to_string()),
                    track_inventory: false,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();
    let comp2 = create_item
        .execute(
            tenant,
            CreateCatalogItemCommand {
                category_id: None,
                sku: Some("COMP-2".to_string()),
                name: "Componente 2".to_string(),
                description: None,
                image_url: None,
                gallery_urls: vec![],
                base_price: 8_000,
                currency: Some("CLP".to_string()),
                tax_rate_bps: None,
                tax_included: None,
                details: ItemDetails::Product {
                    unit_of_measure: Some("UNIT".to_string()),
                    track_inventory: false,
                },
                is_active: Some(true),
                metadata: None,
                option_schema: vec![],
            },
        )
        .await
        .unwrap();

    // Reset counters after seeding
    item_repo.find_by_sku_calls.store(0, Ordering::SeqCst);
    item_repo.find_by_ids_batch_calls.store(0, Ordering::SeqCst);

    // 1. Intra-batch SKIP + 2 bundles validated in a SINGLE find_by_ids_batch call
    let missing_comp = Uuid::new_v4();
    let skip_res = bulk_uc
        .execute(
            tenant,
            BulkImportCatalogItemsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: vec![
                    BulkCatalogItemInput {
                        row_number: Some(1),
                        item_type: "PRODUCT".to_string(),
                        name: "Prod Uno".to_string(),
                        sku: Some("DUP-SKU".to_string()),
                        base_price: 10_000,
                        ..Default::default()
                    },
                    BulkCatalogItemInput {
                        row_number: Some(2),
                        item_type: "PRODUCT".to_string(),
                        name: "Prod Duplicado".to_string(),
                        sku: Some("DUP-SKU".to_string()),
                        base_price: 12_000,
                        ..Default::default()
                    },
                    BulkCatalogItemInput {
                        row_number: Some(3),
                        item_type: "BUNDLE".to_string(),
                        name: "Pack Valido".to_string(),
                        sku: Some("PACK-OK".to_string()),
                        base_price: 11_000,
                        items: Some(vec![
                            BundleComponent {
                                item_id: comp1.id,
                                quantity: 1,
                            },
                            BundleComponent {
                                item_id: comp2.id,
                                quantity: 1,
                            },
                        ]),
                        ..Default::default()
                    },
                    BulkCatalogItemInput {
                        row_number: Some(4),
                        item_type: "BUNDLE".to_string(),
                        name: "Pack Invalido".to_string(),
                        sku: Some("PACK-BAD".to_string()),
                        base_price: 11_000,
                        items: Some(vec![BundleComponent {
                            item_id: missing_comp,
                            quantity: 1,
                        }]),
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();

    assert_eq!(skip_res.created, 2);
    assert_eq!(skip_res.skipped, 1);
    assert_eq!(skip_res.failed, 1);
    assert_eq!(skip_res.errors[0].row, 4);
    assert_eq!(item_repo.find_by_sku_calls.load(Ordering::SeqCst), 0);
    assert_eq!(item_repo.find_by_ids_batch_calls.load(Ordering::SeqCst), 1);
    assert_eq!(item_repo.create_batch_calls.load(Ordering::SeqCst), 1);
    assert_eq!(item_repo.update_batch_calls.load(Ordering::SeqCst), 0);

    // 2. Intra-batch create + UPSERT coalescing (never sent to both create_batch & update_batch)
    let upsert_res = bulk_uc
        .execute(
            tenant,
            BulkImportCatalogItemsCommand {
                duplicate_mode: DuplicateMode::Upsert,
                items: vec![
                    BulkCatalogItemInput {
                        row_number: Some(10),
                        item_type: "PRODUCT".to_string(),
                        name: "Coalesce Inicial".to_string(),
                        sku: Some("COAL-1".to_string()),
                        base_price: 1_000,
                        ..Default::default()
                    },
                    BulkCatalogItemInput {
                        row_number: Some(11),
                        item_type: "PRODUCT".to_string(),
                        name: "Coalesce Final".to_string(),
                        sku: Some("COAL-1".to_string()),
                        base_price: 2_500,
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(upsert_res.created, 1);
    assert_eq!(upsert_res.updated, 1);
    assert_eq!(upsert_res.failed, 0);
    assert_eq!(item_repo.create_batch_calls.load(Ordering::SeqCst), 2);
    assert_eq!(item_repo.update_batch_calls.load(Ordering::SeqCst), 0);

    let coalesced = item_repo
        .find_by_sku(tenant, "COAL-1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(coalesced.name, "Coalesce Final");
    assert_eq!(coalesced.base_price, 2_500);

    // 3. Fallback per-item when create_batch fails
    item_repo.fail_create_batch.store(true, Ordering::SeqCst);
    *item_repo.fail_create_sku.lock().unwrap() = Some("FAIL-SKU".to_string());
    let fallback_res = bulk_uc
        .execute(
            tenant,
            BulkImportCatalogItemsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: vec![
                    BulkCatalogItemInput {
                        row_number: Some(20),
                        item_type: "PRODUCT".to_string(),
                        name: "OK Fallback".to_string(),
                        sku: Some("OK-SKU".to_string()),
                        base_price: 3_000,
                        ..Default::default()
                    },
                    BulkCatalogItemInput {
                        row_number: Some(21),
                        item_type: "PRODUCT".to_string(),
                        name: "Conflict Fallback".to_string(),
                        sku: Some("FAIL-SKU".to_string()),
                        base_price: 3_000,
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(fallback_res.created, 1);
    assert_eq!(fallback_res.failed, 1);
    assert_eq!(fallback_res.errors.len(), 1);
    assert_eq!(fallback_res.errors[0].row, 21);
}
