use crate::application::preview_token::PreviewTokenService;
use crate::application::rbac::{
    require_content_publish, require_content_read, require_content_write,
};
use crate::application::use_cases::article_use_cases::{
    update_article, update_article_status, UpdateArticleCommand, UpdateArticleStatusCommand,
};
use crate::application::use_cases::webhook_use_cases::{create_webhook, CreateWebhookCommand};
use crate::domain::models::{Article, ArticleRevision, ArticleSeo, ArticleStatus, PublishWebhook};
use crate::domain::ports::{
    ArticleRepository, CreateArticleData, CreateRevisionData, CreateWebhookData,
    ScheduledPublishPayload, SchedulerPort, UpdateArticleData, UpdateWebhookData,
    WebhookRepository,
};
use crate::domain::services::{
    compute_reading_metrics, normalize_slug, sanitize_html, validate_webhook_target_url,
};
use crate::infrastructure::NoopScheduler;
use async_trait::async_trait;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[test]
fn test_ammonia_xss_sanitization() {
    let dirty = r#"
        <h2>Hola Mundo</h2>
        <script>alert('xss')</script>
        <p onclick="evil()">Texto <a href="javascript:alert(1)">malo</a> y <a href="https://ikedadev.com">bueno</a></p>
        <img src="https://cdn.example.com/a.webp" onerror="alert('img')" alt="Foto" />
    "#;
    let clean = sanitize_html(dirty);
    assert!(!clean.contains("<script"));
    assert!(!clean.contains("alert("));
    assert!(!clean.contains("onerror"));
    assert!(!clean.contains("onclick"));
    assert!(!clean.contains("javascript:"));
    assert!(clean.contains("<h2>Hola Mundo</h2>"));
    assert!(clean.contains("https://ikedadev.com"));
    assert!(clean.contains("noopener noreferrer"));
    assert!(clean.contains("https://cdn.example.com/a.webp"));
}

#[test]
fn test_slug_normalization() {
    assert_eq!(
        normalize_slug("  ¡Guía Rápida de Rust & Axum 2026! ", 180),
        "guia-rapida-de-rust-axum-2026"
    );
    assert_eq!(normalize_slug("Año Nuevo / Ñandú", 180), "ano-nuevo-nandu");
    assert_eq!(normalize_slug("a---b   c", 180), "a-b-c");
}

#[test]
fn test_reading_time_calculation() {
    assert_eq!(compute_reading_metrics("<p></p>"), (0, 1));
    let words_250 = format!("<p>{}</p>", vec!["rust"; 250].join(" "));
    assert_eq!(compute_reading_metrics(&words_250), (250, 2));
    let words_400 = format!("<p>{}</p>", vec!["axum"; 400].join(" "));
    assert_eq!(compute_reading_metrics(&words_400), (400, 2));
    let words_401 = format!("<p>{}</p>", vec!["axum"; 401].join(" "));
    assert_eq!(compute_reading_metrics(&words_401), (401, 3));
}

#[test]
fn test_anti_ssrf_webhook_url_validation() {
    let blocked = [
        "http://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/123",
        "https://localhost/hook",
        "https://127.0.0.1/hook",
        "https://127.10.20.30/hook",
        "https://10.0.0.1/hook",
        "https://172.16.0.5/hook",
        "https://192.168.1.10/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://[::1]/hook",
        "https://[fc00::1]/hook",
        "https://[fe80::1]/hook",
        "https://user:pass@api.vercel.com/v1/integrations/deploy/123",
    ];
    for url in blocked {
        assert!(
            validate_webhook_target_url(url).is_err(),
            "Expected SSRF validation to block '{url}'"
        );
    }

    let allowed = [
        "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc-123",
        "https://api.vercel.com/v1/integrations/deploy/prj_123/xyz",
        "https://api.netlify.com/build_hooks/65f000000000",
    ];
    for url in allowed {
        assert!(
            validate_webhook_target_url(url).is_ok(),
            "Expected SSRF validation to allow '{url}'"
        );
    }
}

#[test]
fn test_article_state_machine() {
    assert!(ArticleStatus::Draft.can_transition_to(ArticleStatus::Scheduled));
    assert!(ArticleStatus::Draft.can_transition_to(ArticleStatus::Published));
    assert!(ArticleStatus::Scheduled.can_transition_to(ArticleStatus::Published));
    assert!(ArticleStatus::Published.can_transition_to(ArticleStatus::Archived));
    assert!(ArticleStatus::Archived.can_transition_to(ArticleStatus::Draft));
    assert!(!ArticleStatus::Published.can_transition_to(ArticleStatus::Scheduled));
    assert!(!ArticleStatus::Archived.can_transition_to(ArticleStatus::Scheduled));
}

#[test]
fn test_rbac_matrix() {
    let tid = Uuid::new_v4();
    // Bare `staff` without explicit granular scopes must NOT get content read/write/publish
    let bare_staff_ctx = TenantContext::new(tid).with_scopes(vec!["staff".to_string()]);
    assert!(matches!(
        require_content_read(&bare_staff_ctx),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        require_content_write(&bare_staff_ctx),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        require_content_publish(&bare_staff_ctx),
        Err(AppError::Forbidden(_))
    ));

    let member_ctx = TenantContext::new(tid).with_scopes(vec![
        "tenant:member".to_string(),
        "content:read".to_string(),
        "content:write".to_string(),
    ]);
    assert!(require_content_read(&member_ctx).is_ok());
    assert!(require_content_write(&member_ctx).is_ok());
    assert!(matches!(
        require_content_publish(&member_ctx),
        Err(AppError::Forbidden(_))
    ));

    let admin_ctx = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);
    assert!(require_content_read(&admin_ctx).is_ok());
    assert!(require_content_write(&admin_ctx).is_ok());
    assert!(require_content_publish(&admin_ctx).is_ok());
}

#[test]
fn test_preview_token_sign_and_verify() {
    let svc = PreviewTokenService::new("test-secret-key-123");
    let tid = Uuid::new_v4();
    let aid = Uuid::new_v4();

    let generated = svc.generate(tid, aid).expect("should sign token");
    let verified = svc.verify(&generated.token).expect("should verify token");
    assert_eq!(verified.tenant_id, tid);
    assert_eq!(verified.article_id, aid);

    let wrong_svc = PreviewTokenService::new("different-secret");
    assert!(matches!(
        wrong_svc.verify(&generated.token),
        Err(AppError::Unauthorized(_))
    ));
}

#[test]
fn test_qstash_signature_verification() {
    let signing_key = "test-qstash-key";
    let scheduler = NoopScheduler::new(signing_key);
    let body = br#"{"tenant_id":"11111111-1111-4111-8111-111111111111"}"#;
    let body_hash = URL_SAFE_NO_PAD.encode(Sha256::digest(body));

    let claims = serde_json::json!({
        "iss": "Upstash",
        "body": body_hash,
        "exp": (Utc::now() + Duration::minutes(5)).timestamp(),
    });
    let sig = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(signing_key.as_bytes()),
    )
    .expect("encode jwt");

    assert!(scheduler.verify_signature(&sig, body).is_ok());
    assert!(matches!(
        scheduler.verify_signature(&sig, b"tampered"),
        Err(AppError::Unauthorized(_))
    ));
    assert!(matches!(
        scheduler.verify_signature("", body),
        Err(AppError::Unauthorized(_))
    ));
}

// --- In-memory mock repos to test RBAC enforcement in use cases ---

struct MockArticleRepo {
    article: Mutex<Article>,
}

#[async_trait]
impl ArticleRepository for MockArticleRepo {
    async fn create(&self, _data: CreateArticleData) -> Result<Article, AppError> {
        unreachable!()
    }
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Article>, AppError> {
        let guard = self.article.lock().unwrap();
        if guard.tenant_id == tenant_id && guard.id == id {
            Ok(Some(guard.clone()))
        } else {
            Ok(None)
        }
    }
    async fn find_by_slug(
        &self,
        _tenant_id: Uuid,
        _slug: &str,
    ) -> Result<Option<Article>, AppError> {
        Ok(None)
    }
    async fn search(
        &self,
        _tenant_id: Uuid,
        _criteria: &Criteria,
    ) -> Result<(Vec<Article>, u64), AppError> {
        Ok((vec![], 0))
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        data: UpdateArticleData,
    ) -> Result<Article, AppError> {
        let mut guard = self.article.lock().unwrap();
        if let Some(title) = data.title {
            guard.title = title;
        }
        Ok(guard.clone())
    }
    async fn update_status(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        status: ArticleStatus,
        published_at: Option<DateTime<Utc>>,
        scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<Article, AppError> {
        let mut guard = self.article.lock().unwrap();
        guard.status = status;
        guard.published_at = published_at;
        guard.scheduled_for = scheduled_for;
        Ok(guard.clone())
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<Article, AppError> {
        Ok(self.article.lock().unwrap().clone())
    }
    async fn create_revision(
        &self,
        data: CreateRevisionData,
        _keep_last: i64,
    ) -> Result<ArticleRevision, AppError> {
        Ok(ArticleRevision {
            id: Uuid::new_v4(),
            tenant_id: data.tenant_id,
            article_id: data.article_id,
            version_number: 1,
            title: data.title,
            content_json: data.content_json,
            content_html: data.content_html,
            edited_by: data.edited_by,
            created_at: Utc::now(),
        })
    }
    async fn list_revisions(
        &self,
        _tenant_id: Uuid,
        _article_id: Uuid,
    ) -> Result<Vec<ArticleRevision>, AppError> {
        Ok(vec![])
    }
    async fn find_revision(
        &self,
        _tenant_id: Uuid,
        _article_id: Uuid,
        _revision_id: Uuid,
    ) -> Result<Option<ArticleRevision>, AppError> {
        Ok(None)
    }
}

struct MockWebhookRepo;

#[async_trait]
impl WebhookRepository for MockWebhookRepo {
    async fn create(&self, data: CreateWebhookData) -> Result<PublishWebhook, AppError> {
        Ok(PublishWebhook {
            id: Uuid::new_v4(),
            tenant_id: data.tenant_id,
            name: data.name,
            target_url: data.target_url,
            events: data.events,
            is_active: data.is_active,
            trigger_mode: data.trigger_mode,
            cooldown_seconds: data.cooldown_seconds,
            pending_since: None,
            pending_changes_count: 0,
            last_triggered_at: None,
            last_status_code: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            deleted_at: None,
        })
    }
    async fn list(&self, _tenant_id: Uuid) -> Result<Vec<PublishWebhook>, AppError> {
        Ok(vec![])
    }
    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<PublishWebhook>, AppError> {
        Ok(None)
    }
    async fn find_active_for_event(
        &self,
        _tenant_id: Uuid,
        _event_name: &str,
    ) -> Result<Vec<PublishWebhook>, AppError> {
        Ok(vec![])
    }
    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _data: UpdateWebhookData,
    ) -> Result<PublishWebhook, AppError> {
        unreachable!()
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
        Ok(Some((true, 300)))
    }
    async fn claim_or_defer_scheduled_flush(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<crate::domain::ports::ScheduledFlushDecision, AppError> {
        Ok(crate::domain::ports::ScheduledFlushDecision::AlreadyFlushed)
    }
    async fn clear_scheduled_for(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _expected_scheduled_for: Option<DateTime<Utc>>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    async fn claim_pending_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<(PublishWebhook, i32)>, AppError> {
        Ok(None)
    }
    async fn claim_all_pending(
        &self,
        _tenant_id: Uuid,
    ) -> Result<Vec<(PublishWebhook, i32)>, AppError> {
        Ok(vec![])
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
        Ok(())
    }
}

fn sample_article(tenant_id: Uuid, status: ArticleStatus) -> Article {
    Article {
        id: Uuid::new_v4(),
        tenant_id,
        category_id: None,
        category: None,
        tags: vec![],
        slug: "sample".to_string(),
        title: "Sample".to_string(),
        excerpt: None,
        content_json: serde_json::json!({}),
        content_html: "<p>Hello</p>".to_string(),
        cover_image_url: None,
        status,
        published_at: None,
        scheduled_for: None,
        author_id: None,
        author_name_snapshot: None,
        word_count: 1,
        reading_time_minutes: 1,
        seo: ArticleSeo::default(),
        metadata: serde_json::json!({}),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        deleted_at: None,
    }
}

#[tokio::test]
async fn test_staff_cannot_publish_or_edit_published_or_create_webhooks() {
    let tid = Uuid::new_v4();
    let staff_ctx = TenantContext::new(tid).with_scopes(vec![
        "staff".to_string(),
        "content:read".to_string(),
        "content:write".to_string(),
    ]);
    let admin_ctx = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);
    let webhook_repo: Arc<dyn WebhookRepository> = Arc::new(MockWebhookRepo);
    let scheduler = NoopScheduler::default();

    // 1. Staff cannot create webhook -> 403
    let wh_res = create_webhook(
        webhook_repo.as_ref(),
        &staff_ctx,
        CreateWebhookCommand {
            name: "CF Pages".to_string(),
            target_url: "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/123"
                .to_string(),
            events: None,
            is_active: Some(true),
            trigger_mode: None,
            cooldown_seconds: None,
        },
    )
    .await;
    assert!(matches!(wh_res, Err(AppError::Forbidden(_))));

    // 2. Staff cannot publish a DRAFT article -> 403
    let draft = sample_article(tid, ArticleStatus::Draft);
    let draft_id = draft.id;
    let draft_repo = MockArticleRepo {
        article: Mutex::new(draft),
    };
    let pub_res = update_article_status(
        &draft_repo,
        &scheduler,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &staff_ctx,
        draft_id,
        UpdateArticleStatusCommand {
            status: ArticleStatus::Published,
            scheduled_for: None,
        },
    )
    .await;
    assert!(matches!(pub_res, Err(AppError::Forbidden(_))));

    // 3. Staff CAN edit a DRAFT article
    let edit_draft = update_article(
        &draft_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &staff_ctx,
        draft_id,
        UpdateArticleCommand {
            title: Some("Draft Updated by Staff".to_string()),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(edit_draft.is_ok());

    // 4. Staff CANNOT edit a PUBLISHED or SCHEDULED article -> 403
    for locked_status in [ArticleStatus::Published, ArticleStatus::Scheduled] {
        let locked = sample_article(tid, locked_status);
        let locked_id = locked.id;
        let locked_repo = MockArticleRepo {
            article: Mutex::new(locked),
        };
        let staff_edit = update_article(
            &locked_repo,
            webhook_repo.clone(),
            Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
            &staff_ctx,
            locked_id,
            UpdateArticleCommand {
                title: Some("Unauthorized Edit".to_string()),
                ..Default::default()
            },
            false,
        )
        .await;
        assert!(
            matches!(staff_edit, Err(AppError::Forbidden(_))),
            "Expected 403 when staff edits {locked_status:?}"
        );

        // Admin CAN edit it
        let admin_edit = update_article(
            &locked_repo,
            webhook_repo.clone(),
            Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
            &admin_ctx,
            locked_id,
            UpdateArticleCommand {
                title: Some("Admin Edit OK".to_string()),
                ..Default::default()
            },
            false,
        )
        .await;
        assert!(admin_edit.is_ok());
    }

    // Ensure ScheduledPublishPayload compiles cleanly in tests
    let _payload = ScheduledPublishPayload {
        tenant_id: tid,
        article_id: draft_id,
        scheduled_for: Utc::now() + Duration::hours(1),
    };
}

// ============================================================================
// Site Sections Unit Tests (XSS, URL Validation, Schema Limits, RBAC & Lock)
// ============================================================================

struct MockSectionRepo {
    section: Mutex<crate::domain::models::SiteSection>,
}

#[async_trait]
impl crate::domain::ports::SectionRepository for MockSectionRepo {
    async fn create(
        &self,
        data: crate::domain::ports::CreateSectionData,
    ) -> Result<crate::domain::models::SiteSection, AppError> {
        let now = Utc::now();
        let created = crate::domain::models::SiteSection {
            id: Uuid::new_v4(),
            tenant_id: data.tenant_id,
            section_key: data.section_key,
            title: data.title,
            description: data.description,
            display_order: data.display_order,
            fields_schema: data.fields_schema,
            content: data.content,
            status: crate::domain::models::SectionStatus::Draft,
            is_structure_locked: data.is_structure_locked,
            published_at: None,
            updated_by: data.updated_by,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        *self.section.lock().unwrap() = created.clone();
        Ok(created)
    }

    async fn list(
        &self,
        _tenant_id: Uuid,
        status: Option<crate::domain::models::SectionStatus>,
    ) -> Result<Vec<crate::domain::models::SiteSection>, AppError> {
        let s = self.section.lock().unwrap().clone();
        if status.is_none() || status == Some(s.status) {
            Ok(vec![s])
        } else {
            Ok(vec![])
        }
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<crate::domain::models::SiteSection>, AppError> {
        let s = self.section.lock().unwrap().clone();
        if s.tenant_id == tenant_id && s.id == id {
            Ok(Some(s))
        } else {
            Ok(None)
        }
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        section_key: &str,
    ) -> Result<Option<crate::domain::models::SiteSection>, AppError> {
        let s = self.section.lock().unwrap().clone();
        if s.tenant_id == tenant_id && s.section_key == section_key {
            Ok(Some(s))
        } else {
            Ok(None)
        }
    }

    async fn update(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        data: crate::domain::ports::UpdateSectionData,
    ) -> Result<crate::domain::models::SiteSection, AppError> {
        let mut guard = self.section.lock().unwrap();
        if let Some(key) = data.section_key {
            guard.section_key = key;
        }
        if let Some(title) = data.title {
            guard.title = title;
        }
        if let Some(schema) = data.fields_schema {
            guard.fields_schema = schema;
        }
        if let Some(content) = data.content {
            guard.content = content;
        }
        if let Some(locked) = data.is_structure_locked {
            guard.is_structure_locked = locked;
        }
        guard.updated_at = Utc::now();
        Ok(guard.clone())
    }

    async fn update_status(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        status: crate::domain::models::SectionStatus,
        published_at: Option<chrono::DateTime<Utc>>,
        _updated_by: Option<Uuid>,
    ) -> Result<crate::domain::models::SiteSection, AppError> {
        let mut guard = self.section.lock().unwrap();
        guard.status = status;
        guard.published_at = published_at;
        guard.updated_at = Utc::now();
        Ok(guard.clone())
    }

    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
        Ok(())
    }

    async fn import_blueprint(
        &self,
        tenant_id: Uuid,
        mode: crate::domain::models::SectionImportMode,
        overwrite_existing_content: bool,
        allow_http_urls: bool,
        _updated_by: Option<Uuid>,
        items: Vec<crate::domain::ports::ImportSectionPreparedItem>,
    ) -> Result<crate::domain::ports::ImportBlueprintOutcome, AppError> {
        use crate::domain::models::{ImportSectionsResult, SectionImportMode, SectionStatus};
        use crate::domain::section_services::validate_and_sanitize_content;

        let mut guard = self.section.lock().unwrap();
        let mut created = 0usize;
        let mut updated = 0usize;
        let mut skipped = 0usize;
        let mut section_keys = Vec::new();
        let mut published_webhook_target = None;

        for item in items {
            if guard.tenant_id == tenant_id && guard.section_key == item.section_key {
                match mode {
                    SectionImportMode::CreateOnly => {
                        skipped += 1;
                    }
                    SectionImportMode::SyncSchema => {
                        guard.title = item.title;
                        guard.description = item.description;
                        guard.display_order = item.display_order;
                        guard.fields_schema = item.fields_schema.clone();
                        guard.is_structure_locked = item.is_structure_locked;
                        if overwrite_existing_content {
                            let raw = item
                                .raw_overwrite_content
                                .unwrap_or_else(|| serde_json::json!({}));
                            guard.content = validate_and_sanitize_content(
                                &item.fields_schema,
                                &raw,
                                guard.status == SectionStatus::Published,
                                allow_http_urls,
                            )?;
                        }
                        guard.updated_at = Utc::now();
                        updated += 1;
                        if guard.status == SectionStatus::Published
                            && published_webhook_target.is_none()
                        {
                            published_webhook_target = Some((guard.id, item.section_key.clone()));
                        }
                        section_keys.push(item.section_key);
                    }
                }
            } else {
                created += 1;
                if item.new_status == SectionStatus::Published && published_webhook_target.is_none()
                {
                    published_webhook_target = Some((Uuid::new_v4(), item.section_key.clone()));
                }
                section_keys.push(item.section_key);
            }
        }

        Ok(crate::domain::ports::ImportBlueprintOutcome {
            result: ImportSectionsResult {
                created,
                updated,
                skipped,
                section_keys,
            },
            published_webhook_target,
        })
    }
}

fn sample_section(
    tenant_id: Uuid,
    status: crate::domain::models::SectionStatus,
    locked: bool,
) -> crate::domain::models::SiteSection {
    use crate::domain::models::{SectionFieldDefinition, SectionFieldType};
    crate::domain::models::SiteSection {
        id: Uuid::new_v4(),
        tenant_id,
        section_key: "hero".to_string(),
        title: "Portada".to_string(),
        description: None,
        display_order: 0,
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
                key: "body".to_string(),
                label: "Cuerpo".to_string(),
                field_type: SectionFieldType::Richtext,
                required: false,
                placeholder: None,
                help_text: None,
                fields: None,
            },
            SectionFieldDefinition {
                key: "faqs".to_string(),
                label: "FAQs".to_string(),
                field_type: SectionFieldType::Repeater,
                required: false,
                placeholder: None,
                help_text: None,
                fields: Some(vec![
                    SectionFieldDefinition {
                        key: "question".to_string(),
                        label: "Pregunta".to_string(),
                        field_type: SectionFieldType::Text,
                        required: true,
                        placeholder: None,
                        help_text: None,
                        fields: None,
                    },
                    SectionFieldDefinition {
                        key: "answer".to_string(),
                        label: "Respuesta".to_string(),
                        field_type: SectionFieldType::Richtext,
                        required: false,
                        placeholder: None,
                        help_text: None,
                        fields: None,
                    },
                ]),
            },
        ],
        content: serde_json::json!({ "headline": "Bienvenido" }),
        status,
        is_structure_locked: locked,
        published_at: None,
        updated_by: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
        deleted_at: None,
    }
}

#[test]
fn test_section_xss_sanitization_top_level_and_repeater() {
    use crate::domain::models::{SectionFieldDefinition, SectionFieldType};
    use crate::domain::section_services::validate_and_sanitize_content;

    let schema = vec![
        SectionFieldDefinition {
            key: "intro".to_string(),
            label: "Intro".to_string(),
            field_type: SectionFieldType::Richtext,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        },
        SectionFieldDefinition {
            key: "faqs".to_string(),
            label: "FAQs".to_string(),
            field_type: SectionFieldType::Repeater,
            required: false,
            placeholder: None,
            help_text: None,
            fields: Some(vec![SectionFieldDefinition {
                key: "answer".to_string(),
                label: "Respuesta".to_string(),
                field_type: SectionFieldType::Richtext,
                required: false,
                placeholder: None,
                help_text: None,
                fields: None,
            }]),
        },
    ];

    let dirty = serde_json::json!({
        "intro": {
            "json": { "type": "doc" },
            "html": "<p>Hola</p><script>alert(1)</script><img src=x onerror=alert(2)>"
        },
        "faqs": [
            {
                "answer": {
                    "json": { "type": "doc" },
                    "html": "<p>Respuesta</p><iframe src=\"https://evil.test\"></iframe><a href=\"javascript:alert(3)\">click</a>"
                }
            }
        ]
    });

    let clean = validate_and_sanitize_content(&schema, &dirty, false, false).unwrap();
    let intro_html = clean["intro"]["html"].as_str().unwrap();
    assert!(intro_html.contains("<p>Hola</p>"));
    assert!(!intro_html.contains("<script"));
    assert!(!intro_html.contains("onerror"));

    let faq_html = clean["faqs"][0]["answer"]["html"].as_str().unwrap();
    assert!(faq_html.contains("<p>Respuesta</p>"));
    assert!(!faq_html.contains("<iframe"));
    assert!(!faq_html.contains("javascript:"));
}

#[test]
fn test_section_rejects_javascript_urls_in_image_and_url_fields() {
    use crate::domain::models::{SectionFieldDefinition, SectionFieldType};
    use crate::domain::section_services::validate_and_sanitize_content;

    let schema = vec![
        SectionFieldDefinition {
            key: "cover".to_string(),
            label: "Portada".to_string(),
            field_type: SectionFieldType::Image,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        },
        SectionFieldDefinition {
            key: "cta".to_string(),
            label: "CTA".to_string(),
            field_type: SectionFieldType::Url,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        },
    ];

    let bad_img = serde_json::json!({ "cover": "javascript:alert(1)" });
    assert!(matches!(
        validate_and_sanitize_content(&schema, &bad_img, false, false),
        Err(AppError::BadRequest(_))
    ));

    let bad_url = serde_json::json!({ "cta": "javascript:void(0)" });
    assert!(matches!(
        validate_and_sanitize_content(&schema, &bad_url, false, false),
        Err(AppError::BadRequest(_))
    ));

    let good = serde_json::json!({
        "cover": "https://cdn.example.com/hero.webp",
        "cta": "https://example.com/contact"
    });
    assert!(validate_and_sanitize_content(&schema, &good, false, false).is_ok());
}

#[test]
fn test_section_schema_validation_duplicates_nested_repeater_and_limits() {
    use crate::domain::models::{SectionFieldDefinition, SectionFieldType};
    use crate::domain::section_services::{validate_fields_schema, MAX_SECTION_FIELDS};

    // Duplicate keys rejected
    let dup = vec![
        SectionFieldDefinition {
            key: "title".to_string(),
            label: "A".to_string(),
            field_type: SectionFieldType::Text,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        },
        SectionFieldDefinition {
            key: "title".to_string(),
            label: "B".to_string(),
            field_type: SectionFieldType::Text,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        },
    ];
    assert!(matches!(
        validate_fields_schema(&dup),
        Err(AppError::BadRequest(_))
    ));

    // Nested repeater rejected (max depth 1)
    let nested = vec![SectionFieldDefinition {
        key: "outer".to_string(),
        label: "Outer".to_string(),
        field_type: SectionFieldType::Repeater,
        required: false,
        placeholder: None,
        help_text: None,
        fields: Some(vec![SectionFieldDefinition {
            key: "inner".to_string(),
            label: "Inner".to_string(),
            field_type: SectionFieldType::Repeater,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        }]),
    }];
    assert!(matches!(
        validate_fields_schema(&nested),
        Err(AppError::BadRequest(_))
    ));

    // > MAX_SECTION_FIELDS rejected
    let too_many: Vec<SectionFieldDefinition> = (0..=MAX_SECTION_FIELDS)
        .map(|i| SectionFieldDefinition {
            key: format!("field_{i}"),
            label: format!("Field {i}"),
            field_type: SectionFieldType::Text,
            required: false,
            placeholder: None,
            help_text: None,
            fields: None,
        })
        .collect();
    assert!(matches!(
        validate_fields_schema(&too_many),
        Err(AppError::BadRequest(_))
    ));
}

#[tokio::test]
async fn test_section_rbac_and_structure_lock() {
    use crate::application::use_cases::section_use_cases::{
        create_section, delete_section, get_section_by_key, update_section, update_section_status,
        CreateSectionCommand, UpdateSectionCommand, UpdateSectionStatusCommand,
    };
    use crate::domain::models::{SectionFieldDefinition, SectionFieldType, SectionStatus};

    let tid = Uuid::new_v4();
    let staff_ctx = TenantContext::new(tid).with_scopes(vec![
        "staff".to_string(),
        "content:read".to_string(),
        "content:write".to_string(),
    ]);
    let tenant_admin_ctx = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);
    let platform_admin_ctx =
        TenantContext::new(tid).with_scopes(vec!["platform:admin".to_string()]);
    let webhook_repo: Arc<dyn WebhookRepository> = Arc::new(MockWebhookRepo);

    // 1. Staff cannot create section -> 403
    let draft_section = sample_section(tid, SectionStatus::Draft, false);
    let repo = MockSectionRepo {
        section: Mutex::new(draft_section.clone()),
    };
    let staff_create = create_section(
        &repo,
        &staff_ctx,
        CreateSectionCommand {
            section_key: "about".to_string(),
            title: "About".to_string(),
            description: None,
            display_order: Some(1),
            fields_schema: vec![],
            content: None,
            is_structure_locked: None,
        },
        false,
    )
    .await;
    assert!(matches!(staff_create, Err(AppError::Forbidden(_))));

    // 2. Staff CAN edit content of a DRAFT section
    let staff_edit_draft = update_section(
        &repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &staff_ctx,
        draft_section.id,
        UpdateSectionCommand {
            content: Some(serde_json::json!({ "headline": "Editado por staff" })),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(staff_edit_draft.is_ok());

    // 3. get_section_by_key returns 404 when section is DRAFT
    let draft_by_key = get_section_by_key(&repo, &staff_ctx, "hero").await;
    assert!(matches!(draft_by_key, Err(AppError::NotFound(_))));

    // 4. Staff CANNOT edit content of a PUBLISHED section -> 403
    let published_locked = sample_section(tid, SectionStatus::Published, true);
    let pub_repo = MockSectionRepo {
        section: Mutex::new(published_locked.clone()),
    };
    let staff_edit_pub = update_section(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &staff_ctx,
        published_locked.id,
        UpdateSectionCommand {
            content: Some(serde_json::json!({ "headline": "Intento" })),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(matches!(staff_edit_pub, Err(AppError::Forbidden(_))));

    // 5. tenant:admin CANNOT alter fields_schema or delete a structure-locked section -> 403
    let new_schema = vec![SectionFieldDefinition {
        key: "other".to_string(),
        label: "Other".to_string(),
        field_type: SectionFieldType::Text,
        required: false,
        placeholder: None,
        help_text: None,
        fields: None,
    }];
    let admin_alter_locked = update_section(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &tenant_admin_ctx,
        published_locked.id,
        UpdateSectionCommand {
            fields_schema: Some(new_schema.clone()),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(matches!(admin_alter_locked, Err(AppError::Forbidden(_))));

    let admin_del_locked = delete_section(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &tenant_admin_ctx,
        published_locked.id,
    )
    .await;
    assert!(matches!(admin_del_locked, Err(AppError::Forbidden(_))));

    // 5b. tenant:admin CANNOT unpublish a structure-locked PUBLISHED section
    let admin_unpub_locked = update_section_status(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &tenant_admin_ctx,
        published_locked.id,
        UpdateSectionStatusCommand {
            status: SectionStatus::Draft,
        },
        false,
    )
    .await;
    assert!(matches!(admin_unpub_locked, Err(AppError::Forbidden(_))));

    // 6. tenant:admin CAN edit content of a locked PUBLISHED section
    let admin_edit_content = update_section(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &tenant_admin_ctx,
        published_locked.id,
        UpdateSectionCommand {
            content: Some(serde_json::json!({ "headline": "Actualizado por tenant admin" })),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(admin_edit_content.is_ok());

    // 6b. platform:admin CAN unpublish a structure-locked PUBLISHED section (and tenant:admin can publish a locked DRAFT)
    let platform_unpub_locked = update_section_status(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &platform_admin_ctx,
        published_locked.id,
        UpdateSectionStatusCommand {
            status: SectionStatus::Draft,
        },
        false,
    )
    .await;
    assert!(platform_unpub_locked.is_ok());
    assert_eq!(platform_unpub_locked.unwrap().status, SectionStatus::Draft);

    let admin_repub_locked = update_section_status(
        &pub_repo,
        webhook_repo.clone(),
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &tenant_admin_ctx,
        published_locked.id,
        UpdateSectionStatusCommand {
            status: SectionStatus::Published,
        },
        false,
    )
    .await;
    assert!(admin_repub_locked.is_ok());
    assert_eq!(admin_repub_locked.unwrap().status, SectionStatus::Published);

    // 7. platform:admin CAN alter fields_schema and unlock a structure-locked section
    let platform_alter = update_section(
        &pub_repo,
        webhook_repo,
        Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::noop(None)),
        &platform_admin_ctx,
        published_locked.id,
        UpdateSectionCommand {
            fields_schema: Some(new_schema),
            is_structure_locked: Some(false),
            ..Default::default()
        },
        false,
    )
    .await;
    assert!(platform_alter.is_ok());
    assert!(!platform_alter.unwrap().is_structure_locked);
}

#[tokio::test]
async fn test_granular_content_scopes_isolation_and_backwards_compatibility() {
    use crate::application::use_cases::article_use_cases::get_article;
    use crate::application::use_cases::section_use_cases::{
        create_section, list_sections, CreateSectionCommand,
    };
    use crate::application::use_cases::taxonomy_use_cases::{list_categories, list_tags};
    use crate::application::use_cases::webhook_use_cases::list_webhooks;
    use crate::domain::models::{ContentCategory, ContentTag, SectionStatus};
    use crate::domain::ports::{
        CreateCategoryData, CreateTagData, TaxonomyRepository, UpdateCategoryData,
    };

    struct EmptyTaxonomyRepo;
    #[async_trait]
    impl TaxonomyRepository for EmptyTaxonomyRepo {
        async fn create_category(
            &self,
            _data: CreateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn list_categories(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<ContentCategory>, AppError> {
            Ok(vec![])
        }
        async fn update_category(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: UpdateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn soft_delete_category(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
        async fn create_tag(&self, _data: CreateTagData) -> Result<ContentTag, AppError> {
            unimplemented!()
        }
        async fn list_tags(&self, _tenant_id: Uuid) -> Result<Vec<ContentTag>, AppError> {
            Ok(vec![])
        }
        async fn soft_delete_tag(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
    }

    let tid = Uuid::new_v4();
    let sample_art = sample_article(tid, ArticleStatus::Published);
    let art_id = sample_art.id;
    let article_repo = MockArticleRepo {
        article: Mutex::new(sample_art),
    };
    let section_repo = MockSectionRepo {
        section: Mutex::new(sample_section(tid, SectionStatus::Published, false)),
    };
    let taxonomy_repo = EmptyTaxonomyRepo;
    let webhook_repo = MockWebhookRepo;

    let sections_only =
        TenantContext::new(tid).with_scopes(vec!["content:sections:read".to_string()]);
    let blog_only = TenantContext::new(tid).with_scopes(vec!["content:blog:read".to_string()]);
    let webhooks_only =
        TenantContext::new(tid).with_scopes(vec!["content:webhooks:read".to_string()]);
    let legacy_read = TenantContext::new(tid).with_scopes(vec!["content:read".to_string()]);

    // 1. content:sections:read -> allowed on sections, forbidden on blog/taxonomies/webhooks & section writes
    assert!(list_sections(&section_repo, &sections_only, None)
        .await
        .is_ok());
    assert!(matches!(
        get_article(&article_repo, &sections_only, art_id).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        list_categories(&taxonomy_repo, &sections_only).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        list_tags(&taxonomy_repo, &sections_only).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        list_webhooks(&webhook_repo, &sections_only).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create_section(
            &section_repo,
            &sections_only,
            CreateSectionCommand {
                section_key: "hero".to_string(),
                title: "Hero".to_string(),
                description: None,
                display_order: None,
                fields_schema: vec![],
                content: None,
                is_structure_locked: None,
            },
            false,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 2. content:blog:read -> allowed on articles & taxonomies, forbidden on sections & webhooks
    assert!(get_article(&article_repo, &blog_only, art_id).await.is_ok());
    assert!(list_categories(&taxonomy_repo, &blog_only).await.is_ok());
    assert!(list_tags(&taxonomy_repo, &blog_only).await.is_ok());
    assert!(matches!(
        list_sections(&section_repo, &blog_only, None).await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        list_webhooks(&webhook_repo, &blog_only).await,
        Err(AppError::Forbidden(_))
    ));

    // 3. content:webhooks:read -> allowed on list_webhooks, forbidden on create_webhook & blog/sections
    assert!(list_webhooks(&webhook_repo, &webhooks_only).await.is_ok());
    assert!(matches!(
        create_webhook(
            &webhook_repo,
            &webhooks_only,
            CreateWebhookCommand {
                name: "Test".to_string(),
                target_url: "https://api.vercel.com/v1/integrations/deploy/prj/tok".to_string(),
                events: None,
                is_active: None,
                trigger_mode: None,
                cooldown_seconds: None,
            },
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        list_sections(&section_repo, &webhooks_only, None).await,
        Err(AppError::Forbidden(_))
    ));

    // 4. Legacy content:read -> backwards-compatible access across blog, sections & webhooks read
    assert!(get_article(&article_repo, &legacy_read, art_id)
        .await
        .is_ok());
    assert!(list_sections(&section_repo, &legacy_read, None)
        .await
        .is_ok());
    assert!(list_categories(&taxonomy_repo, &legacy_read).await.is_ok());
    assert!(list_webhooks(&webhook_repo, &legacy_read).await.is_ok());
}

#[test]
fn test_double_option_deserialization_distinguishes_absent_null_and_value() {
    use crate::application::use_cases::article_use_cases::UpdateArticleCommand;
    use crate::application::use_cases::section_use_cases::UpdateSectionCommand;
    use crate::application::use_cases::taxonomy_use_cases::UpdateCategoryCommand;

    // Category: absent -> None, null -> Some(None), string -> Some(Some(s))
    let cat_absent: UpdateCategoryCommand = serde_json::from_str(r#"{"name":"Blog"}"#).unwrap();
    assert_eq!(cat_absent.description, None);

    let cat_null: UpdateCategoryCommand =
        serde_json::from_str(r#"{"name":"Blog","description":null}"#).unwrap();
    assert_eq!(cat_null.description, Some(None));

    let cat_val: UpdateCategoryCommand =
        serde_json::from_str(r#"{"description":"Notas"}"#).unwrap();
    assert_eq!(cat_val.description, Some(Some("Notas".to_string())));

    // Section: absent -> None, null -> Some(None)
    let sec_absent: UpdateSectionCommand = serde_json::from_str(r#"{"title":"Hero"}"#).unwrap();
    assert_eq!(sec_absent.description, None);

    let sec_null: UpdateSectionCommand = serde_json::from_str(r#"{"description":null}"#).unwrap();
    assert_eq!(sec_null.description, Some(None));

    // Article: absent -> None, null -> Some(None)
    let art_absent: UpdateArticleCommand = serde_json::from_str(r#"{"title":"Post"}"#).unwrap();
    assert_eq!(art_absent.category_id, None);
    assert_eq!(art_absent.excerpt, None);
    assert_eq!(art_absent.cover_image_url, None);

    let art_null: UpdateArticleCommand =
        serde_json::from_str(r#"{"category_id":null,"excerpt":null,"cover_image_url":null}"#)
            .unwrap();
    assert_eq!(art_null.category_id, Some(None));
    assert_eq!(art_null.excerpt, Some(None));
    assert_eq!(art_null.cover_image_url, Some(None));
}

#[tokio::test]
async fn test_update_category_clears_description_on_null_or_blank() {
    use crate::application::use_cases::taxonomy_use_cases::{
        update_category, UpdateCategoryCommand,
    };
    use crate::domain::models::{ContentCategory, ContentTag};
    use crate::domain::ports::{
        CreateCategoryData, CreateTagData, TaxonomyRepository, UpdateCategoryData,
    };

    struct StatefulTaxonomyRepo {
        category: Mutex<ContentCategory>,
    }

    #[async_trait]
    impl TaxonomyRepository for StatefulTaxonomyRepo {
        async fn create_category(
            &self,
            _data: CreateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn list_categories(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<ContentCategory>, AppError> {
            Ok(vec![self.category.lock().unwrap().clone()])
        }
        async fn update_category(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            data: UpdateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            let mut cat = self.category.lock().unwrap();
            if let Some(name) = data.name {
                cat.name = name;
            }
            if let Some(slug) = data.slug {
                cat.slug = slug;
            }
            if let Some(desc) = data.description {
                cat.description = desc;
            }
            if let Some(order) = data.display_order {
                cat.display_order = order;
            }
            Ok(cat.clone())
        }
        async fn soft_delete_category(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
        async fn create_tag(&self, _data: CreateTagData) -> Result<ContentTag, AppError> {
            unimplemented!()
        }
        async fn list_tags(&self, _tenant_id: Uuid) -> Result<Vec<ContentTag>, AppError> {
            Ok(vec![])
        }
        async fn soft_delete_tag(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
    }

    let tid = Uuid::new_v4();
    let cat_id = Uuid::new_v4();
    let now = Utc::now();
    let repo = StatefulTaxonomyRepo {
        category: Mutex::new(ContentCategory {
            id: cat_id,
            tenant_id: tid,
            name: "Terapias".to_string(),
            slug: "terapias".to_string(),
            description: Some("Descripción inicial".to_string()),
            display_order: 0,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }),
    };
    let ctx = TenantContext::new(tid).with_scopes(vec!["content:blog:write".to_string()]);

    // 1. Explicit null clears description
    let cmd_null: UpdateCategoryCommand =
        serde_json::from_str(r#"{"name":"Terapias","description":null}"#).unwrap();
    let updated = update_category(&repo, &ctx, cat_id, cmd_null)
        .await
        .unwrap();
    assert_eq!(updated.description, None);

    // 2. Set description again, then clear with whitespace-only string
    let cmd_set: UpdateCategoryCommand =
        serde_json::from_str(r#"{"description":"Temporal"}"#).unwrap();
    let updated = update_category(&repo, &ctx, cat_id, cmd_set).await.unwrap();
    assert_eq!(updated.description.as_deref(), Some("Temporal"));

    let cmd_blank: UpdateCategoryCommand =
        serde_json::from_str(r#"{"description":"   "}"#).unwrap();
    let updated = update_category(&repo, &ctx, cat_id, cmd_blank)
        .await
        .unwrap();
    assert_eq!(updated.description, None);
}

#[tokio::test]
async fn test_module_feature_enforcement_blog_vs_site_sections_and_webhooks() {
    use crate::application::use_cases::article_use_cases::{get_article, search_articles};
    use crate::application::use_cases::section_use_cases::list_sections;
    use crate::application::use_cases::taxonomy_use_cases::{list_categories, list_tags};
    use crate::application::use_cases::webhook_use_cases::{
        create_webhook, list_webhooks, update_webhook, CreateWebhookCommand, UpdateWebhookCommand,
    };
    use crate::domain::models::{ArticleStatus, ContentCategory, ContentTag, SectionStatus};
    use crate::domain::ports::{
        CreateCategoryData, CreateTagData, TaxonomyRepository, UpdateCategoryData,
    };
    use ikeda_core::criteria::Criteria;
    use ikeda_core::tenant::AuthSource;

    let tid = Uuid::new_v4();
    let article = sample_article(tid, ArticleStatus::Published);
    let article_id = article.id;
    let article_repo = MockArticleRepo {
        article: Mutex::new(article),
    };
    let section_repo = MockSectionRepo {
        section: Mutex::new(sample_section(tid, SectionStatus::Published, false)),
    };
    let webhook_repo = MockWebhookRepo;

    struct EmptyTaxonomyRepo;
    #[async_trait]
    impl TaxonomyRepository for EmptyTaxonomyRepo {
        async fn create_category(
            &self,
            _data: CreateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn list_categories(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<ContentCategory>, AppError> {
            Ok(vec![])
        }
        async fn update_category(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: UpdateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn soft_delete_category(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
        async fn create_tag(&self, _data: CreateTagData) -> Result<ContentTag, AppError> {
            unimplemented!()
        }
        async fn list_tags(&self, _tenant_id: Uuid) -> Result<Vec<ContentTag>, AppError> {
            Ok(vec![])
        }
        async fn soft_delete_tag(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
    }
    let taxonomy_repo = EmptyTaxonomyRepo;

    // 1. Tenant with blog=false, site_sections=true (JWT tenant:admin AND X-Api-Key with legacy content:read)
    let admin_sections_only_jwt = TenantContext::new(tid)
        .with_auth_source(AuthSource::Jwt)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["site_sections", "crm"]);

    let api_key_sections_only = TenantContext::new(tid)
        .with_auth_source(AuthSource::ApiKey)
        .with_scopes(vec![
            "content:read".to_string(),
            "content:blog:read".to_string(),
        ])
        .with_enabled_features(["site_sections"]);

    for ctx in [&admin_sections_only_jwt, &api_key_sections_only] {
        assert!(matches!(
            search_articles(&article_repo, ctx, &Criteria::default()).await,
            Err(AppError::ModuleDisabled(_))
        ));
        assert!(matches!(
            get_article(&article_repo, ctx, article_id).await,
            Err(AppError::ModuleDisabled(_))
        ));
        assert!(matches!(
            list_categories(&taxonomy_repo, ctx).await,
            Err(AppError::ModuleDisabled(_))
        ));
        assert!(matches!(
            list_tags(&taxonomy_repo, ctx).await,
            Err(AppError::ModuleDisabled(_))
        ));
        // Site sections remains accessible
        assert!(list_sections(&section_repo, ctx, None).await.is_ok());
    }

    // 2. Tenant with blog=true, site_sections=false
    let admin_blog_only = TenantContext::new(tid)
        .with_auth_source(AuthSource::Jwt)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["blog"]);

    assert!(get_article(&article_repo, &admin_blog_only, article_id)
        .await
        .is_ok());
    assert!(matches!(
        list_sections(&section_repo, &admin_blog_only, None).await,
        Err(AppError::ModuleDisabled(_))
    ));

    // 3. Webhooks event enforcement
    // 3a. blog=false, site_sections=true -> rejects article.*, allows section.* and defaults to section.*
    let hook_article_err = create_webhook(
        &webhook_repo,
        &admin_sections_only_jwt,
        CreateWebhookCommand {
            name: "Hook".to_string(),
            target_url: "https://api.cloudflare.com/deploy".to_string(),
            events: Some(vec!["article.published".to_string()]),
            is_active: Some(true),
            trigger_mode: None,
            cooldown_seconds: None,
        },
    )
    .await;
    assert!(matches!(hook_article_err, Err(AppError::ModuleDisabled(_))));

    let hook_default_sections = create_webhook(
        &webhook_repo,
        &admin_sections_only_jwt,
        CreateWebhookCommand {
            name: "Hook Sections".to_string(),
            target_url: "https://api.cloudflare.com/deploy".to_string(),
            events: None,
            is_active: Some(true),
            trigger_mode: None,
            cooldown_seconds: None,
        },
    )
    .await
    .expect("default events for site_sections-only tenant should succeed");
    assert!(hook_default_sections
        .events
        .iter()
        .all(|e| e.starts_with("section.")));

    // 3b. blog=true, site_sections=false -> rejects section.* on update
    let hook_section_err = update_webhook(
        &webhook_repo,
        &admin_blog_only,
        Uuid::new_v4(),
        UpdateWebhookCommand {
            events: Some(vec!["section.published".to_string()]),
            ..Default::default()
        },
    )
    .await;
    assert!(matches!(hook_section_err, Err(AppError::ModuleDisabled(_))));

    // 3c. Neither blog nor site_sections enabled -> webhooks blocked
    let no_content_modules = TenantContext::new(tid)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["crm"]);
    assert!(matches!(
        list_webhooks(&webhook_repo, &no_content_modules).await,
        Err(AppError::ModuleDisabled(_))
    ));

    // 4. Non-destructive reactivation: toggling blog back on restores access to the same article
    let reactivated_blog = TenantContext::new(tid)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["blog", "site_sections"]);
    let fetched = get_article(&article_repo, &reactivated_blog, article_id)
        .await
        .expect("article must remain intact after module reactivation");
    assert_eq!(fetched.id, article_id);
}

#[derive(Default)]
struct InMemoryGalleryRepo {
    galleries: Mutex<Vec<crate::domain::models::Gallery>>,
    items: Mutex<Vec<crate::domain::models::GalleryItem>>,
}

#[async_trait]
impl crate::domain::ports::GalleryRepository for InMemoryGalleryRepo {
    async fn create(
        &self,
        data: crate::domain::ports::CreateGalleryData,
    ) -> Result<crate::domain::models::Gallery, AppError> {
        let now = Utc::now();
        let gallery = crate::domain::models::Gallery {
            id: Uuid::new_v4(),
            tenant_id: data.tenant_id,
            slug: data.slug,
            title: data.title,
            description: data.description,
            cover_image_url: data.cover_image_url,
            status: crate::domain::models::GalleryStatus::Draft,
            display_order: data.display_order,
            event_date: data.event_date,
            category: data.category,
            tags: data.tags,
            location: data.location,
            credit: data.credit,
            is_featured: data.is_featured,
            seo: data.seo,
            metadata: data.metadata,
            published_at: None,
            updated_by: data.updated_by,
            created_at: now,
            updated_at: now,
            deleted_at: None,
            items_count: 0,
            items: Some(Vec::new()),
        };
        self.galleries.lock().unwrap().push(gallery.clone());
        Ok(gallery)
    }

    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &crate::domain::ports::GalleryListFilter,
    ) -> Result<Vec<crate::domain::models::Gallery>, AppError> {
        use chrono::Datelike;
        let gs = self.galleries.lock().unwrap();
        let all_items = self.items.lock().unwrap();
        let out = gs
            .iter()
            .filter(|g| {
                g.tenant_id == tenant_id
                    && g.deleted_at.is_none()
                    && filter.status.is_none_or(|st| g.status == st)
                    && filter.category.as_ref().is_none_or(|c| {
                        g.category
                            .as_ref()
                            .is_some_and(|gc| gc.eq_ignore_ascii_case(c))
                    })
                    && filter.tag.as_ref().is_none_or(|t| g.tags.contains(t))
                    && filter.featured.is_none_or(|f| g.is_featured == f)
                    && filter
                        .year
                        .is_none_or(|yr| g.event_date.is_some_and(|d| d.year() == yr))
            })
            .cloned()
            .map(|mut g| {
                let mut g_items: Vec<_> = all_items
                    .iter()
                    .filter(|it| {
                        it.tenant_id == tenant_id
                            && it.gallery_id == g.id
                            && it.deleted_at.is_none()
                    })
                    .cloned()
                    .collect();
                g_items.sort_by_key(|it| it.display_order);
                g.items_count = g_items.len() as i64;
                if filter.include_items {
                    g.items = Some(g_items);
                } else {
                    g.items = None;
                }
                g
            })
            .collect();
        Ok(out)
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        include_items: bool,
    ) -> Result<Option<crate::domain::models::Gallery>, AppError> {
        let gs = self.galleries.lock().unwrap();
        let all_items = self.items.lock().unwrap();
        Ok(gs
            .iter()
            .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
            .cloned()
            .map(|mut g| {
                let mut g_items: Vec<_> = all_items
                    .iter()
                    .filter(|it| {
                        it.tenant_id == tenant_id
                            && it.gallery_id == g.id
                            && it.deleted_at.is_none()
                    })
                    .cloned()
                    .collect();
                g_items.sort_by_key(|it| it.display_order);
                g.items_count = g_items.len() as i64;
                g.items = if include_items { Some(g_items) } else { None };
                g
            }))
    }

    async fn find_published_by_slug(
        &self,
        tenant_id: Uuid,
        slug: &str,
    ) -> Result<Option<crate::domain::models::Gallery>, AppError> {
        let gs = self.galleries.lock().unwrap();
        Ok(gs
            .iter()
            .find(|g| {
                g.tenant_id == tenant_id
                    && g.slug == slug
                    && g.status == crate::domain::models::GalleryStatus::Published
                    && g.deleted_at.is_none()
            })
            .cloned())
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: crate::domain::ports::UpdateGalleryData,
    ) -> Result<crate::domain::models::Gallery, AppError> {
        let mut gs = self.galleries.lock().unwrap();
        let g = gs
            .iter_mut()
            .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
            .ok_or_else(|| AppError::NotFound("not found".into()))?;
        if let Some(t) = data.title {
            g.title = t;
        }
        if let Some(s) = data.slug {
            g.slug = s;
        }
        if let Some(d) = data.description {
            g.description = d;
        }
        if let Some(c) = data.cover_image_url {
            g.cover_image_url = c;
        }
        g.updated_at = Utc::now();
        Ok(g.clone())
    }

    async fn update_status(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status: crate::domain::models::GalleryStatus,
        _updated_by: Option<Uuid>,
    ) -> Result<crate::domain::models::Gallery, AppError> {
        let mut gs = self.galleries.lock().unwrap();
        let g = gs
            .iter_mut()
            .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
            .ok_or_else(|| AppError::NotFound("not found".into()))?;
        g.status = status;
        if status == crate::domain::models::GalleryStatus::Published && g.published_at.is_none() {
            g.published_at = Some(Utc::now());
        }
        g.updated_at = Utc::now();
        Ok(g.clone())
    }

    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        _updated_by: Option<Uuid>,
    ) -> Result<(), AppError> {
        let mut gs = self.galleries.lock().unwrap();
        let g = gs
            .iter_mut()
            .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
            .ok_or_else(|| AppError::NotFound("not found".into()))?;
        g.deleted_at = Some(Utc::now());
        Ok(())
    }

    async fn create_item(
        &self,
        data: crate::domain::ports::CreateGalleryItemData,
    ) -> Result<crate::domain::models::GalleryItem, AppError> {
        let now = Utc::now();
        let mut items = self.items.lock().unwrap();
        let order = data.display_order.unwrap_or(items.len() as i32);
        let item = crate::domain::models::GalleryItem {
            id: Uuid::new_v4(),
            tenant_id: data.tenant_id,
            gallery_id: data.gallery_id,
            title: data.title,
            caption: data.caption,
            image_url: data.image_url,
            alt_text: data.alt_text,
            display_order: order,
            metadata: data.metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        items.push(item.clone());
        drop(items);
        let mut gs = self.galleries.lock().unwrap();
        if let Some(g) = gs.iter_mut().find(|g| {
            g.tenant_id == data.tenant_id && g.id == data.gallery_id && g.deleted_at.is_none()
        }) {
            if g.cover_image_url.is_none() {
                g.cover_image_url = Some(item.image_url.clone());
            }
            g.updated_at = Utc::now();
        }
        Ok(item)
    }

    async fn create_items_batch(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        batch: Vec<crate::domain::ports::CreateGalleryItemData>,
    ) -> Result<Vec<crate::domain::models::GalleryItem>, AppError> {
        let mut out = Vec::with_capacity(batch.len());
        let first_url = batch.first().map(|b| b.image_url.clone());
        let now = Utc::now();
        {
            let mut items = self.items.lock().unwrap();
            let mut next_order = items
                .iter()
                .filter(|i| {
                    i.tenant_id == tenant_id && i.gallery_id == gallery_id && i.deleted_at.is_none()
                })
                .map(|i| i.display_order + 1)
                .max()
                .unwrap_or(0);
            for data in batch {
                let order = data.display_order.unwrap_or_else(|| {
                    let cur = next_order;
                    next_order += 1;
                    cur
                });
                let item = crate::domain::models::GalleryItem {
                    id: Uuid::new_v4(),
                    tenant_id,
                    gallery_id,
                    title: data.title,
                    caption: data.caption,
                    image_url: data.image_url,
                    alt_text: data.alt_text,
                    display_order: order,
                    metadata: data.metadata,
                    created_at: now,
                    updated_at: now,
                    deleted_at: None,
                };
                items.push(item.clone());
                out.push(item);
            }
        }
        if let Some(url) = first_url {
            let mut gs = self.galleries.lock().unwrap();
            if let Some(g) = gs
                .iter_mut()
                .find(|g| g.tenant_id == tenant_id && g.id == gallery_id && g.deleted_at.is_none())
            {
                if g.cover_image_url.is_none() {
                    g.cover_image_url = Some(url);
                }
                g.updated_at = Utc::now();
            }
        }
        Ok(out)
    }

    async fn update_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
        data: crate::domain::ports::UpdateGalleryItemData,
    ) -> Result<crate::domain::models::GalleryItem, AppError> {
        let mut items = self.items.lock().unwrap();
        let it = items
            .iter_mut()
            .find(|i| {
                i.tenant_id == tenant_id
                    && i.gallery_id == gallery_id
                    && i.id == item_id
                    && i.deleted_at.is_none()
            })
            .ok_or_else(|| AppError::NotFound("item not found".into()))?;
        if let Some(t) = data.title {
            it.title = t;
        }
        if let Some(url) = data.image_url {
            it.image_url = url;
        }
        it.updated_at = Utc::now();
        Ok(it.clone())
    }

    async fn reorder_items(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_ids: &[Uuid],
    ) -> Result<Vec<crate::domain::models::GalleryItem>, AppError> {
        let mut items = self.items.lock().unwrap();
        for req_id in item_ids {
            if !items.iter().any(|i| {
                i.tenant_id == tenant_id
                    && i.gallery_id == gallery_id
                    && i.id == *req_id
                    && i.deleted_at.is_none()
            }) {
                return Err(AppError::validation(
                    "item does not belong to gallery",
                    Vec::new(),
                ));
            }
        }
        for (idx, req_id) in item_ids.iter().enumerate() {
            if let Some(it) = items.iter_mut().find(|i| i.id == *req_id) {
                it.display_order = idx as i32;
            }
        }
        let mut out: Vec<_> = items
            .iter()
            .filter(|i| {
                i.tenant_id == tenant_id && i.gallery_id == gallery_id && i.deleted_at.is_none()
            })
            .cloned()
            .collect();
        out.sort_by_key(|i| i.display_order);
        Ok(out)
    }

    async fn soft_delete_item(
        &self,
        tenant_id: Uuid,
        gallery_id: Uuid,
        item_id: Uuid,
    ) -> Result<(), AppError> {
        let mut items = self.items.lock().unwrap();
        let it = items
            .iter_mut()
            .find(|i| {
                i.tenant_id == tenant_id
                    && i.gallery_id == gallery_id
                    && i.id == item_id
                    && i.deleted_at.is_none()
            })
            .ok_or_else(|| AppError::NotFound("item not found".into()))?;
        it.deleted_at = Some(Utc::now());
        Ok(())
    }
}

#[tokio::test]
async fn test_gallery_feature_flag_rbac_appsec_and_reorder_hardening() {
    use crate::application::use_cases::gallery_use_cases::{
        add_gallery_item, create_gallery, delete_gallery, get_gallery, list_galleries,
        reorder_gallery_items, update_gallery, update_gallery_status, CreateGalleryCommand,
        CreateGalleryItemCommand, ReorderGalleryItemsCommand, UpdateGalleryCommand,
        UpdateGalleryStatusCommand,
    };
    use crate::domain::models::GalleryStatus;
    use ikeda_core::webhooks::InMemoryWebhookScheduler;

    let tid = Uuid::new_v4();
    let repo = InMemoryGalleryRepo::default();
    let webhook_repo = Arc::new(MockWebhookRepo);
    let webhook_scheduler = Arc::new(InMemoryWebhookScheduler::noop(None));

    let disabled_admin_jwt = TenantContext::new(tid)
        .with_auth_source(ikeda_core::tenant::AuthSource::Jwt)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["blog", "site_sections"]);
    let disabled_api_key = TenantContext::new(tid)
        .with_auth_source(ikeda_core::tenant::AuthSource::ApiKey)
        .with_scopes(vec!["content:gallery:read".to_string()])
        .with_enabled_features(["blog", "site_sections"]);
    let enabled_admin = TenantContext::new(tid)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["gallery"]);
    let staff_writer = TenantContext::new(tid)
        .with_scopes(vec!["content:gallery:write".to_string()])
        .with_enabled_features(["gallery"]);

    // 1. Feature disabled -> 403 MODULE_DISABLED for both JWT admin and API key
    let default_filter = crate::domain::ports::GalleryListFilter::default();
    assert!(matches!(
        list_galleries(&repo, &disabled_admin_jwt, &default_filter).await,
        Err(AppError::ModuleDisabled(_))
    ));
    assert!(matches!(
        list_galleries(&repo, &disabled_api_key, &default_filter).await,
        Err(AppError::ModuleDisabled(_))
    ));

    // 2. AppSec URL rejection (javascript:, data:, >2048 chars, http when allow_http=false)
    for bad_url in [
        "javascript:alert(1)",
        "data:image/svg+xml,<svg/>",
        "//evil.example.com/a.webp",
        "http://insecure.example.com/a.webp",
        &format!("https://cdn.example.com/{}", "a".repeat(2050)),
    ] {
        let err = create_gallery(
            &repo,
            &staff_writer,
            CreateGalleryCommand {
                title: "Bad URL".to_string(),
                slug: None,
                description: None,
                cover_image_url: Some(bad_url.to_string()),
                display_order: None,
                event_date: None,
                category: None,
                tags: None,
                location: None,
                credit: None,
                is_featured: None,
                seo: None,
                metadata: None,
            },
            false,
        )
        .await;
        assert!(
            matches!(err, Err(AppError::BadRequest(_))),
            "Expected BadRequest for {bad_url}"
        );
    }

    // 3. Staff writer can create DRAFT gallery and add/reorder items while DRAFT
    let created = create_gallery(
        &repo,
        &staff_writer,
        CreateGalleryCommand {
            title: "Verano 2026".to_string(),
            slug: None,
            description: None,
            cover_image_url: Some("https://cdn.example.com/cover.webp".to_string()),
            display_order: Some(0),
            event_date: None,
            category: None,
            tags: None,
            location: None,
            credit: None,
            is_featured: None,
            seo: None,
            metadata: None,
        },
        false,
    )
    .await
    .expect("staff writer should create DRAFT gallery");
    assert_eq!(created.slug, "verano-2026");

    let item1 = add_gallery_item(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        created.id,
        CreateGalleryItemCommand {
            image_url: "https://cdn.example.com/1.webp".to_string(),
            title: Some("Uno".to_string()),
            caption: None,
            alt_text: None,
            display_order: None,
            metadata: None,
        },
        false,
    )
    .await
    .expect("staff writer should add item to DRAFT gallery");
    let item2 = add_gallery_item(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        created.id,
        CreateGalleryItemCommand {
            image_url: "https://cdn.example.com/2.webp".to_string(),
            title: Some("Dos".to_string()),
            caption: None,
            alt_text: None,
            display_order: None,
            metadata: None,
        },
        false,
    )
    .await
    .expect("staff writer should add second item");

    // 4. Reorder hardening: duplicate IDs and foreign IDs rejected with 422
    let dup_err = reorder_gallery_items(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        created.id,
        ReorderGalleryItemsCommand {
            item_ids: vec![item1.id, item1.id],
        },
    )
    .await;
    assert!(matches!(dup_err, Err(AppError::UnprocessableEntity { .. })));

    let foreign_err = reorder_gallery_items(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        created.id,
        ReorderGalleryItemsCommand {
            item_ids: vec![item1.id, Uuid::new_v4()],
        },
    )
    .await;
    assert!(matches!(
        foreign_err,
        Err(AppError::UnprocessableEntity { .. })
    ));

    let reordered = reorder_gallery_items(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        created.id,
        ReorderGalleryItemsCommand {
            item_ids: vec![item2.id, item1.id],
        },
    )
    .await
    .expect("valid reorder should succeed");
    assert_eq!(reordered[0].id, item2.id);
    assert_eq!(reordered[1].id, item1.id);

    // 5. Staff writer CANNOT publish or delete
    assert!(matches!(
        update_gallery_status(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &staff_writer,
            created.id,
            UpdateGalleryStatusCommand {
                status: GalleryStatus::Published,
            },
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        delete_gallery(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &staff_writer,
            created.id,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 6. Admin publishes -> staff writer now gets 403 on edit & add item
    let published = update_gallery_status(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &enabled_admin,
        created.id,
        UpdateGalleryStatusCommand {
            status: GalleryStatus::Published,
        },
    )
    .await
    .expect("admin should publish gallery");
    assert_eq!(published.status, GalleryStatus::Published);

    assert!(matches!(
        update_gallery(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &staff_writer,
            created.id,
            UpdateGalleryCommand {
                title: Some("Hacked".to_string()),
                ..Default::default()
            },
            false,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        add_gallery_item(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &staff_writer,
            created.id,
            CreateGalleryItemCommand {
                image_url: "https://cdn.example.com/3.webp".to_string(),
                title: None,
                caption: None,
                alt_text: None,
                display_order: None,
                metadata: None,
            },
            false,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 7. Non-destructive deactivation & reactivation preserves gallery intact
    assert!(matches!(
        get_gallery(&repo, &disabled_admin_jwt, created.id).await,
        Err(AppError::ModuleDisabled(_))
    ));
    let restored = get_gallery(&repo, &enabled_admin, created.id)
        .await
        .expect("gallery must remain intact after reactivation");
    assert_eq!(restored.id, created.id);
    assert_eq!(restored.items_count, 2);

    // 8. Webhooks reject gallery.* when gallery is disabled, and allow/default when gallery is active
    let hook_err = create_webhook(
        webhook_repo.as_ref(),
        &disabled_admin_jwt,
        CreateWebhookCommand {
            name: "Gallery Hook".to_string(),
            target_url: "https://api.cloudflare.com/deploy".to_string(),
            events: Some(vec!["gallery.published".to_string()]),
            is_active: Some(true),
            trigger_mode: None,
            cooldown_seconds: None,
        },
    )
    .await;
    assert!(matches!(hook_err, Err(AppError::ModuleDisabled(_))));

    let hook_ok = create_webhook(
        webhook_repo.as_ref(),
        &enabled_admin,
        CreateWebhookCommand {
            name: "Gallery Hook".to_string(),
            target_url: "https://api.cloudflare.com/deploy".to_string(),
            events: None,
            is_active: Some(true),
            trigger_mode: None,
            cooldown_seconds: None,
        },
    )
    .await
    .expect("gallery-only tenant should get gallery.* default events");
    assert!(hook_ok.events.iter().all(|e| e.starts_with("gallery.")));
    assert_eq!(hook_ok.events.len(), 3);
}

#[tokio::test]
async fn test_gallery_batch_auto_cover_filters_and_seo_validation() {
    use crate::application::use_cases::gallery_use_cases::{
        add_gallery_items_batch, create_gallery, get_gallery, list_galleries,
        update_gallery_status, BatchCreateGalleryItemsCommand, CreateGalleryCommand,
        CreateGalleryItemCommand, UpdateGalleryStatusCommand,
    };
    use crate::domain::models::{GallerySeo, GalleryStatus};
    use crate::domain::ports::GalleryListFilter;
    use chrono::NaiveDate;
    use ikeda_core::webhooks::InMemoryWebhookScheduler;

    let tid = Uuid::new_v4();
    let repo = InMemoryGalleryRepo::default();
    let webhook_repo = Arc::new(MockWebhookRepo);
    let webhook_scheduler = Arc::new(InMemoryWebhookScheduler::noop(None));

    let admin = TenantContext::new(tid)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["gallery"]);
    let staff_writer = TenantContext::new(tid)
        .with_scopes(vec!["content:gallery:write".to_string()])
        .with_enabled_features(["gallery"]);

    // 1. Reject unsafe URLs in seo.og_image_url and seo.canonical_url
    for bad_seo in [
        GallerySeo {
            og_image_url: Some("javascript:alert(1)".to_string()),
            ..Default::default()
        },
        GallerySeo {
            canonical_url: Some("data:text/html,<script/>".to_string()),
            ..Default::default()
        },
    ] {
        let err = create_gallery(
            &repo,
            &admin,
            CreateGalleryCommand {
                title: "Bad SEO".to_string(),
                slug: None,
                description: None,
                cover_image_url: None,
                display_order: None,
                event_date: None,
                category: None,
                tags: None,
                location: None,
                credit: None,
                is_featured: None,
                seo: Some(bad_seo),
                metadata: None,
            },
            false,
        )
        .await;
        assert!(matches!(err, Err(AppError::BadRequest(_))));
    }

    // 2. Create gallery WITHOUT cover_image_url -> batch upload auto-sets cover without overwriting later
    let g_no_cover = create_gallery(
        &repo,
        &admin,
        CreateGalleryCommand {
            title: "Acto Fiestas Patrias".to_string(),
            slug: Some("acto-fiestas-patrias".to_string()),
            description: None,
            cover_image_url: None,
            display_order: Some(0),
            event_date: NaiveDate::from_ymd_opt(2026, 9, 18),
            category: Some("Actos Escolares".to_string()),
            tags: Some(vec!["2026".to_string(), "fiestas-patrias".to_string()]),
            location: Some("Gimnasio Central".to_string()),
            credit: Some("Departamento de Comunicaciones".to_string()),
            is_featured: Some(true),
            seo: Some(GallerySeo {
                meta_title: Some("Fiestas Patrias 2026".to_string()),
                og_image_url: Some("https://cdn.example.com/og.webp".to_string()),
                ..Default::default()
            }),
            metadata: None,
        },
        false,
    )
    .await
    .expect("gallery creation should succeed");
    assert!(g_no_cover.cover_image_url.is_none());

    // 3. Batch limits: empty -> 422, 51 items -> 422, unsafe URL -> 400
    assert!(matches!(
        add_gallery_items_batch(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &admin,
            g_no_cover.id,
            BatchCreateGalleryItemsCommand { items: vec![] },
            false,
        )
        .await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    let too_many: Vec<_> = (0..51)
        .map(|i| CreateGalleryItemCommand {
            image_url: format!("https://cdn.example.com/p{i}.webp"),
            title: None,
            caption: None,
            alt_text: None,
            display_order: None,
            metadata: None,
        })
        .collect();
    assert!(matches!(
        add_gallery_items_batch(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &admin,
            g_no_cover.id,
            BatchCreateGalleryItemsCommand { items: too_many },
            false,
        )
        .await,
        Err(AppError::UnprocessableEntity { .. })
    ));

    assert!(matches!(
        add_gallery_items_batch(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &admin,
            g_no_cover.id,
            BatchCreateGalleryItemsCommand {
                items: vec![CreateGalleryItemCommand {
                    image_url: "javascript:alert(1)".to_string(),
                    title: None,
                    caption: None,
                    alt_text: None,
                    display_order: None,
                    metadata: None,
                }],
            },
            false,
        )
        .await,
        Err(AppError::BadRequest(_))
    ));

    // 4. Valid batch sets auto-cover from first item, and second batch does NOT overwrite it
    let batch1 = add_gallery_items_batch(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &staff_writer,
        g_no_cover.id,
        BatchCreateGalleryItemsCommand {
            items: vec![
                CreateGalleryItemCommand {
                    image_url: "https://cdn.example.com/first.webp".to_string(),
                    title: Some("Primera".to_string()),
                    caption: None,
                    alt_text: None,
                    display_order: None,
                    metadata: Some(serde_json::json!({ "credit": "Foto Escolar" })),
                },
                CreateGalleryItemCommand {
                    image_url: "https://cdn.example.com/second.webp".to_string(),
                    title: Some("Segunda".to_string()),
                    caption: None,
                    alt_text: None,
                    display_order: None,
                    metadata: None,
                },
            ],
        },
        false,
    )
    .await
    .expect("batch 1 should succeed in DRAFT");
    assert_eq!(batch1.len(), 2);

    let after_b1 = get_gallery(&repo, &admin, g_no_cover.id).await.unwrap();
    assert_eq!(
        after_b1.cover_image_url.as_deref(),
        Some("https://cdn.example.com/first.webp")
    );

    let _batch2 = add_gallery_items_batch(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &admin,
        g_no_cover.id,
        BatchCreateGalleryItemsCommand {
            items: vec![CreateGalleryItemCommand {
                image_url: "https://cdn.example.com/third.webp".to_string(),
                title: None,
                caption: None,
                alt_text: None,
                display_order: None,
                metadata: None,
            }],
        },
        false,
    )
    .await
    .expect("batch 2 should succeed");
    let after_b2 = get_gallery(&repo, &admin, g_no_cover.id).await.unwrap();
    assert_eq!(
        after_b2.cover_image_url.as_deref(),
        Some("https://cdn.example.com/first.webp")
    );
    assert_eq!(after_b2.items_count, 3);

    // 5. Publish -> staff_writer gets 403 on items/batch
    update_gallery_status(
        &repo,
        webhook_repo.clone(),
        webhook_scheduler.clone(),
        &admin,
        g_no_cover.id,
        UpdateGalleryStatusCommand {
            status: GalleryStatus::Published,
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        add_gallery_items_batch(
            &repo,
            webhook_repo.clone(),
            webhook_scheduler.clone(),
            &staff_writer,
            g_no_cover.id,
            BatchCreateGalleryItemsCommand {
                items: vec![CreateGalleryItemCommand {
                    image_url: "https://cdn.example.com/fourth.webp".to_string(),
                    title: None,
                    caption: None,
                    alt_text: None,
                    display_order: None,
                    metadata: None,
                }],
            },
            false,
        )
        .await,
        Err(AppError::Forbidden(_))
    ));

    // 6. Filters: category, tag, featured, year
    let matched = list_galleries(
        &repo,
        &admin,
        &GalleryListFilter {
            status: Some(GalleryStatus::Published),
            category: Some("actos escolares".to_string()),
            tag: Some("fiestas-patrias".to_string()),
            featured: Some(true),
            year: Some(2026),
            include_items: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(matched.len(), 1);
    assert_eq!(matched[0].id, g_no_cover.id);

    let wrong_year = list_galleries(
        &repo,
        &admin,
        &GalleryListFilter {
            year: Some(2025),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(wrong_year.is_empty());
}

#[tokio::test]
async fn test_blog_tags_rbac_enforces_publish_scope_and_duplicate_conflict() {
    use crate::application::use_cases::taxonomy_use_cases::{create_tag, delete_tag, list_tags};
    use crate::application::use_cases::CreateTagCommand;
    use crate::domain::models::{ContentCategory, ContentTag};
    use crate::domain::ports::{
        CreateCategoryData, CreateTagData, TaxonomyRepository, UpdateCategoryData,
    };

    struct InMemoryTagTaxonomyRepo {
        tags: Mutex<Vec<ContentTag>>,
    }

    #[async_trait]
    impl TaxonomyRepository for InMemoryTagTaxonomyRepo {
        async fn create_category(
            &self,
            _data: CreateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn list_categories(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<ContentCategory>, AppError> {
            Ok(vec![])
        }
        async fn update_category(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: UpdateCategoryData,
        ) -> Result<ContentCategory, AppError> {
            unimplemented!()
        }
        async fn soft_delete_category(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            unimplemented!()
        }
        async fn create_tag(&self, data: CreateTagData) -> Result<ContentTag, AppError> {
            let mut guard = self.tags.lock().unwrap();
            if guard
                .iter()
                .any(|t| t.tenant_id == data.tenant_id && t.slug == data.slug)
            {
                return Err(AppError::Conflict(format!(
                    "Tag with slug '{}' already exists",
                    data.slug
                )));
            }
            let tag = ContentTag {
                id: Uuid::new_v4(),
                tenant_id: data.tenant_id,
                name: data.name,
                slug: data.slug,
                created_at: Utc::now(),
                deleted_at: None,
            };
            guard.push(tag.clone());
            Ok(tag)
        }
        async fn list_tags(&self, tenant_id: Uuid) -> Result<Vec<ContentTag>, AppError> {
            let guard = self.tags.lock().unwrap();
            Ok(guard
                .iter()
                .filter(|t| t.tenant_id == tenant_id)
                .cloned()
                .collect())
        }
        async fn soft_delete_tag(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
            let mut guard = self.tags.lock().unwrap();
            let before = guard.len();
            guard.retain(|t| !(t.tenant_id == tenant_id && t.id == id));
            if guard.len() == before {
                return Err(AppError::NotFound("Tag not found".to_string()));
            }
            Ok(())
        }
    }

    let tid = Uuid::new_v4();
    let repo = InMemoryTagTaxonomyRepo {
        tags: Mutex::new(Vec::new()),
    };

    let staff_write = TenantContext::new(tid)
        .with_scopes(vec![
            "tenant:member".to_string(),
            "content:blog:read".to_string(),
            "content:blog:write".to_string(),
        ])
        .with_enabled_features(["blog"]);

    let blog_publisher = TenantContext::new(tid)
        .with_scopes(vec!["content:blog:publish".to_string()])
        .with_enabled_features(["blog"]);

    let legacy_publisher = TenantContext::new(tid)
        .with_scopes(vec!["content:publish".to_string()])
        .with_enabled_features(["blog"]);

    let tenant_admin = TenantContext::new(tid)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["blog"]);

    // 1. Staff with content:blog:write CANNOT create tags -> 403
    let err_staff_create = create_tag(
        &repo,
        &staff_write,
        CreateTagCommand {
            name: "Guías".to_string(),
            slug: None,
        },
    )
    .await;
    assert!(matches!(err_staff_create, Err(AppError::Forbidden(_))));

    // 2. content:blog:publish, legacy content:publish, and tenant:admin CAN create tags
    let t1 = create_tag(
        &repo,
        &blog_publisher,
        CreateTagCommand {
            name: "Guías".to_string(),
            slug: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(t1.slug, "guias");

    let t2 = create_tag(
        &repo,
        &legacy_publisher,
        CreateTagCommand {
            name: "Novedades".to_string(),
            slug: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(t2.slug, "novedades");

    // 3. Duplicate slug returns 409 Conflict
    let dup = create_tag(
        &repo,
        &tenant_admin,
        CreateTagCommand {
            name: "Guias".to_string(),
            slug: None,
        },
    )
    .await;
    assert!(matches!(dup, Err(AppError::Conflict(_))));

    // 4. Staff CAN list tags (GET /v1/tags), CANNOT delete tags -> 403
    let visible = list_tags(&repo, &staff_write).await.unwrap();
    assert_eq!(visible.len(), 2);

    let err_staff_del = delete_tag(&repo, &staff_write, t1.id).await;
    assert!(matches!(err_staff_del, Err(AppError::Forbidden(_))));

    // 5. tenant:admin CAN delete tag
    delete_tag(&repo, &tenant_admin, t2.id).await.unwrap();
    assert_eq!(list_tags(&repo, &staff_write).await.unwrap().len(), 1);
}

#[tokio::test]
async fn test_content_sliding_debounce_defer_compensation_on_scheduler_failure() {
    use crate::application::use_cases::webhook_use_cases::execute_scheduled_flush;
    use crate::domain::ports::{
        CreateWebhookData, ScheduledFlushDecision, UpdateWebhookData, WebhookRepository,
    };
    use ikeda_core::webhooks::{WebhookDelayScheduler, WebhookFlushPayload};

    struct DeferringRepo {
        target_ts: DateTime<Utc>,
        cleared_expected: Mutex<Vec<Option<DateTime<Utc>>>>,
    }

    #[async_trait]
    impl WebhookRepository for DeferringRepo {
        async fn create(&self, _data: CreateWebhookData) -> Result<PublishWebhook, AppError> {
            unimplemented!()
        }
        async fn list(&self, _tenant_id: Uuid) -> Result<Vec<PublishWebhook>, AppError> {
            Ok(vec![])
        }
        async fn find_by_id(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
        ) -> Result<Option<PublishWebhook>, AppError> {
            Ok(None)
        }
        async fn find_active_for_event(
            &self,
            _tenant_id: Uuid,
            _event_name: &str,
        ) -> Result<Vec<PublishWebhook>, AppError> {
            Ok(vec![])
        }
        async fn update(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            _data: UpdateWebhookData,
        ) -> Result<PublishWebhook, AppError> {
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
        ) -> Result<ScheduledFlushDecision, AppError> {
            Ok(ScheduledFlushDecision::Defer {
                delay_seconds: 42,
                scheduled_for: self.target_ts,
            })
        }
        async fn clear_scheduled_for(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
            expected_scheduled_for: Option<DateTime<Utc>>,
        ) -> Result<(), AppError> {
            self.cleared_expected
                .lock()
                .unwrap()
                .push(expected_scheduled_for);
            Ok(())
        }
        async fn claim_pending_by_id(
            &self,
            _tenant_id: Uuid,
            _id: Uuid,
        ) -> Result<Option<(PublishWebhook, i32)>, AppError> {
            Ok(None)
        }
        async fn claim_all_pending(
            &self,
            _tenant_id: Uuid,
        ) -> Result<Vec<(PublishWebhook, i32)>, AppError> {
            Ok(vec![])
        }
        async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<(), AppError> {
            Ok(())
        }
    }

    struct FailingScheduler;

    #[async_trait]
    impl WebhookDelayScheduler for FailingScheduler {
        async fn schedule_flush(
            &self,
            _payload: WebhookFlushPayload,
            _delay_seconds: u64,
        ) -> Result<(), AppError> {
            Err(AppError::InternalServerError(
                "QStash transient failure".to_string(),
            ))
        }
        fn verify_callback_signature(
            &self,
            _signature_header: &str,
            _raw_body: &[u8],
        ) -> Result<(), AppError> {
            Ok(())
        }
    }

    let expected_ts = Utc::now() + chrono::Duration::seconds(42);
    let repo = DeferringRepo {
        target_ts: expected_ts,
        cleared_expected: Mutex::new(Vec::new()),
    };
    let scheduler = FailingScheduler;

    let res = execute_scheduled_flush(
        &repo,
        &scheduler,
        WebhookFlushPayload {
            tenant_id: Uuid::new_v4(),
            webhook_id: Uuid::new_v4(),
        },
    )
    .await;

    assert!(matches!(res, Err(AppError::InternalServerError(_))));
    let cleared = repo.cleared_expected.lock().unwrap();
    assert_eq!(cleared.as_slice(), &[Some(expected_ts)]);
}

#[tokio::test]
async fn site_sections_blueprint_export_import_enforces_platform_admin_merge_and_appsec() {
    use crate::application::use_cases::{section_use_cases, ImportSectionsCommand};
    use crate::domain::models::{
        SectionFieldDefinition, SectionFieldType, SectionImportMode, SectionStatus,
        SiteSectionBlueprintItem, SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
    };

    let tenant_id = Uuid::new_v4();
    let existing = sample_section(tenant_id, SectionStatus::Published, true);
    let original_content = existing.content.clone();
    let repo = MockSectionRepo {
        section: Mutex::new(existing),
    };
    let settings_repo = MockSiteSettingsRepo::default();
    let webhook_repo = Arc::new(MockWebhookRepo);
    let scheduler = Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::new(
        Arc::new(|_| Box::pin(async {})),
        None,
    ));

    // 1. tenant:admin and staff receive 403 Forbidden on export and import
    for scopes in [
        vec!["tenant:admin".to_string()],
        vec![
            "tenant:member".to_string(),
            "content:sections:publish".to_string(),
        ],
    ] {
        let non_platform_ctx = TenantContext::new(tenant_id)
            .with_scopes(scopes)
            .with_enabled_features(["site_sections"]);
        assert!(matches!(
            section_use_cases::export_sections(&repo, &settings_repo, &non_platform_ctx, true)
                .await,
            Err(AppError::Forbidden(_))
        ));
        let cmd = ImportSectionsCommand {
            schema_version: SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
            template: Some("barbershop-v1".to_string()),
            mode: SectionImportMode::CreateOnly,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "about".to_string(),
                title: "Nosotros".to_string(),
                description: None,
                display_order: 1,
                fields_schema: vec![],
                content: None,
                status: SectionStatus::Draft,
                is_structure_locked: true,
            }],
            settings: None,
        };
        assert!(matches!(
            section_use_cases::import_sections(
                &repo,
                &settings_repo,
                webhook_repo.clone(),
                scheduler.clone(),
                &non_platform_ctx,
                cmd,
                false,
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
    }

    let platform_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(["site_sections"]);

    // 2. Export works with and without content
    let exported_with =
        section_use_cases::export_sections(&repo, &settings_repo, &platform_ctx, true)
            .await
            .unwrap();
    assert_eq!(exported_with.schema_version, 1);
    assert_eq!(exported_with.sections.len(), 1);
    assert!(exported_with.sections[0].content.is_some());

    let exported_without =
        section_use_cases::export_sections(&repo, &settings_repo, &platform_ctx, false)
            .await
            .unwrap();
    assert!(exported_without.sections[0].content.is_none());

    // 3. Invalid schema_version -> 422
    let bad_version = section_use_cases::import_sections(
        &repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 99,
            template: None,
            mode: SectionImportMode::CreateOnly,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![],
            settings: None,
        },
        false,
    )
    .await;
    assert!(matches!(
        bad_version,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 4. Duplicate section_key in same blueprint -> 422
    let dup_key = section_use_cases::import_sections(
        &repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 1,
            template: None,
            mode: SectionImportMode::CreateOnly,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![
                SiteSectionBlueprintItem {
                    section_key: "About Us".to_string(),
                    title: "A".to_string(),
                    description: None,
                    display_order: 1,
                    fields_schema: vec![],
                    content: None,
                    status: SectionStatus::Draft,
                    is_structure_locked: true,
                },
                SiteSectionBlueprintItem {
                    section_key: "about-us".to_string(),
                    title: "B".to_string(),
                    description: None,
                    display_order: 2,
                    fields_schema: vec![],
                    content: None,
                    status: SectionStatus::Draft,
                    is_structure_locked: true,
                },
            ],
            settings: None,
        },
        false,
    )
    .await;
    assert!(matches!(dup_key, Err(AppError::UnprocessableEntity { .. })));

    // 5. Unsafe javascript: URL -> 422
    let bad_url = section_use_cases::import_sections(
        &repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 1,
            template: None,
            mode: SectionImportMode::CreateOnly,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "cta".to_string(),
                title: "CTA".to_string(),
                description: None,
                display_order: 1,
                fields_schema: vec![SectionFieldDefinition {
                    key: "link".to_string(),
                    label: "Link".to_string(),
                    field_type: SectionFieldType::Url,
                    required: false,
                    placeholder: None,
                    help_text: None,
                    fields: None,
                }],
                content: Some(serde_json::json!({ "link": "javascript:alert(1)" })),
                status: SectionStatus::Draft,
                is_structure_locked: true,
            }],
            settings: None,
        },
        false,
    )
    .await;
    assert!(matches!(bad_url, Err(AppError::UnprocessableEntity { .. })));

    // 6. CREATE_ONLY skips existing 'hero' and creates 'faq' (sanitizing richtext XSS)
    let create_only = section_use_cases::import_sections(
        &repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 1,
            template: Some("clinic-v1".to_string()),
            mode: SectionImportMode::CreateOnly,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![
                SiteSectionBlueprintItem {
                    section_key: "hero".to_string(),
                    title: "New Hero Title".to_string(),
                    description: None,
                    display_order: 0,
                    fields_schema: vec![],
                    content: Some(serde_json::json!({ "headline": "SHOULD NOT OVERWRITE" })),
                    status: SectionStatus::Published,
                    is_structure_locked: true,
                },
                SiteSectionBlueprintItem {
                    section_key: "faq".to_string(),
                    title: "FAQ".to_string(),
                    description: None,
                    display_order: 2,
                    fields_schema: vec![SectionFieldDefinition {
                        key: "body".to_string(),
                        label: "Contenido".to_string(),
                        field_type: SectionFieldType::Richtext,
                        required: false,
                        placeholder: None,
                        help_text: None,
                        fields: None,
                    }],
                    content: Some(serde_json::json!({
                        "body": { "json": {}, "html": "<p>Hola</p><script>alert(1)</script>" }
                    })),
                    status: SectionStatus::Draft,
                    is_structure_locked: true,
                },
            ],
            settings: None,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(create_only.created, 1);
    assert_eq!(create_only.updated, 0);
    assert_eq!(create_only.skipped, 1);
    assert_eq!(repo.section.lock().unwrap().content, original_content);

    // 7. SYNC_SCHEMA updates fields_schema & title of 'hero' while preserving live client content
    let sync_res = section_use_cases::import_sections(
        &repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 1,
            template: Some("clinic-v1".to_string()),
            mode: SectionImportMode::SyncSchema,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "hero".to_string(),
                title: "Hero Sincronizado".to_string(),
                description: Some("Estructura actualizada".to_string()),
                display_order: 5,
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
                        key: "subtitle".to_string(),
                        label: "Subtítulo".to_string(),
                        field_type: SectionFieldType::Text,
                        required: false,
                        placeholder: None,
                        help_text: None,
                        fields: None,
                    },
                ],
                content: Some(serde_json::json!({ "headline": "MUST NOT OVERWRITE CLIENT" })),
                status: SectionStatus::Draft,
                is_structure_locked: true,
            }],
            settings: None,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(sync_res.created, 0);
    assert_eq!(sync_res.updated, 1);
    assert_eq!(sync_res.skipped, 0);
    let synced = repo.section.lock().unwrap().clone();
    assert_eq!(synced.title, "Hero Sincronizado");
    assert_eq!(synced.fields_schema.len(), 2);
    assert_eq!(synced.content, original_content);
    assert_eq!(synced.status, SectionStatus::Published);
}

#[derive(Default)]
struct MockSiteSettingsRepo {
    inner: Mutex<Option<crate::domain::models::SiteSettings>>,
}

#[async_trait]
impl crate::domain::ports::SiteSettingsRepository for MockSiteSettingsRepo {
    async fn find_by_tenant(
        &self,
        tenant_id: Uuid,
    ) -> Result<Option<crate::domain::models::SiteSettings>, AppError> {
        let guard = self.inner.lock().unwrap();
        Ok(guard.as_ref().filter(|s| s.tenant_id == tenant_id).cloned())
    }

    async fn upsert(
        &self,
        data: crate::domain::ports::UpsertSiteSettingsData,
    ) -> Result<crate::domain::models::SiteSettings, AppError> {
        let now = chrono::Utc::now();
        let settings = crate::domain::models::SiteSettings {
            tenant_id: data.tenant_id,
            template_id: Some(data.template_id),
            schema_version: data.schema_version,
            settings_schema: data.settings_schema,
            values: data.values,
            updated_by: data.updated_by,
            created_at: Some(now),
            updated_at: Some(now),
        };
        *self.inner.lock().unwrap() = Some(settings.clone());
        Ok(settings)
    }

    async fn update_values(
        &self,
        tenant_id: Uuid,
        values: serde_json::Value,
        updated_by: Option<Uuid>,
    ) -> Result<crate::domain::models::SiteSettings, AppError> {
        let mut guard = self.inner.lock().unwrap();
        let Some(ref mut current) = *guard else {
            return Err(AppError::UnprocessableEntity {
                message: "No site_settings schema is configured".to_string(),
                errors: Vec::new(),
            });
        };
        if current.tenant_id != tenant_id {
            return Err(AppError::NotFound("Not found".to_string()));
        }
        current.values = values;
        current.updated_by = updated_by;
        current.updated_at = Some(chrono::Utc::now());
        Ok(current.clone())
    }
}

#[tokio::test]
async fn site_settings_partial_merge_clearing_and_validation() {
    use crate::application::use_cases::{
        site_settings_use_cases, PatchSiteSettingsCommand, PutSiteSettingsSchemaCommand,
    };
    use crate::domain::models::{
        SiteSettingFieldDefinition, SiteSettingFieldType, SiteSettingOption,
    };

    let tenant_id = Uuid::new_v4();
    let repo = MockSiteSettingsRepo::default();
    let webhook_repo = Arc::new(MockWebhookRepo);
    let scheduler = Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::new(
        Arc::new(|_| Box::pin(async {})),
        None,
    ));

    let platform_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(["site_sections"]);
    let admin_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["site_sections"]);

    let schema = vec![
        SiteSettingFieldDefinition {
            key: "primary_color".to_string(),
            label: "Color primario".to_string(),
            field_type: SiteSettingFieldType::Color,
            group: Some("Colores".to_string()),
            default: Some(serde_json::json!("#1a73e8")),
            placeholder: None,
            help_text: None,
            options: None,
            min: None,
            max: None,
            max_length: None,
            media_context: None,
        },
        SiteSettingFieldDefinition {
            key: "theme_mode".to_string(),
            label: "Tema".to_string(),
            field_type: SiteSettingFieldType::Select,
            group: Some("Apariencia".to_string()),
            default: Some(serde_json::json!("light")),
            placeholder: None,
            help_text: None,
            options: Some(vec![
                SiteSettingOption {
                    value: "light".to_string(),
                    label: "Claro".to_string(),
                },
                SiteSettingOption {
                    value: "dark".to_string(),
                    label: "Oscuro".to_string(),
                },
            ]),
            min: None,
            max: None,
            max_length: None,
            media_context: None,
        },
        SiteSettingFieldDefinition {
            key: "logo_url".to_string(),
            label: "Logo".to_string(),
            field_type: SiteSettingFieldType::Image,
            group: Some("Marca".to_string()),
            default: None,
            placeholder: None,
            help_text: None,
            options: None,
            min: None,
            max: None,
            max_length: None,
            media_context: None,
        },
        SiteSettingFieldDefinition {
            key: "tagline".to_string(),
            label: "Eslogan".to_string(),
            field_type: SiteSettingFieldType::Text,
            group: Some("Marca".to_string()),
            default: None,
            placeholder: None,
            help_text: None,
            options: None,
            min: None,
            max: None,
            max_length: Some(80),
            media_context: None,
        },
    ];

    let created = site_settings_use_cases::put_site_settings_schema(
        &repo,
        &platform_ctx,
        PutSiteSettingsSchemaCommand {
            template_id: "portfolio/minimal".to_string(),
            schema_version: Some(1),
            settings_schema: schema,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(created.template_id.as_deref(), Some("portfolio/minimal"));
    assert_eq!(created.values["primary_color"], "#1a73e8");
    assert_eq!(created.values["theme_mode"], "light");

    // Reject path-traversal / malformed template_id values
    for bad_tpl in ["/leading", "trailing/", "a//b", "../etc"] {
        let err_tpl = site_settings_use_cases::put_site_settings_schema(
            &repo,
            &platform_ctx,
            PutSiteSettingsSchemaCommand {
                template_id: bad_tpl.to_string(),
                schema_version: Some(1),
                settings_schema: vec![],
            },
            false,
        )
        .await;
        assert!(matches!(err_tpl, Err(AppError::UnprocessableEntity { .. })));
    }

    let patched = site_settings_use_cases::patch_site_settings(
        &repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "primary_color": "#0f0",
                "logo_url": "http://localhost:8087/v1/media/local/logo.webp",
                "tagline": "Tu estilo"
            }),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(patched.values["primary_color"], "#0f0");
    assert_eq!(patched.values["theme_mode"], "light");
    assert_eq!(
        patched.values["logo_url"],
        "http://localhost:8087/v1/media/local/logo.webp"
    );

    let cleared = site_settings_use_cases::patch_site_settings(
        &repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "logo_url": "",
                "tagline": null
            }),
        },
        false,
    )
    .await
    .unwrap();
    assert!(cleared.values["logo_url"].is_null());
    assert!(cleared.values["tagline"].is_null());
    assert_eq!(cleared.values["primary_color"], "#0f0");

    let err_http = site_settings_use_cases::patch_site_settings(
        &repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "logo_url": "http://localhost:8087/v1/media/local/logo.webp"
            }),
        },
        false,
    )
    .await;
    assert!(matches!(
        err_http,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // MODULE_DISABLED when site_sections feature is off
    let disabled_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(["blog"]);
    assert!(matches!(
        site_settings_use_cases::get_site_settings(&repo, &disabled_ctx).await,
        Err(AppError::ModuleDisabled(_))
    ));
    assert!(matches!(
        site_settings_use_cases::put_site_settings_schema(
            &repo,
            &disabled_ctx,
            PutSiteSettingsSchemaCommand {
                template_id: "t1".to_string(),
                schema_version: Some(1),
                settings_schema: vec![],
            },
            false,
        )
        .await,
        Err(AppError::ModuleDisabled(_))
    ));
    assert!(matches!(
        site_settings_use_cases::patch_site_settings(
            &repo,
            webhook_repo,
            scheduler,
            &disabled_ctx,
            PatchSiteSettingsCommand {
                values: serde_json::json!({}),
            },
            false,
        )
        .await,
        Err(AppError::ModuleDisabled(_))
    ));
}

#[tokio::test]
async fn site_settings_textarea_unicode_max_length_media_context_and_blueprint_roundtrip() {
    use crate::application::use_cases::{
        section_use_cases, site_settings_use_cases, ImportSectionsCommand,
        PatchSiteSettingsCommand, PutSiteSettingsSchemaCommand,
    };
    use crate::domain::models::{
        SectionImportMode, SiteSectionBlueprintItem, SiteSettingFieldDefinition,
        SiteSettingFieldType,
    };

    let tenant_id = Uuid::new_v4();
    let section_repo = MockSectionRepo {
        section: Mutex::new(sample_section(
            tenant_id,
            crate::domain::models::SectionStatus::Published,
            true,
        )),
    };
    let settings_repo = MockSiteSettingsRepo::default();
    let webhook_repo = Arc::new(MockWebhookRepo);
    let scheduler = Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::new(
        Arc::new(|_| Box::pin(async {})),
        None,
    ));

    let platform_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(["site_sections"]);
    let admin_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["site_sections"]);

    // 1. Reject invalid media_context with 422
    let bad_media_ctx = site_settings_use_cases::put_site_settings_schema(
        &settings_repo,
        &platform_ctx,
        PutSiteSettingsSchemaCommand {
            template_id: "seo-tpl".to_string(),
            schema_version: Some(1),
            settings_schema: vec![SiteSettingFieldDefinition {
                key: "seo_og_image".to_string(),
                label: "Imagen OG".to_string(),
                field_type: SiteSettingFieldType::Image,
                group: Some("SEO".to_string()),
                default: None,
                placeholder: None,
                help_text: None,
                options: None,
                min: None,
                max: None,
                max_length: None,
                media_context: Some("avatars".to_string()),
            }],
        },
        false,
    )
    .await;
    assert!(matches!(
        bad_media_ctx,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 2. Reject textarea default exceeding max_length (Unicode char count)
    let bad_default = site_settings_use_cases::put_site_settings_schema(
        &settings_repo,
        &platform_ctx,
        PutSiteSettingsSchemaCommand {
            template_id: "seo-tpl".to_string(),
            schema_version: Some(1),
            settings_schema: vec![SiteSettingFieldDefinition {
                key: "seo_default_description".to_string(),
                label: "Descripción SEO".to_string(),
                field_type: SiteSettingFieldType::Textarea,
                group: Some("SEO".to_string()),
                default: Some(serde_json::json!("áéíóúñ")), // 6 chars > max_length 5
                placeholder: None,
                help_text: None,
                options: None,
                min: None,
                max: None,
                max_length: Some(5),
                media_context: None,
            }],
        },
        false,
    )
    .await;
    assert!(matches!(
        bad_default,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 3. Valid schema with textarea, placeholder, help_text, max_length, media_context and null default
    let created = site_settings_use_cases::put_site_settings_schema(
        &settings_repo,
        &platform_ctx,
        PutSiteSettingsSchemaCommand {
            template_id: "seo-tpl".to_string(),
            schema_version: Some(1),
            settings_schema: vec![
                SiteSettingFieldDefinition {
                    key: "seo_default_title".to_string(),
                    label: "Título SEO".to_string(),
                    field_type: SiteSettingFieldType::Text,
                    group: Some("SEO".to_string()),
                    default: Some(serde_json::json!("Mi Sitio")),
                    placeholder: Some("Ej. Mi Negocio — Ciudad".to_string()),
                    help_text: Some("Recomendado: 50–60 caracteres".to_string()),
                    options: None,
                    min: None,
                    max: None,
                    max_length: Some(60),
                    media_context: None,
                },
                SiteSettingFieldDefinition {
                    key: "seo_default_description".to_string(),
                    label: "Descripción SEO".to_string(),
                    field_type: SiteSettingFieldType::Textarea,
                    group: Some("SEO".to_string()),
                    default: Some(serde_json::Value::Null),
                    placeholder: Some("Describe brevemente tu negocio".to_string()),
                    help_text: Some("Recomendado: 120–155 caracteres para Google".to_string()),
                    options: None,
                    min: None,
                    max: None,
                    max_length: Some(10),
                    media_context: None,
                },
                SiteSettingFieldDefinition {
                    key: "seo_og_image".to_string(),
                    label: "Imagen OpenGraph".to_string(),
                    field_type: SiteSettingFieldType::Image,
                    group: Some("SEO".to_string()),
                    default: None,
                    placeholder: Some("https://cdn.example.com/og.webp".to_string()),
                    help_text: Some("1200x630px recomendado".to_string()),
                    options: None,
                    min: None,
                    max: None,
                    max_length: None,
                    media_context: Some("content".to_string()),
                },
            ],
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(created.settings_schema.len(), 3);
    assert_eq!(
        created.settings_schema[2].media_context.as_deref(),
        Some("content")
    );

    // 4. Textarea accepts exactly 10 multibyte Unicode characters (20 bytes in UTF-8, 10 chars)
    let ten_accented = "áéíóúñÁÉÍÓ";
    assert_eq!(ten_accented.chars().count(), 10);
    assert!(ten_accented.len() > 10);
    let patched = site_settings_use_cases::patch_site_settings(
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "seo_default_description": ten_accented,
                "seo_og_image": "https://cdn.example.com/og.webp"
            }),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(patched.values["seo_default_description"], ten_accented);
    assert_eq!(
        patched.values["seo_og_image"],
        "https://cdn.example.com/og.webp"
    );

    // 5. Rejects 11 multibyte Unicode characters with 422
    let eleven_accented = "áéíóúñÁÉÍÓÚ";
    let err_too_long = site_settings_use_cases::patch_site_settings(
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "seo_default_description": eleven_accented
            }),
        },
        false,
    )
    .await;
    assert!(matches!(
        err_too_long,
        Err(AppError::UnprocessableEntity { .. })
    ));

    // 6. Cleanly clears image and textarea to null, rejects unsafe URLs
    let cleared = site_settings_use_cases::patch_site_settings(
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "seo_og_image": null,
                "seo_default_description": null
            }),
        },
        false,
    )
    .await
    .unwrap();
    assert!(cleared.values["seo_og_image"].is_null());
    assert!(cleared.values["seo_default_description"].is_null());

    for bad_url in [
        "javascript:alert(1)",
        "data:image/png;base64,AAAA",
        "//evil.example.com/og.png",
    ] {
        let err_url = site_settings_use_cases::patch_site_settings(
            &settings_repo,
            webhook_repo.clone(),
            scheduler.clone(),
            &admin_ctx,
            PatchSiteSettingsCommand {
                values: serde_json::json!({ "seo_og_image": bad_url }),
            },
            false,
        )
        .await;
        assert!(matches!(err_url, Err(AppError::UnprocessableEntity { .. })));
    }

    // Re-set a custom value so we can verify SYNC_SCHEMA export/import preserves it
    site_settings_use_cases::patch_site_settings(
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &admin_ctx,
        PatchSiteSettingsCommand {
            values: serde_json::json!({
                "seo_default_title": "Título Personalizado"
            }),
        },
        false,
    )
    .await
    .unwrap();

    // 7. Export blueprint and re-import in SYNC_SCHEMA preserving metadata and existing tenant values
    let exported =
        section_use_cases::export_sections(&section_repo, &settings_repo, &platform_ctx, false)
            .await
            .unwrap();
    let exported_settings = exported.settings.expect("exported settings");
    assert_eq!(exported_settings.schema.len(), 3);
    assert_eq!(
        exported_settings.schema[1].field_type,
        SiteSettingFieldType::Textarea
    );
    assert_eq!(
        exported_settings.schema[1].help_text.as_deref(),
        Some("Recomendado: 120–155 caracteres para Google")
    );
    assert_eq!(
        exported_settings.schema[2].media_context.as_deref(),
        Some("content")
    );

    let mut reimport_settings = exported_settings;
    reimport_settings.values = Some(serde_json::json!({
        "seo_default_title": "Seed Que No Debe Pisar"
    }));

    section_use_cases::import_sections(
        &section_repo,
        &settings_repo,
        webhook_repo,
        scheduler,
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: 1,
            template: Some("seo-tpl".to_string()),
            mode: SectionImportMode::SyncSchema,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "hero-seo".to_string(),
                title: "Hero".to_string(),
                description: None,
                display_order: 0,
                fields_schema: vec![],
                content: None,
                status: crate::domain::models::SectionStatus::Draft,
                is_structure_locked: true,
            }],
            settings: Some(reimport_settings),
        },
        false,
    )
    .await
    .unwrap();

    let after = site_settings_use_cases::get_site_settings(&settings_repo, &admin_ctx)
        .await
        .unwrap();
    assert_eq!(after.values["seo_default_title"], "Título Personalizado");
    assert_eq!(
        after.settings_schema[1].field_type,
        SiteSettingFieldType::Textarea
    );
    assert_eq!(
        after.settings_schema[2].media_context.as_deref(),
        Some("content")
    );
}

#[tokio::test]
async fn import_sections_with_skip_webhooks_suppresses_deploy_hook_dispatch() {
    use crate::application::use_cases::{section_use_cases, ImportSectionsCommand};
    use crate::domain::models::{
        SectionImportMode, SectionStatus, SiteSectionBlueprintItem,
        SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct SpyWebhookRepo {
        find_calls: Arc<AtomicUsize>,
    }

    #[async_trait]
    impl WebhookRepository for SpyWebhookRepo {
        async fn create(&self, data: CreateWebhookData) -> Result<PublishWebhook, AppError> {
            MockWebhookRepo.create(data).await
        }
        async fn list(&self, tenant_id: Uuid) -> Result<Vec<PublishWebhook>, AppError> {
            MockWebhookRepo.list(tenant_id).await
        }
        async fn find_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<PublishWebhook>, AppError> {
            MockWebhookRepo.find_by_id(tenant_id, id).await
        }
        async fn find_active_for_event(
            &self,
            _tenant_id: Uuid,
            _event_name: &str,
        ) -> Result<Vec<PublishWebhook>, AppError> {
            self.find_calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![])
        }
        async fn update(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            data: UpdateWebhookData,
        ) -> Result<PublishWebhook, AppError> {
            MockWebhookRepo.update(tenant_id, id, data).await
        }
        async fn record_delivery(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            status_code: i16,
        ) -> Result<(), AppError> {
            MockWebhookRepo
                .record_delivery(tenant_id, id, status_code)
                .await
        }
        async fn mark_pending(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<(bool, i32)>, AppError> {
            MockWebhookRepo.mark_pending(tenant_id, id).await
        }
        async fn claim_or_defer_scheduled_flush(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<crate::domain::ports::ScheduledFlushDecision, AppError> {
            MockWebhookRepo
                .claim_or_defer_scheduled_flush(tenant_id, id)
                .await
        }
        async fn clear_scheduled_for(
            &self,
            tenant_id: Uuid,
            id: Uuid,
            expected_scheduled_for: Option<DateTime<Utc>>,
        ) -> Result<(), AppError> {
            MockWebhookRepo
                .clear_scheduled_for(tenant_id, id, expected_scheduled_for)
                .await
        }
        async fn claim_pending_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<(PublishWebhook, i32)>, AppError> {
            MockWebhookRepo.claim_pending_by_id(tenant_id, id).await
        }
        async fn claim_all_pending(
            &self,
            tenant_id: Uuid,
        ) -> Result<Vec<(PublishWebhook, i32)>, AppError> {
            MockWebhookRepo.claim_all_pending(tenant_id).await
        }
        async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
            MockWebhookRepo.soft_delete(tenant_id, id).await
        }
    }

    let tenant_id = Uuid::new_v4();
    let platform_ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["platform:admin".to_string()])
        .with_enabled_features(["site_sections"]);
    let existing = sample_section(tenant_id, SectionStatus::Published, true);
    let section_repo = MockSectionRepo {
        section: Mutex::new(existing),
    };
    let settings_repo = MockSiteSettingsRepo::default();
    let find_calls = Arc::new(AtomicUsize::new(0));
    let webhook_repo = Arc::new(SpyWebhookRepo {
        find_calls: find_calls.clone(),
    });
    let scheduler = Arc::new(ikeda_core::webhooks::InMemoryWebhookScheduler::new(
        Arc::new(|_| Box::pin(async {})),
        None,
    ));

    // 1. skip_webhooks = true -> must NOT dispatch any webhook lookup
    section_use_cases::import_sections(
        &section_repo,
        &settings_repo,
        webhook_repo.clone(),
        scheduler.clone(),
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
            template: Some("anami-masoterapia".to_string()),
            mode: SectionImportMode::SyncSchema,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: true,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "hero".to_string(),
                title: "Hero".to_string(),
                description: None,
                display_order: 1,
                fields_schema: vec![],
                content: Some(serde_json::json!({})),
                status: SectionStatus::Published,
                is_structure_locked: true,
            }],
            settings: None,
        },
        false,
    )
    .await
    .expect("import_sections with skip_webhooks=true should succeed");

    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert_eq!(
        find_calls.load(Ordering::SeqCst),
        0,
        "skip_webhooks=true must NOT dispatch webhooks"
    );

    // 2. skip_webhooks = false (default) -> dispatches webhook lookup as before
    section_use_cases::import_sections(
        &section_repo,
        &settings_repo,
        webhook_repo,
        scheduler,
        &platform_ctx,
        ImportSectionsCommand {
            schema_version: SITE_SECTION_BLUEPRINT_SCHEMA_VERSION,
            template: Some("anami-masoterapia".to_string()),
            mode: SectionImportMode::SyncSchema,
            include_content: true,
            overwrite_existing_content: false,
            skip_webhooks: false,
            sections: vec![SiteSectionBlueprintItem {
                section_key: "hero".to_string(),
                title: "Hero".to_string(),
                description: None,
                display_order: 1,
                fields_schema: vec![],
                content: Some(serde_json::json!({})),
                status: SectionStatus::Published,
                is_structure_locked: true,
            }],
            settings: None,
        },
        false,
    )
    .await
    .expect("import_sections with skip_webhooks=false should succeed");

    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert!(
        find_calls.load(Ordering::SeqCst) >= 1,
        "skip_webhooks=false must dispatch webhooks"
    );
}
