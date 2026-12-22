use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{Duration, Utc};
use content_api::application::preview_token::PreviewTokenService;
use content_api::application::use_cases::{
    CreateArticleCommand, CreateCategoryCommand, CreateGalleryCommand, CreateGalleryItemCommand,
    CreateSectionCommand, CreateTagCommand, CreateWebhookCommand, UpdateArticleCommand,
    UpdateArticleStatusCommand, UpdateGalleryStatusCommand, UpdateSectionCommand,
    UpdateSectionStatusCommand,
};
use content_api::domain::models::{
    ArticleStatus, GalleryStatus, SectionFieldDefinition, SectionFieldType, SectionStatus,
};
use content_api::infrastructure::{
    NoopScheduler, SqlxApiKeyValidator, SqlxArticleRepository, SqlxGalleryRepository,
    SqlxSectionRepository, SqlxSiteSettingsRepository, SqlxTaxonomyRepository,
    SqlxWebhookRepository,
};
use content_api::presentation::{create_router, ApiDoc, AppState};
use ikeda_core::criteria::{
    Criteria, FilterCondition, FilterGroup, FilterOperator, FilterRule, Pagination,
};
use ikeda_core::tenant::{hash_api_key, CachedApiKeyValidator, HEADER_API_KEY};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tower::ServiceExt;
use utoipa::OpenApi;
use uuid::Uuid;

#[test]
fn test_content_openapi_spec_generation() {
    let openapi = ApiDoc::openapi();
    assert_eq!(openapi.info.title, "IkedaDev Content API");
    for path in [
        "/health",
        "/v1/articles",
        "/v1/articles/search",
        "/v1/articles/preview",
        "/v1/articles/by-slug/{slug}",
        "/v1/articles/{id}",
        "/v1/articles/{id}/status",
        "/v1/articles/{id}/revisions",
        "/v1/articles/{id}/revisions/{revision_id}/restore",
        "/v1/articles/{id}/preview-token",
        "/v1/internal/qstash/publish",
        "/v1/categories",
        "/v1/categories/{id}",
        "/v1/tags",
        "/v1/tags/{id}",
        "/v1/webhooks",
        "/v1/webhooks/{id}",
        "/v1/webhooks/{id}/test",
        "/v1/sections",
        "/v1/sections/by-key/{key}",
        "/v1/sections/{id}",
        "/v1/sections/{id}/status",
        "/v1/site-settings",
        "/v1/site-settings/schema",
        "/v1/galleries",
        "/v1/galleries/by-slug/{slug}",
        "/v1/galleries/{id}",
        "/v1/galleries/{id}/status",
        "/v1/galleries/{id}/items",
        "/v1/galleries/{id}/items/batch",
        "/v1/galleries/{id}/items/reorder",
        "/v1/galleries/{id}/items/{item_id}",
    ] {
        assert!(
            openapi.paths.paths.contains_key(path),
            "Missing OpenAPI path: {path}"
        );
    }

    // Regression: media endpoints have been extracted to services/media-api
    assert!(!openapi.paths.paths.contains_key("/v1/media"));
    assert!(!openapi.paths.paths.contains_key("/v1/media/presign"));
}

#[tokio::test]
async fn test_content_rls_isolation_lifecycle_criteria_and_signed_endpoints() {
    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL content_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_cnt_a_{}", Uuid::new_v4().simple());
    let key_a_staff_blog_write = format!("ik_cnt_a_stf_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_cnt_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key, scopes) in [
        (tenant_a, "Tenant A Content Key", &key_a, vec!["*"]),
        (
            tenant_a,
            "Tenant A Staff Blog Writer",
            &key_a_staff_blog_write,
            vec!["tenant:member", "content:blog:read", "content:blog:write"],
        ),
        (tenant_b, "Tenant B Content Key", &key_b, vec!["*"]),
    ] {
        let mut tx = pool.begin().await.expect("Failed to begin content key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_cnt_key', $3, $4, true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .bind(&scopes)
        .execute(&mut *tx)
        .await
        .expect("Failed to insert content API key");
        tx.commit().await.expect("Failed to commit content key tx");
    }

    let qstash_key = "test-integration-qstash-key";
    let state = AppState::new(
        Arc::new(SqlxArticleRepository::new(pool.clone())),
        Arc::new(SqlxSectionRepository::new(pool.clone())),
        Arc::new(SqlxSiteSettingsRepository::new(pool.clone())),
        Arc::new(SqlxGalleryRepository::new(pool.clone())),
        Arc::new(SqlxTaxonomyRepository::new(pool.clone())),
        Arc::new(SqlxWebhookRepository::new(pool.clone())),
        Arc::new(NoopScheduler::new(qstash_key)),
        PreviewTokenService::new("test-integration-preview-secret"),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // Regression: /v1/media is no longer served by content-api (extracted to media-api)
    let res_removed_media = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/media")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_removed_media.status(), StatusCode::NOT_FOUND);

    // 1. Tenant A creates Category, Tag, and Webhook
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
                        name: "Ingeniería".to_string(),
                        slug: None,
                        description: Some("Artículos técnicos".to_string()),
                        display_order: 1,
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

    let res_tag = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/tags")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateTagCommand {
                        name: "Rust".to_string(),
                        slug: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_tag.status(), StatusCode::CREATED);
    let tag_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_tag.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let tag_id = Uuid::parse_str(tag_json["data"]["id"].as_str().unwrap()).unwrap();

    // 1b. Blog Tags RBAC & Duplicate Conflict:
    // - Duplicate tag slug returns 409 Conflict
    let res_dup_tag = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/tags")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateTagCommand {
                        name: "rust".to_string(),
                        slug: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_dup_tag.status(), StatusCode::CONFLICT);

    // - Staff with content:blog:write gets 403 on POST /v1/tags and DELETE /v1/tags/{id},
    //   but CAN GET /v1/tags and assign existing tags to a DRAFT article.
    let res_staff_create_tag = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/tags")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff_blog_write)
                .body(Body::from(
                    serde_json::to_string(&CreateTagCommand {
                        name: "NoPermitida".to_string(),
                        slug: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_create_tag.status(), StatusCode::FORBIDDEN);

    let res_staff_del_tag = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/tags/{tag_id}"))
                .header(HEADER_API_KEY, &key_a_staff_blog_write)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_del_tag.status(), StatusCode::FORBIDDEN);

    let res_staff_list_tags = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/tags")
                .header(HEADER_API_KEY, &key_a_staff_blog_write)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_list_tags.status(), StatusCode::OK);

    let res_staff_draft_with_tag = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/articles")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a_staff_blog_write)
                .body(Body::from(
                    serde_json::to_string(&CreateArticleCommand {
                        title: "Borrador Staff con Etiqueta".to_string(),
                        category_id: Some(cat_id),
                        slug: None,
                        excerpt: None,
                        content_json: None,
                        content_html: Some("<p>Contenido borrador</p>".to_string()),
                        cover_image_url: None,
                        author_name_snapshot: None,
                        seo: None,
                        metadata: None,
                        tag_ids: vec![tag_id],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_draft_with_tag.status(), StatusCode::CREATED);

    let res_wh = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/webhooks")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateWebhookCommand {
                        name: "Cloudflare Pages".to_string(),
                        target_url:
                            "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test"
                                .to_string(),
                        events: None,
                        is_active: Some(false), // inactive so tests don't make external HTTP calls
                        trigger_mode: None,
                        cooldown_seconds: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_wh.status(), StatusCode::CREATED);
    let wh_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_wh.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let wh_id = Uuid::parse_str(wh_json["data"]["id"].as_str().unwrap()).unwrap();

    // 2. Tenant A creates a DRAFT article (with XSS payload that must be stripped)
    let unique_slug = format!("arquitectura-rust-{}", Uuid::new_v4().simple());
    let res_art = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/articles")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateArticleCommand {
                        category_id: Some(cat_id),
                        slug: Some(unique_slug.clone()),
                        title: "Arquitectura Multi-Tenant en Rust".to_string(),
                        excerpt: Some("Guía práctica".to_string()),
                        content_json: Some(serde_json::json!({ "type": "doc", "content": [] })),
                        content_html: Some("<p>Hola</p><script>alert(1)</script>".to_string()),
                        cover_image_url: Some("https://cdn.example.com/cover.webp".to_string()),
                        author_name_snapshot: Some("Admin Demo".to_string()),
                        seo: None,
                        metadata: Some(serde_json::json!({ "featured": "true" })),
                        tag_ids: vec![tag_id],
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_art.status(), StatusCode::CREATED);
    let art_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_art.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let article_id = Uuid::parse_str(art_json["data"]["id"].as_str().unwrap()).unwrap();
    assert_eq!(art_json["data"]["status"], "DRAFT");
    assert!(!art_json["data"]["content_html"]
        .as_str()
        .unwrap()
        .contains("<script"));

    // 3. STRICT RLS ISOLATION: Tenant B cannot access Tenant A's article, category, tag, or webhook
    for (method, uri) in [
        ("GET", format!("/v1/articles/{article_id}")),
        ("DELETE", format!("/v1/articles/{article_id}")),
        ("DELETE", format!("/v1/categories/{cat_id}")),
        ("DELETE", format!("/v1/tags/{tag_id}")),
        ("DELETE", format!("/v1/webhooks/{wh_id}")),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(&uri)
                    .header(HEADER_API_KEY, &key_b)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::NOT_FOUND,
            "Tenant B should get 404 on {method} {uri}"
        );
    }

    // Tenant B search returns 0 items
    let res_search_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/articles/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::from(
                    serde_json::to_string(&Criteria::default()).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_search_b.status(), StatusCode::OK);
    let search_b_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_search_b.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_b_json["data"].as_array().unwrap().len(), 0);

    // 4. Draft Preview Token -> GET /v1/articles/preview?token=... (NO API KEY / NO JWT)
    let res_pt = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/articles/{article_id}/preview-token"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_pt.status(), StatusCode::OK);
    let pt_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_pt.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let preview_token = pt_json["data"]["token"].as_str().unwrap();

    let res_preview = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/preview?token={preview_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_preview.status(), StatusCode::OK);

    // 5. Schedule -> QStash signed callback publishes it without TenantContext
    let res_sched = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/articles/{article_id}/status"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&UpdateArticleStatusCommand {
                        status: ArticleStatus::Scheduled,
                        scheduled_for: Some(Utc::now() + Duration::hours(1)),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_sched.status(), StatusCode::OK);

    let qstash_body = serde_json::to_vec(&serde_json::json!({
        "tenant_id": tenant_a,
        "article_id": article_id,
        "scheduled_for": (Utc::now() + Duration::hours(1)).to_rfc3339(),
    }))
    .unwrap();
    let body_hash = URL_SAFE_NO_PAD.encode(Sha256::digest(&qstash_body));
    let qstash_sig = encode(
        &Header::new(Algorithm::HS256),
        &serde_json::json!({
            "iss": "Upstash",
            "body": body_hash,
            "exp": (Utc::now() + Duration::minutes(5)).timestamp(),
        }),
        &EncodingKey::from_secret(qstash_key.as_bytes()),
    )
    .unwrap();

    let res_qstash = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/internal/qstash/publish")
                .header(header::CONTENT_TYPE, "application/json")
                .header("Upstash-Signature", &qstash_sig)
                .body(Body::from(qstash_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_qstash.status(), StatusCode::OK);
    let qstash_art: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_qstash.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(qstash_art["data"]["status"], "PUBLISHED");

    // 6. Edit PUBLISHED article -> creates revision -> restore revision
    let res_edit = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/articles/{article_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&UpdateArticleCommand {
                        title: Some("Título v2 Editado".to_string()),
                        content_html: Some("<p>Versión 2 actualizada</p>".to_string()),
                        ..Default::default()
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_edit.status(), StatusCode::OK);

    let res_revs = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/{article_id}/revisions"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_revs.status(), StatusCode::OK);
    let revs_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_revs.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let rev_id = Uuid::parse_str(revs_json["data"][0]["id"].as_str().unwrap()).unwrap();
    assert_eq!(
        revs_json["data"][0]["title"],
        "Arquitectura Multi-Tenant en Rust"
    );

    // Tenant B cannot read Tenant A's revisions (404)
    let res_revs_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/{article_id}/revisions"))
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_revs_b.status(), StatusCode::NOT_FOUND);

    // Restore revision
    let res_restore = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/v1/articles/{article_id}/revisions/{rev_id}/restore"
                ))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_restore.status(), StatusCode::OK);
    let restored_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_restore.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        restored_json["data"]["title"],
        "Arquitectura Multi-Tenant en Rust"
    );

    // 7. Criteria search with metadata JSONB filter + by-slug with ETag & 304 Not Modified
    let criteria = Criteria {
        filter: Some(FilterGroup::And(vec![
            FilterRule::Condition(FilterCondition {
                field: "status".to_string(),
                operator: FilterOperator::Eq,
                value: serde_json::json!("PUBLISHED"),
            }),
            FilterRule::Condition(FilterCondition {
                field: "metadata.featured".to_string(),
                operator: FilterOperator::Eq,
                value: serde_json::json!("true"),
            }),
        ])),
        order_by: None,
        pagination: Some(Pagination::new(1, 10)),
    };

    let res_search_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/articles/search")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(serde_json::to_string(&criteria).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_search_a.status(), StatusCode::OK);
    let search_a_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_search_a.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(search_a_json["data"].as_array().unwrap().len(), 1);

    let res_slug = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/by-slug/{unique_slug}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_slug.status(), StatusCode::OK);
    let etag = res_slug
        .headers()
        .get(header::ETAG)
        .expect("ETag header present")
        .to_str()
        .unwrap()
        .to_string();
    assert!(res_slug.headers().contains_key(header::CACHE_CONTROL));

    let res_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/by-slug/{unique_slug}"))
                .header(HEADER_API_KEY, &key_a)
                .header(header::IF_NONE_MATCH, &etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_304.status(), StatusCode::NOT_MODIFIED);

    // 8. Soft Delete article
    let res_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/articles/{article_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_del.status(), StatusCode::NO_CONTENT);

    let res_after_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/articles/{article_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_after_del.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_site_sections_rls_isolation_lifecycle_and_etag() {
    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL content_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_sec_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_sec_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key) in [
        (tenant_a, "Tenant A Section Key", &key_a),
        (tenant_b, "Tenant B Section Key", &key_b),
    ] {
        let mut tx = pool.begin().await.expect("Failed to begin section key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_sec_key', $3, '{"*"}', true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .execute(&mut *tx)
        .await
        .expect("Failed to insert section API key");
        tx.commit().await.expect("Failed to commit section key tx");
    }

    let state = AppState::new(
        Arc::new(SqlxArticleRepository::new(pool.clone())),
        Arc::new(SqlxSectionRepository::new(pool.clone())),
        Arc::new(SqlxSiteSettingsRepository::new(pool.clone())),
        Arc::new(SqlxGalleryRepository::new(pool.clone())),
        Arc::new(SqlxTaxonomyRepository::new(pool.clone())),
        Arc::new(SqlxWebhookRepository::new(pool.clone())),
        Arc::new(NoopScheduler::default()),
        PreviewTokenService::new("test-integration-preview-secret"),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // 1. Tenant A creates a dynamic section in DRAFT
    let res_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/sections")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&CreateSectionCommand {
                        section_key: "hero".to_string(),
                        title: "Portada Principal".to_string(),
                        description: Some("Hero del home en Astro".to_string()),
                        display_order: Some(1),
                        fields_schema: vec![
                            SectionFieldDefinition {
                                key: "headline".to_string(),
                                label: "Titular".to_string(),
                                field_type: SectionFieldType::Text,
                                required: true,
                                placeholder: None,
                                help_text: None,
                                fields: None,
                            },
                            SectionFieldDefinition {
                                key: "bio".to_string(),
                                label: "Bio".to_string(),
                                field_type: SectionFieldType::Richtext,
                                required: false,
                                placeholder: None,
                                help_text: None,
                                fields: None,
                            },
                        ],
                        content: Some(serde_json::json!({
                            "headline": "Hola Astro",
                            "bio": { "json": {}, "html": "<p>Seguro</p><script>alert(1)</script>" }
                        })),
                        is_structure_locked: Some(false),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_create.status(), StatusCode::CREATED);
    let created_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_create.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let section_id = created_json["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(created_json["data"]["status"], "DRAFT");
    let sanitized_bio = created_json["data"]["content"]["bio"]["html"]
        .as_str()
        .unwrap();
    assert!(sanitized_bio.contains("<p>Seguro</p>"));
    assert!(!sanitized_bio.contains("<script"));

    // 2. While DRAFT, GET /v1/sections/by-key/hero returns 404
    let res_draft_by_key = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/by-key/hero")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_draft_by_key.status(), StatusCode::NOT_FOUND);

    // 3. Edit DRAFT content
    let res_edit = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/sections/{section_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&UpdateSectionCommand {
                        content: Some(serde_json::json!({
                            "headline": "Hola Astro v2",
                            "bio": { "json": {}, "html": "<p>Actualizado</p>" }
                        })),
                        ..Default::default()
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_edit.status(), StatusCode::OK);

    // 4. Publish section
    let res_pub = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/sections/{section_id}/status"))
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::from(
                    serde_json::to_string(&UpdateSectionStatusCommand {
                        status: SectionStatus::Published,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_pub.status(), StatusCode::OK);

    // 5. RLS isolation: Tenant B cannot read Tenant A's section by id, by-key, or list
    let res_b_id = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/sections/{section_id}"))
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_id.status(), StatusCode::NOT_FOUND);

    let res_b_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections?status=PUBLISHED")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_list.status(), StatusCode::OK);
    let b_list_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_b_list.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(b_list_json["data"].as_array().unwrap().len(), 0);

    // 6. Tenant A reads GET /v1/sections?status=PUBLISHED with ETag & Cache-Control + 304
    let res_list_pub = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections?status=PUBLISHED")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_list_pub.status(), StatusCode::OK);
    let list_etag = res_list_pub
        .headers()
        .get(header::ETAG)
        .expect("Missing ETag on GET /v1/sections?status=PUBLISHED")
        .to_str()
        .unwrap()
        .to_string();
    assert!(res_list_pub.headers().contains_key(header::CACHE_CONTROL));

    let res_list_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections?status=PUBLISHED")
                .header(HEADER_API_KEY, &key_a)
                .header(header::IF_NONE_MATCH, &list_etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_list_304.status(), StatusCode::NOT_MODIFIED);

    // 7. Tenant A reads GET /v1/sections/by-key/hero with ETag & 304
    let res_by_key = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/by-key/hero")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_by_key.status(), StatusCode::OK);
    let key_etag = res_by_key
        .headers()
        .get(header::ETAG)
        .expect("Missing ETag on GET /v1/sections/by-key/hero")
        .to_str()
        .unwrap()
        .to_string();
    assert!(res_by_key.headers().contains_key(header::CACHE_CONTROL));

    let res_key_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/by-key/hero")
                .header(HEADER_API_KEY, &key_a)
                .header(header::IF_NONE_MATCH, &key_etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_key_304.status(), StatusCode::NOT_MODIFIED);

    // 8. Soft Delete section -> subsequent GET returns 404
    let res_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/sections/{section_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_del.status(), StatusCode::NO_CONTENT);

    let res_after_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/sections/{section_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_after_del.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_gallery_rls_isolation_caching_and_lifecycle() {
    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!(
                "PostgreSQL content_db not reachable at {db_url}. Skipping live gallery RLS test."
            );
            return;
        }
    };

    let galleries_enhanced: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'galleries' AND column_name = 'credit')",
    )
    .fetch_one(&pool)
    .await
    .unwrap_or(false);
    if !galleries_enhanced {
        eprintln!(
            "Enhanced 'public.galleries' columns not migrated yet in local content_db ({db_url}). Skipping live gallery RLS test."
        );
        return;
    }

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_gal_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_gal_b_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key) in [
        (tenant_a, "Tenant A Gallery Key", &key_a),
        (tenant_b, "Tenant B Gallery Key", &key_b),
    ] {
        let mut tx = pool.begin().await.expect("Failed to begin gallery key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_gal_key', $3, '{"*"}', true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .execute(&mut *tx)
        .await
        .expect("Failed to insert gallery API key");
        tx.commit().await.expect("Failed to commit gallery key tx");
    }

    let state = AppState::new(
        Arc::new(SqlxArticleRepository::new(pool.clone())),
        Arc::new(SqlxSectionRepository::new(pool.clone())),
        Arc::new(SqlxSiteSettingsRepository::new(pool.clone())),
        Arc::new(SqlxGalleryRepository::new(pool.clone())),
        Arc::new(SqlxTaxonomyRepository::new(pool.clone())),
        Arc::new(SqlxWebhookRepository::new(pool.clone())),
        Arc::new(NoopScheduler::with_optional_key(None)),
        PreviewTokenService::new("integration-test-preview-secret-at-least-32-bytes".to_string()),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(
            pool.clone(),
        ))),
    );
    let app = create_router(state);

    // 1. Tenant A creates a gallery in DRAFT
    let create_cmd = CreateGalleryCommand {
        title: "Eventos 2026".to_string(),
        slug: Some("eventos-2026".to_string()),
        description: Some("Album oficial".to_string()),
        cover_image_url: Some("https://cdn.example.com/cover.webp".to_string()),
        display_order: Some(0),
        event_date: None,
        category: Some("Eventos".to_string()),
        tags: Some(vec!["2026".to_string()]),
        location: Some("Auditorio Central".to_string()),
        credit: Some("Equipo Foto".to_string()),
        is_featured: Some(true),
        seo: None,
        metadata: None,
    };
    let res_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/galleries")
                .header(HEADER_API_KEY, &key_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&create_cmd).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_create.status(), StatusCode::CREATED);
    let body_bytes = axum::body::to_bytes(res_create.into_body(), usize::MAX)
        .await
        .unwrap();
    let created: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
    let gallery_id = created["data"]["id"].as_str().unwrap().to_string();

    // 2. Tenant A adds an item
    let item_cmd = CreateGalleryItemCommand {
        image_url: "https://cdn.example.com/photo1.webp".to_string(),
        title: Some("Foto 1".to_string()),
        caption: None,
        alt_text: Some("Escenario".to_string()),
        display_order: None,
        metadata: None,
    };
    let res_item = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/galleries/{gallery_id}/items"))
                .header(HEADER_API_KEY, &key_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&item_cmd).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_item.status(), StatusCode::CREATED);

    // 3. Tenant A publishes the gallery
    let res_pub = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/galleries/{gallery_id}/status"))
                .header(HEADER_API_KEY, &key_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&UpdateGalleryStatusCommand {
                        status: GalleryStatus::Published,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_pub.status(), StatusCode::OK);

    // 4. Tenant B RLS isolation: empty list, 404 by ID/slug, and 404 on adding item
    let res_b_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_list.status(), StatusCode::OK);
    let b_list_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_b_list.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(b_list_json["data"].as_array().unwrap().len(), 0);

    let res_b_id = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/galleries/{gallery_id}"))
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_id.status(), StatusCode::NOT_FOUND);

    let res_b_slug = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries/by-slug/eventos-2026")
                .header(HEADER_API_KEY, &key_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_slug.status(), StatusCode::NOT_FOUND);

    let res_b_add_item = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/galleries/{gallery_id}/items"))
                .header(HEADER_API_KEY, &key_b)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&item_cmd).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_add_item.status(), StatusCode::NOT_FOUND);

    // 4b. Tenant B cannot batch-add items into Tenant A's gallery (RLS isolation on items/batch)
    let batch_payload = serde_json::json!({
        "items": [
            {
                "image_url": "https://cdn.example.com/photo-batch-1.webp",
                "title": "Batch 1",
                "metadata": { "credit": "Foto Studio", "location": "Sala A" }
            }
        ]
    });
    let res_b_batch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/galleries/{gallery_id}/items/batch"))
                .header(HEADER_API_KEY, &key_b)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&batch_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b_batch.status(), StatusCode::NOT_FOUND);

    // Tenant A can batch-add items into its own gallery
    let res_a_batch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/galleries/{gallery_id}/items/batch"))
                .header(HEADER_API_KEY, &key_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&batch_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_a_batch.status(), StatusCode::CREATED);

    // 5. ETag + Cache-Control + 304 Not Modified on PUBLISHED list & by-slug
    let res_list_pub = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries?status=PUBLISHED&include_items=true")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_list_pub.status(), StatusCode::OK);
    let list_etag = res_list_pub
        .headers()
        .get(header::ETAG)
        .expect("Missing ETag on GET /v1/galleries?status=PUBLISHED")
        .to_str()
        .unwrap()
        .to_string();
    assert!(res_list_pub.headers().contains_key(header::CACHE_CONTROL));

    let res_list_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries?status=PUBLISHED&include_items=true")
                .header(HEADER_API_KEY, &key_a)
                .header(header::IF_NONE_MATCH, &list_etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_list_304.status(), StatusCode::NOT_MODIFIED);

    let res_by_slug = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries/by-slug/eventos-2026")
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_by_slug.status(), StatusCode::OK);
    let slug_etag = res_by_slug
        .headers()
        .get(header::ETAG)
        .expect("Missing ETag on GET /v1/galleries/by-slug/eventos-2026")
        .to_str()
        .unwrap()
        .to_string();

    let res_slug_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/galleries/by-slug/eventos-2026")
                .header(HEADER_API_KEY, &key_a)
                .header(header::IF_NONE_MATCH, &slug_etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_slug_304.status(), StatusCode::NOT_MODIFIED);

    // 6. Soft delete -> subsequent GET returns 404
    let res_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/v1/galleries/{gallery_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_del.status(), StatusCode::NO_CONTENT);

    let res_after_del = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/galleries/{gallery_id}"))
                .header(HEADER_API_KEY, &key_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_after_del.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_content_sliding_debounce_postgres_rls_max_wait_threshold_and_anti_amplification() {
    use content_api::application::use_cases::webhook_use_cases::{
        execute_scheduled_flush, flush_all_webhooks,
    };
    use content_api::domain::ports::{CreateWebhookData, WebhookRepository};
    use ikeda_core::tenant::TenantContext;
    use ikeda_core::webhooks::{WebhookDelayScheduler, WebhookFlushPayload, WebhookTriggerMode};
    use std::sync::Mutex;

    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });
    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL content_db not reachable at {db_url}. Skipping live DB test.");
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
    let repo = SqlxWebhookRepository::new(pool.clone());
    let scheduler = SpyScheduler {
        delays: Mutex::new(Vec::new()),
    };

    let hook = repo
        .create(CreateWebhookData {
            tenant_id: tenant_a,
            name: "Sliding Debounce Hook".to_string(),
            target_url: "https://localhost/blocked-ssrf-fast-test".to_string(),
            events: vec!["article.published".to_string()],
            is_active: true,
            trigger_mode: WebhookTriggerMode::Debounced,
            cooldown_seconds: 60,
        })
        .await
        .expect("create content webhook");

    // 1. Mark pending twice: 1st returns true, 2nd returns false (no extra initial QStash schedule)
    let (first, cd) = repo.mark_pending(tenant_a, hook.id).await.unwrap().unwrap();
    assert!(first);
    assert_eq!(cd, 60);
    let (second, _) = repo.mark_pending(tenant_a, hook.id).await.unwrap().unwrap();
    assert!(!second);

    // Simulate initial QStash callback arriving at t = +60s while a 2nd change arrived at t = +40s
    // (pending_since = NOW() - 60s, last_change_at = NOW() - 20s, scheduled_for = NOW())
    {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tenant_a.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            UPDATE publish_webhooks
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

    // 2. Callback defers by ~40s without delivering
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

    // 3. Duplicate / retry callback in the same deferred cycle -> no-op (zero QStash amplification)
    let res_dup = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(res_dup.flushed_count, 0);
    assert_eq!(scheduler.delays.lock().unwrap().len(), 1);

    // 4. RLS Isolation: Tenant B cannot see or claim Tenant A's pending webhook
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
    assert_eq!(scheduler.delays.lock().unwrap().len(), 1);

    // 5. Threshold <= 5s: remaining = 3s -> claims & delivers immediately without re-scheduling
    {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tenant_a.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            UPDATE publish_webhooks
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

    // 6. Anti-starvation max_wait ceiling (cooldown=60 -> max_wait=180s):
    // Even if last_change_at = NOW(), pending_since = NOW() - 185s forces immediate flush.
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
            UPDATE publish_webhooks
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
        .with_enabled_features(["blog"]);
    let manual = flush_all_webhooks(&repo, &admin_ctx).await.unwrap();
    assert_eq!(manual.flushed_count, 1);

    let after_manual = execute_scheduled_flush(&repo, &scheduler, payload_a.clone())
        .await
        .unwrap();
    assert_eq!(after_manual.flushed_count, 0);
}

#[tokio::test]
async fn test_site_sections_blueprint_export_import_rls_and_rbac() {
    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL content_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_platform_a = format!("ik_bp_pa_{}", Uuid::new_v4().simple());
    let key_admin_a = format!("ik_bp_ta_{}", Uuid::new_v4().simple());
    let key_platform_b = format!("ik_bp_pb_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key, scopes) in [
        (
            tenant_a,
            "Platform A",
            &key_platform_a,
            "{\"platform:admin\"}",
        ),
        (
            tenant_a,
            "Tenant Admin A",
            &key_admin_a,
            "{\"tenant:admin\"}",
        ),
        (
            tenant_b,
            "Platform B",
            &key_platform_b,
            "{\"platform:admin\"}",
        ),
    ] {
        let mut tx = pool
            .begin()
            .await
            .expect("Failed to begin blueprint key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_bp_key', $3, $4::text[], true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .bind(scopes)
        .execute(&mut *tx)
        .await
        .expect("Failed to insert blueprint API key");
        tx.commit()
            .await
            .expect("Failed to commit blueprint key tx");
    }

    let state = AppState::new(
        Arc::new(SqlxArticleRepository::new(pool.clone())),
        Arc::new(SqlxSectionRepository::new(pool.clone())),
        Arc::new(SqlxSiteSettingsRepository::new(pool.clone())),
        Arc::new(SqlxGalleryRepository::new(pool.clone())),
        Arc::new(SqlxTaxonomyRepository::new(pool.clone())),
        Arc::new(SqlxWebhookRepository::new(pool.clone())),
        Arc::new(NoopScheduler::default()),
        PreviewTokenService::new("test-integration-blueprint-secret"),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(pool))),
    );
    let app = create_router(state);

    // 1. tenant:admin receives 403 on export and import
    let res_forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/export")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_forbidden.status(), StatusCode::FORBIDDEN);

    // 2. platform:admin imports blueprint into Tenant A (with XSS in richtext sanitized by ammonia)
    let blueprint_payload = serde_json::json!({
        "schema_version": 1,
        "template": "barbershop-v1",
        "mode": "CREATE_ONLY",
        "include_content": true,
        "sections": [
            {
                "section_key": "hero",
                "title": "Portada",
                "display_order": 0,
                "status": "PUBLISHED",
                "is_structure_locked": true,
                "fields_schema": [
                    { "key": "headline", "label": "Titular", "type": "text", "required": true },
                    { "key": "bio", "label": "Bio", "type": "richtext", "required": false }
                ],
                "content": {
                    "headline": "Cliente Real A",
                    "bio": { "json": {}, "html": "<p>Seguro</p><script>alert(1)</script>" }
                }
            }
        ]
    });

    let res_import_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/sections/import")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(blueprint_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_import_a.status(), StatusCode::OK);
    let body_a: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_import_a.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body_a["data"]["created"], 1);

    // 3. Tenant B export sees 0 sections (strict RLS isolation)
    let res_export_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/export")
                .header(HEADER_API_KEY, &key_platform_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_export_b.status(), StatusCode::OK);
    let body_b: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_export_b.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body_b["data"]["sections"].as_array().unwrap().len(), 0);

    // 4. SYNC_SCHEMA on Tenant A updates fields_schema while preserving live client content & ammonia sanitization
    let sync_payload = serde_json::json!({
        "schema_version": 1,
        "mode": "SYNC_SCHEMA",
        "include_content": true,
        "overwrite_existing_content": false,
        "sections": [
            {
                "section_key": "hero",
                "title": "Portada Actualizada",
                "display_order": 1,
                "status": "DRAFT",
                "is_structure_locked": true,
                "fields_schema": [
                    { "key": "headline", "label": "Titular", "type": "text", "required": true },
                    { "key": "bio", "label": "Bio", "type": "richtext", "required": false },
                    { "key": "cta_label", "label": "Botón", "type": "text", "required": false }
                ],
                "content": { "headline": "NO DEBE PISAR AL CLIENTE" }
            }
        ]
    });
    let res_sync_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/sections/import")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(sync_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_sync_a.status(), StatusCode::OK);

    let res_export_a = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/export?include_content=true")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_export_a.status(), StatusCode::OK);
    let exported_a: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_export_a.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let hero = &exported_a["data"]["sections"][0];
    assert_eq!(hero["title"], "Portada Actualizada");
    assert_eq!(hero["fields_schema"].as_array().unwrap().len(), 3);
    assert_eq!(hero["content"]["headline"], "Cliente Real A");
    assert_eq!(hero["content"]["bio"]["html"], "<p>Seguro</p>");
    assert_eq!(hero["status"], "PUBLISHED");
}

#[tokio::test]
async fn test_site_settings_rls_rbac_validation_etag_webhooks_and_blueprint() {
    let db_url = std::env::var("CONTENT_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/content_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL content_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_platform_a = format!("ik_ss_pa_{}", Uuid::new_v4().simple());
    let key_admin_a = format!("ik_ss_ta_{}", Uuid::new_v4().simple());
    let key_staff_a = format!("ik_ss_st_{}", Uuid::new_v4().simple());
    let key_admin_b = format!("ik_ss_tb_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key, scopes) in [
        (
            tenant_a,
            "SS Platform A",
            &key_platform_a,
            "{\"platform:admin\"}",
        ),
        (
            tenant_a,
            "SS Tenant Admin A",
            &key_admin_a,
            "{\"tenant:admin\"}",
        ),
        (
            tenant_a,
            "SS Staff Write A",
            &key_staff_a,
            "{\"tenant:member\",\"content:sections:write\"}",
        ),
        (
            tenant_b,
            "SS Tenant Admin B",
            &key_admin_b,
            "{\"tenant:admin\"}",
        ),
    ] {
        let mut tx = pool
            .begin()
            .await
            .expect("Failed to begin site_settings key tx");
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .expect("Failed to set RLS context");
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, is_active)
            VALUES ($1, $2, 'ik_ss_key', $3, $4::text[], true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(hash_api_key(raw_key))
        .bind(scopes)
        .execute(&mut *tx)
        .await
        .expect("Failed to insert site_settings API key");
        tx.commit().await.expect("Failed to commit key tx");
    }

    let state = AppState::new(
        Arc::new(SqlxArticleRepository::new(pool.clone())),
        Arc::new(SqlxSectionRepository::new(pool.clone())),
        Arc::new(SqlxSiteSettingsRepository::new(pool.clone())),
        Arc::new(SqlxGalleryRepository::new(pool.clone())),
        Arc::new(SqlxTaxonomyRepository::new(pool.clone())),
        Arc::new(SqlxWebhookRepository::new(pool.clone())),
        Arc::new(NoopScheduler::default()),
        PreviewTokenService::new("test-integration-site-settings-secret"),
        Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(
            pool.clone(),
        ))),
    );
    let app = create_router(state);

    // 1. GET /v1/site-settings on unconfigured tenant returns 200 empty default with ETag + 304
    let res_empty = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/site-settings")
                .header(HEADER_API_KEY, &key_staff_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_empty.status(), StatusCode::OK);
    let initial_etag = res_empty
        .headers()
        .get(header::ETAG)
        .expect("ETag header missing")
        .to_str()
        .unwrap()
        .to_string();
    let empty_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_empty.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(empty_body["data"]["template_id"].is_null());
    assert_eq!(empty_body["data"]["settings_schema"], serde_json::json!([]));
    assert_eq!(empty_body["data"]["values"], serde_json::json!({}));

    let res_304 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/site-settings")
                .header(HEADER_API_KEY, &key_staff_a)
                .header(header::IF_NONE_MATCH, &initial_etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_304.status(), StatusCode::NOT_MODIFIED);

    // 2. RBAC: tenant:admin and staff receive 403 on PUT /v1/site-settings/schema
    let schema_payload = serde_json::json!({
        "template_id": "barber-modern",
        "schema_version": 1,
        "settings_schema": [
            {
                "key": "primary_color",
                "label": "Color primario",
                "type": "color",
                "group": "Colores",
                "default": "#1a73e8"
            },
            {
                "key": "theme_mode",
                "label": "Tema",
                "type": "select",
                "group": "Apariencia",
                "default": "light",
                "options": [
                    { "value": "light", "label": "Claro" },
                    { "value": "dark", "label": "Oscuro" }
                ]
            },
            {
                "key": "show_banner",
                "label": "Mostrar banner",
                "type": "boolean",
                "group": "Apariencia",
                "default": true
            },
            {
                "key": "logo_url",
                "label": "Logo",
                "type": "image",
                "group": "Marca"
            },
            {
                "key": "max_items",
                "label": "Máximo de ítems",
                "type": "number",
                "group": "Layout",
                "default": 6,
                "min": 1,
                "max": 24
            }
        ]
    });

    for forbidden_key in [&key_admin_a, &key_staff_a] {
        let res_forb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/v1/site-settings/schema")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, forbidden_key)
                    .body(Body::from(schema_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_forb.status(), StatusCode::FORBIDDEN);
    }

    // 3. platform:admin defines schema
    let res_put = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v1/site-settings/schema")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(schema_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_put.status(), StatusCode::OK);
    let put_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_put.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(put_body["data"]["template_id"], "barber-modern");
    assert_eq!(put_body["data"]["values"]["primary_color"], "#1a73e8");
    assert_eq!(put_body["data"]["values"]["theme_mode"], "light");

    // 4. Staff without publish receives 403 on PATCH /v1/site-settings
    let res_staff_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/site-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_staff_a)
                .body(Body::from(
                    serde_json::json!({ "values": { "primary_color": "#ff0000" } }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_staff_patch.status(), StatusCode::FORBIDDEN);

    // 5. Validation 422 checks (invalid color, invalid select, unknown key, javascript: URL)
    for bad_values in [
        serde_json::json!({ "values": { "primary_color": "red" } }),
        serde_json::json!({ "values": { "theme_mode": "neon" } }),
        serde_json::json!({ "values": { "unknown_key": "abc" } }),
        serde_json::json!({ "values": { "logo_url": "javascript:alert(1)" } }),
        serde_json::json!({ "values": { "max_items": 999 } }),
    ] {
        let res_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/v1/site-settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(HEADER_API_KEY, &key_admin_a)
                    .body(Body::from(bad_values.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bad.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    // 6. Create a MANUAL webhook subscribed to section.updated, then PATCH values and verify webhook marked pending
    let res_hook = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/webhooks")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::from(
                    serde_json::json!({
                        "name": "Site Settings Hook",
                        "target_url": "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test-ss",
                        "events": ["section.updated"],
                        "trigger_mode": "MANUAL"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_hook.status(), StatusCode::CREATED);

    let res_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/site-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::from(
                    serde_json::json!({
                        "values": {
                            "primary_color": "#0f172a",
                            "logo_url": "https://cdn.example.com/logo.webp"
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_patch.status(), StatusCode::OK);
    let patch_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_patch.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(patch_body["data"]["values"]["primary_color"], "#0f172a");
    assert_eq!(patch_body["data"]["values"]["theme_mode"], "light");
    assert_eq!(
        patch_body["data"]["values"]["logo_url"],
        "https://cdn.example.com/logo.webp"
    );

    // Give the spawned webhook task a brief moment to mark pending
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    let res_hooks = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/webhooks")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let hooks_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_hooks.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        hooks_body["data"][0]["pending_changes_count"]
            .as_i64()
            .unwrap_or(0)
            >= 1
    );

    // 7. RLS isolation: Tenant B does not see Tenant A's site_settings
    let res_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/site-settings")
                .header(HEADER_API_KEY, &key_admin_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_b.status(), StatusCode::OK);
    let body_b: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_b.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(body_b["data"]["template_id"].is_null());

    // 8. Blueprint import with `settings` preserves Tenant A's customized primary_color while merging new field default
    let bp_import = serde_json::json!({
        "schema_version": 1,
        "mode": "SYNC_SCHEMA",
        "include_content": true,
        "overwrite_existing_content": false,
        "sections": [
            {
                "section_key": "hero-ss",
                "title": "Hero",
                "fields_schema": [],
                "status": "DRAFT"
            }
        ],
        "settings": {
            "template_id": "barber-modern",
            "schema_version": 2,
            "schema": [
                {
                    "key": "primary_color",
                    "label": "Color primario",
                    "type": "color",
                    "group": "Colores",
                    "default": "#1a73e8"
                },
                {
                    "key": "accent_color",
                    "label": "Color acento",
                    "type": "color",
                    "group": "Colores",
                    "default": "#f59e0b"
                }
            ],
            "values": {
                "primary_color": "#ffffff"
            }
        }
    });
    let res_bp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/sections/import")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(bp_import.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bp.status(), StatusCode::OK);

    let res_after_bp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/site-settings")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let after_bp_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_after_bp.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(after_bp_body["data"]["schema_version"], 2);
    // Client customization preserved
    assert_eq!(after_bp_body["data"]["values"]["primary_color"], "#0f172a");
    // New field default merged
    assert_eq!(after_bp_body["data"]["values"]["accent_color"], "#f59e0b");

    // 9. SEO schema evolution: textarea, Unicode max_length, media_context whitelist, null image clear, and export/import roundtrip
    let invalid_media_ctx_schema = serde_json::json!({
        "template_id": "barber-modern",
        "schema_version": 3,
        "settings_schema": [
            {
                "key": "seo_og_image",
                "label": "Imagen OG",
                "type": "image",
                "group": "SEO",
                "media_context": "invalid_ctx"
            }
        ]
    });
    let res_bad_ctx = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v1/site-settings/schema")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(invalid_media_ctx_schema.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bad_ctx.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let seo_schema = serde_json::json!({
        "template_id": "barber-modern",
        "schema_version": 3,
        "settings_schema": [
            {
                "key": "primary_color",
                "label": "Color primario",
                "type": "color",
                "group": "Colores",
                "default": "#1a73e8"
            },
            {
                "key": "seo_default_description",
                "label": "Descripción SEO",
                "type": "textarea",
                "group": "SEO",
                "placeholder": "Resumen del sitio",
                "help_text": "Recomendado: 120–155 caracteres para Google",
                "max_length": 10
            },
            {
                "key": "seo_og_image",
                "label": "Imagen OG",
                "type": "image",
                "group": "SEO",
                "media_context": "content"
            }
        ]
    });
    let res_seo_put = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v1/site-settings/schema")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::from(seo_schema.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_seo_put.status(), StatusCode::OK);

    // Multibyte Unicode string of 11 chars exceeds max_length: 10 -> 422
    let res_unicode_err = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/site-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::from(
                    serde_json::json!({
                        "values": { "seo_default_description": "áéíóúñÁÉÍÓÚ" }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_unicode_err.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Valid 10-char multibyte textarea + valid image URL
    let res_seo_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/site-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::from(
                    serde_json::json!({
                        "values": {
                            "seo_default_description": "áéíóúñÁÉÍÓ",
                            "seo_og_image": "https://cdn.example.com/og-cover.webp"
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_seo_patch.status(), StatusCode::OK);

    // Cleanly clear image to null without 422
    let res_clear_img = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/v1/site-settings")
                .header(header::CONTENT_TYPE, "application/json")
                .header(HEADER_API_KEY, &key_admin_a)
                .body(Body::from(
                    serde_json::json!({
                        "values": { "seo_og_image": null }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_clear_img.status(), StatusCode::OK);
    let clear_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_clear_img.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(clear_body["data"]["values"]["seo_og_image"].is_null());

    // Export blueprint and verify new metadata is preserved
    let res_export = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/v1/sections/export?include_content=false")
                .header(HEADER_API_KEY, &key_platform_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_export.status(), StatusCode::OK);
    let export_body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res_export.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let exported_schema = export_body["data"]["settings"]["schema"]
        .as_array()
        .unwrap();
    assert_eq!(exported_schema[1]["type"], "textarea");
    assert_eq!(
        exported_schema[1]["help_text"],
        "Recomendado: 120–155 caracteres para Google"
    );
    assert_eq!(exported_schema[1]["max_length"], 10);
    assert_eq!(exported_schema[2]["media_context"], "content");
}
