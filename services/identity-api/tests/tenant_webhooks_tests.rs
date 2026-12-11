use async_trait::async_trait;
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
};
use chrono::Utc;
use identity_api::domain::models::{
    ApiKeyRecord, ApiKeySummary, AuthError, AuthTokenResponse, ClientMeta, LoginOutcome, Tenant,
    TenantUser, TenantWebhook,
};
use identity_api::domain::repositories::{
    ApiKeyRepository, CreateTenantWebhookData, TenantListFilter, TenantRepository,
    TenantUserRepository, TenantWebhookRepository, UpdateTenantWebhookData,
};
use identity_api::domain::services::{
    CreateIdpUserInput, IdentityProviderPort, ProvisionedIdpUser,
};
use identity_api::presentation::{create_router, AppState};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{ApiKeyValidator, AuthenticatedKey};
use ikeda_core::webhooks::{WebhookDelayScheduler, WebhookFlushPayload, WebhookTriggerMode};
use jsonwebtoken::jwk::JwkSet;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

#[derive(Default)]
struct InMemTenantRepo(Mutex<Vec<Tenant>>);

#[async_trait]
impl TenantRepository for InMemTenantRepo {
    async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        self.0.lock().unwrap().push(tenant.clone());
        Ok(tenant.clone())
    }

    async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError> {
        Ok(self.0.lock().unwrap().iter().find(|t| t.id == id).cloned())
    }

    async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.slug == slug)
            .cloned())
    }

    async fn list(&self, _filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError> {
        let items = self.0.lock().unwrap().clone();
        let len = items.len() as u64;
        Ok((items, len))
    }

    async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        let mut guard = self.0.lock().unwrap();
        if let Some(existing) = guard.iter_mut().find(|t| t.id == tenant.id) {
            *existing = tenant.clone();
        }
        Ok(tenant.clone())
    }

    async fn soft_delete(&self, _id: Uuid) -> Result<bool, AppError> {
        Ok(true)
    }
}

#[derive(Default)]
struct DummyUserRepo;

#[async_trait]
impl TenantUserRepository for DummyUserRepo {
    async fn create(
        &self,
        _tenant_id: Uuid,
        user: &TenantUser,
        _password_hash: Option<&str>,
    ) -> Result<TenantUser, AppError> {
        Ok(user.clone())
    }
    async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<TenantUser>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
    ) -> Result<Option<TenantUser>, AppError> {
        Ok(None)
    }
    async fn update_roles(
        &self,
        _tenant_id: Uuid,
        _id: Uuid,
        _roles: &[String],
    ) -> Result<Option<TenantUser>, AppError> {
        Ok(None)
    }
    async fn soft_delete(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
}

#[derive(Default)]
struct DummyApiKeyRepo;

#[async_trait]
impl ApiKeyRepository for DummyApiKeyRepo {
    async fn create(
        &self,
        _tenant_id: Uuid,
        record: &ApiKeyRecord,
    ) -> Result<ApiKeySummary, AppError> {
        Ok(record.clone().into())
    }
    async fn find_by_tenant(&self, _tenant_id: Uuid) -> Result<Vec<ApiKeySummary>, AppError> {
        Ok(Vec::new())
    }
    async fn revoke(&self, _tenant_id: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
}

#[derive(Default)]
struct DummyIdp;

#[async_trait]
impl IdentityProviderPort for DummyIdp {
    async fn create_user(&self, input: CreateIdpUserInput) -> Result<ProvisionedIdpUser, AppError> {
        Ok(ProvisionedIdpUser {
            user_id: input.user_id,
            password_hash: None,
            generated_password: None,
            must_change_password: false,
        })
    }
    async fn disable_user(&self, _tenant_id: Uuid, _user_id: Uuid) -> Result<(), AppError> {
        Ok(())
    }
    async fn authenticate(
        &self,
        _email: &str,
        _password: &str,
        _tenant_slug: Option<&str>,
        _meta: &ClientMeta,
    ) -> Result<LoginOutcome, AuthError> {
        Err(AuthError::InvalidCredentials)
    }
    async fn refresh(
        &self,
        _refresh_token: &str,
        _meta: &ClientMeta,
    ) -> Result<AuthTokenResponse, AuthError> {
        Err(AuthError::InvalidCredentials)
    }
    async fn logout(&self, _refresh_token: &str) -> Result<(), AppError> {
        Ok(())
    }
    async fn change_password(
        &self,
        _tenant_id: Uuid,
        _user_id: Uuid,
        _current_password: &str,
        _new_password: &str,
        _except_refresh_token: Option<&str>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    fn jwks(&self) -> JwkSet {
        JwkSet { keys: vec![] }
    }
}

#[derive(Default)]
struct InMemTenantWebhookRepo {
    hooks: Mutex<Vec<TenantWebhook>>,
}

#[async_trait]
impl TenantWebhookRepository for InMemTenantWebhookRepo {
    async fn create(&self, data: CreateTenantWebhookData) -> Result<TenantWebhook, AppError> {
        let now = Utc::now();
        let hook = TenantWebhook {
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
            has_pending_changes: false,
            last_triggered_at: None,
            last_status_code: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        self.hooks.lock().unwrap().push(hook.clone());
        Ok(hook)
    }

    async fn list(&self, tenant_id: Uuid) -> Result<Vec<TenantWebhook>, AppError> {
        Ok(self
            .hooks
            .lock()
            .unwrap()
            .iter()
            .filter(|h| h.tenant_id == tenant_id && h.deleted_at.is_none())
            .cloned()
            .collect())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<TenantWebhook>, AppError> {
        Ok(self
            .hooks
            .lock()
            .unwrap()
            .iter()
            .find(|h| h.tenant_id == tenant_id && h.id == id && h.deleted_at.is_none())
            .cloned())
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateTenantWebhookData,
    ) -> Result<TenantWebhook, AppError> {
        let mut guard = self.hooks.lock().unwrap();
        let hook = guard
            .iter_mut()
            .find(|h| h.tenant_id == tenant_id && h.id == id && h.deleted_at.is_none())
            .ok_or_else(|| AppError::NotFound("Webhook not found".to_string()))?;
        if let Some(name) = data.name {
            hook.name = name;
        }
        if let Some(target_url) = data.target_url {
            hook.target_url = target_url;
        }
        if let Some(events) = data.events {
            hook.events = events;
        }
        if let Some(is_active) = data.is_active {
            hook.is_active = is_active;
        }
        if let Some(trigger_mode) = data.trigger_mode {
            hook.trigger_mode = trigger_mode;
        }
        if let Some(cooldown_seconds) = data.cooldown_seconds {
            hook.cooldown_seconds = cooldown_seconds;
        }
        hook.updated_at = Utc::now();
        Ok(hook.clone())
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let mut guard = self.hooks.lock().unwrap();
        if let Some(hook) = guard
            .iter_mut()
            .find(|h| h.tenant_id == tenant_id && h.id == id)
        {
            hook.deleted_at = Some(Utc::now());
        }
        Ok(())
    }

    async fn find_active_for_event(
        &self,
        tenant_id: Uuid,
        event: &str,
    ) -> Result<Vec<TenantWebhook>, AppError> {
        Ok(self
            .hooks
            .lock()
            .unwrap()
            .iter()
            .filter(|h| {
                h.tenant_id == tenant_id
                    && h.is_active
                    && h.deleted_at.is_none()
                    && h.events.iter().any(|e| e == event)
            })
            .cloned()
            .collect())
    }

    async fn mark_pending(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(bool, i32)>, AppError> {
        let mut guard = self.hooks.lock().unwrap();
        let Some(hook) = guard
            .iter_mut()
            .find(|h| h.tenant_id == tenant_id && h.id == id && h.deleted_at.is_none())
        else {
            return Ok(None);
        };
        let became_pending = hook.pending_since.is_none();
        if became_pending {
            hook.pending_since = Some(Utc::now());
        }
        hook.pending_changes_count += 1;
        Ok(Some((became_pending, hook.cooldown_seconds)))
    }

    async fn claim_pending_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<(TenantWebhook, i32)>, AppError> {
        let mut guard = self.hooks.lock().unwrap();
        let Some(hook) = guard
            .iter_mut()
            .find(|h| h.tenant_id == tenant_id && h.id == id && h.pending_since.is_some())
        else {
            return Ok(None);
        };
        let count = hook.pending_changes_count;
        hook.pending_since = None;
        hook.pending_changes_count = 0;
        Ok(Some((hook.clone(), count)))
    }

    async fn claim_all_pending(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<(TenantWebhook, i32)>, AppError> {
        let mut guard = self.hooks.lock().unwrap();
        let mut claimed = Vec::new();
        for hook in guard
            .iter_mut()
            .filter(|h| h.tenant_id == tenant_id && h.pending_since.is_some())
        {
            let count = hook.pending_changes_count;
            hook.pending_since = None;
            hook.pending_changes_count = 0;
            claimed.push((hook.clone(), count));
        }
        Ok(claimed)
    }

    async fn record_delivery(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        status_code: i16,
    ) -> Result<(), AppError> {
        let mut guard = self.hooks.lock().unwrap();
        if let Some(hook) = guard
            .iter_mut()
            .find(|h| h.tenant_id == tenant_id && h.id == id)
        {
            hook.last_triggered_at = Some(Utc::now());
            hook.last_status_code = Some(status_code);
        }
        Ok(())
    }
}

#[derive(Default)]
struct RecordingScheduler {
    scheduled: Mutex<Vec<(Uuid, Uuid, u64)>>,
}

#[async_trait]
impl WebhookDelayScheduler for RecordingScheduler {
    async fn schedule_flush(
        &self,
        payload: WebhookFlushPayload,
        delay_seconds: u64,
    ) -> Result<(), AppError> {
        self.scheduled
            .lock()
            .unwrap()
            .push((payload.tenant_id, payload.webhook_id, delay_seconds));
        Ok(())
    }

    fn verify_callback_signature(&self, _signature: &str, _body: &[u8]) -> Result<(), AppError> {
        Ok(())
    }
}

struct MockKeyValidator {
    keys: HashMap<String, AuthenticatedKey>,
    invalidated: Mutex<Vec<Uuid>>,
}

impl MockKeyValidator {
    fn new(keys: HashMap<String, AuthenticatedKey>) -> Self {
        Self {
            keys,
            invalidated: Mutex::new(Vec::new()),
        }
    }
}

#[async_trait]
impl ApiKeyValidator for MockKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(self.keys.get(key_hash).cloned())
    }

    async fn invalidate_tenant(&self, tenant_id: Uuid) {
        self.invalidated.lock().unwrap().push(tenant_id);
    }
}

fn sha256_hex(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    format!("{:x}", hasher.finalize())
}

#[tokio::test]
async fn test_tenant_webhooks_validation_rbac_and_coalesced_features_diff() {
    let admin_tenant_id = Uuid::new_v4();
    let target_tenant_id = Uuid::new_v4();

    let tenant_repo = Arc::new(InMemTenantRepo::default());
    let now = Utc::now();
    tenant_repo
        .create(&Tenant {
            id: target_tenant_id,
            name: "Cafe Ikeda".to_string(),
            slug: "cafe-ikeda".to_string(),
            status: "ACTIVE".to_string(),
            suspension_reasons: Vec::new(),
            config: json!({
                "features": {
                    "crm": true,
                    "catalog": true,
                    "blog": true,
                    "site_sections": true
                }
            }),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        })
        .await
        .unwrap();

    let webhook_repo = Arc::new(InMemTenantWebhookRepo::default());
    let scheduler = Arc::new(RecordingScheduler::default());

    let platform_key = "ik_test_platform_admin_key";
    let tenant_admin_key = "ik_test_tenant_admin_key";
    let mut keys = HashMap::new();
    keys.insert(
        sha256_hex(platform_key),
        AuthenticatedKey {
            tenant_id: admin_tenant_id,
            scopes: vec!["platform:admin".to_string()],
            enabled_features: None,
        },
    );
    keys.insert(
        sha256_hex(tenant_admin_key),
        AuthenticatedKey {
            tenant_id: target_tenant_id,
            scopes: vec!["tenant:admin".to_string()],
            enabled_features: None,
        },
    );
    let validator = Arc::new(MockKeyValidator::new(keys));

    let state = AppState::new(
        tenant_repo,
        Arc::new(DummyUserRepo),
        Arc::new(DummyApiKeyRepo),
        Arc::new(DummyIdp),
        validator.clone(),
    )
    .with_webhooks(webhook_repo.clone(), scheduler.clone());

    let app = create_router(state);

    // 1. tenant:admin is rejected with 403 on /v1/tenants/{id}/webhooks
    let res_forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/tenants/{target_tenant_id}/webhooks"))
                .header("X-Api-Key", tenant_admin_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_forbidden.status(), StatusCode::FORBIDDEN);

    // 2. IMMEDIATE trigger mode is rejected with 400 ValidationError
    let res_immediate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/tenants/{target_tenant_id}/webhooks"))
                .header("X-Api-Key", platform_key)
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "name": "Bad Immediate",
                        "target_url": "https://example.com/hook",
                        "events": ["tenant.features.updated"],
                        "trigger_mode": "IMMEDIATE",
                        "cooldown_seconds": 90
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_immediate.status(), StatusCode::BAD_REQUEST);

    // 3. cooldown_seconds < 70 is rejected with 400 ValidationError
    let res_short_cd = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1/tenants/{target_tenant_id}/webhooks"))
                .header("X-Api-Key", platform_key)
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "name": "Too Fast",
                        "target_url": "https://example.com/hook",
                        "events": ["tenant.features.updated"],
                        "trigger_mode": "DEBOUNCED",
                        "cooldown_seconds": 60
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_short_cd.status(), StatusCode::BAD_REQUEST);

    // 4. Create valid DEBOUNCED (90s) webhook for target tenant directly in repo
    // (avoids outbound DNS lookup in CI/offline environments)
    let created_hook = webhook_repo
        .create(CreateTenantWebhookData {
            tenant_id: target_tenant_id,
            name: "Astro Site Rebuild".to_string(),
            target_url: "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc"
                .to_string(),
            events: vec!["tenant.features.updated".to_string()],
            is_active: true,
            trigger_mode: WebhookTriggerMode::Debounced,
            cooldown_seconds: 90,
        })
        .await
        .unwrap();

    // 5. PATCH /v1/tenants/{id} changing ONLY name does NOT schedule any webhook
    let res_name_only = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/tenants/{target_tenant_id}"))
                .header("X-Api-Key", platform_key)
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "name": "Cafe Ikeda Sur" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_name_only.status(), StatusCode::OK);
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert!(scheduler.scheduled.lock().unwrap().is_empty());

    // 6. PATCH /v1/tenants/{id} disabling `blog` invalidates target tenant cache & schedules 1 flush >= 70s
    let res_feat_1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/tenants/{target_tenant_id}"))
                .header("X-Api-Key", platform_key)
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "config": {
                            "features": {
                                "crm": true,
                                "catalog": true,
                                "blog": false,
                                "site_sections": true
                            }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_feat_1.status(), StatusCode::OK);
    tokio::time::sleep(std::time::Duration::from_millis(40)).await;

    assert!(validator
        .invalidated
        .lock()
        .unwrap()
        .contains(&target_tenant_id));
    {
        let scheduled = scheduler.scheduled.lock().unwrap();
        assert_eq!(scheduled.len(), 1);
        assert_eq!(scheduled[0].0, target_tenant_id);
        assert_eq!(scheduled[0].1, created_hook.id);
        assert!(scheduled[0].2 >= 70);
    }

    // 7. Second features change coalesces (pending_changes_count == 2) without scheduling a second job
    let res_feat_2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/v1/tenants/{target_tenant_id}"))
                .header("X-Api-Key", platform_key)
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "config": {
                            "features": {
                                "crm": true,
                                "catalog": false,
                                "blog": false,
                                "site_sections": true
                            }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_feat_2.status(), StatusCode::OK);
    tokio::time::sleep(std::time::Duration::from_millis(40)).await;

    assert_eq!(scheduler.scheduled.lock().unwrap().len(), 1);
    let hook_after = webhook_repo
        .find_by_id(target_tenant_id, created_hook.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(hook_after.pending_changes_count, 2);

    // 8. GET /v1/tenants/{id}/webhooks returns the target tenant's webhook
    let res_list = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/v1/tenants/{target_tenant_id}/webhooks"))
                .header("X-Api-Key", platform_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_list.status(), StatusCode::OK);
    let bytes = to_bytes(res_list.into_body(), usize::MAX).await.unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(payload["data"].as_array().unwrap().len(), 1);
}
