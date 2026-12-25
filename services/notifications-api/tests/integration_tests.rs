use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::{hash_api_key, ApiKeyValidator, AuthenticatedKey};
use notifications_api::domain::models::{
    DeliveryStatus, EmailDelivery, EmailProviderConfig, EmailProviderType, EmailSendResult,
    EmailTemplate, NotificationScope, OutboundEmailMessage, ResolvedEmailProvider,
};
use notifications_api::domain::ports::{
    EmailDeliveryRepository, EmailProviderConfigRepository, EmailProviderPort,
    EmailProviderRegistry, EmailTemplateRepository, IdempotencyRepository,
};
use notifications_api::infrastructure::AesGcmSecretCipher;
use notifications_api::presentation::{create_router, AppState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

struct MockApiKeyValidator {
    keys: HashMap<String, AuthenticatedKey>,
}

#[async_trait]
impl ApiKeyValidator for MockApiKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(self.keys.get(key_hash).cloned())
    }
}

#[derive(Default)]
struct InMemoryConfigRepo {
    rows: Mutex<HashMap<(Uuid, NotificationScope), EmailProviderConfig>>,
}

#[async_trait]
impl EmailProviderConfigRepository for InMemoryConfigRepo {
    async fn find_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Option<EmailProviderConfig>, AppError> {
        Ok(self.rows.lock().unwrap().get(&(tenant_id, scope)).cloned())
    }

    async fn upsert(&self, config: &EmailProviderConfig) -> Result<EmailProviderConfig, AppError> {
        self.rows
            .lock()
            .unwrap()
            .insert((config.tenant_id, config.scope), config.clone());
        Ok(config.clone())
    }

    async fn delete_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<bool, AppError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .remove(&(tenant_id, scope))
            .is_some())
    }
}

#[derive(Default)]
struct InMemoryTemplateRepo {
    rows: Mutex<Vec<EmailTemplate>>,
}

#[async_trait]
impl EmailTemplateRepository for InMemoryTemplateRepo {
    async fn list_by_scope(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
    ) -> Result<Vec<EmailTemplate>, AppError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .filter(|t| t.tenant_id == tenant_id && t.scope == scope)
            .cloned()
            .collect())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailTemplate>, AppError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.tenant_id == tenant_id && t.scope == scope && t.id == id)
            .cloned())
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        key: &str,
    ) -> Result<Option<EmailTemplate>, AppError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.tenant_id == tenant_id && t.scope == scope && t.key == key)
            .cloned())
    }

    async fn create(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError> {
        self.rows.lock().unwrap().push(template.clone());
        Ok(template.clone())
    }

    async fn update(&self, template: &EmailTemplate) -> Result<EmailTemplate, AppError> {
        let mut guard = self.rows.lock().unwrap();
        if let Some(existing) = guard.iter_mut().find(|t| t.id == template.id) {
            *existing = template.clone();
            return Ok(template.clone());
        }
        Err(AppError::NotFound("Not found".to_string()))
    }

    async fn soft_delete(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<bool, AppError> {
        let mut guard = self.rows.lock().unwrap();
        let before = guard.len();
        guard.retain(|t| !(t.tenant_id == tenant_id && t.scope == scope && t.id == id));
        Ok(guard.len() < before)
    }
}

#[derive(Default)]
struct InMemoryDeliveryRepo {
    rows: Mutex<Vec<EmailDelivery>>,
}

#[async_trait]
impl EmailDeliveryRepository for InMemoryDeliveryRepo {
    async fn create(&self, delivery: &EmailDelivery) -> Result<EmailDelivery, AppError> {
        self.rows.lock().unwrap().push(delivery.clone());
        Ok(delivery.clone())
    }

    async fn update_result(
        &self,
        tenant_id: Uuid,
        delivery_id: Uuid,
        status: DeliveryStatus,
        provider_message_id: Option<String>,
        error_message: Option<String>,
        sent_at: Option<DateTime<Utc>>,
    ) -> Result<EmailDelivery, AppError> {
        let mut guard = self.rows.lock().unwrap();
        let d = guard
            .iter_mut()
            .find(|d| d.tenant_id == tenant_id && d.id == delivery_id)
            .ok_or_else(|| AppError::NotFound("Delivery not found".to_string()))?;
        d.status = status;
        d.provider_message_id = provider_message_id;
        d.error_message = error_message;
        d.sent_at = sent_at;
        Ok(d.clone())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailDelivery>, AppError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .find(|d| d.tenant_id == tenant_id && d.scope == scope && d.id == id)
            .cloned())
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        _criteria: &Criteria,
    ) -> Result<(Vec<EmailDelivery>, i64), AppError> {
        let items: Vec<EmailDelivery> = self
            .rows
            .lock()
            .unwrap()
            .iter()
            .filter(|d| d.tenant_id == tenant_id && d.scope == scope)
            .cloned()
            .collect();
        let total = items.len() as i64;
        Ok((items, total))
    }
}

#[derive(Default)]
struct InMemoryIdempotencyRepo {
    keys: Mutex<HashMap<(Uuid, String), Uuid>>,
}

#[async_trait]
impl IdempotencyRepository for InMemoryIdempotencyRepo {
    async fn find_delivery_id(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
    ) -> Result<Option<Uuid>, AppError> {
        Ok(self
            .keys
            .lock()
            .unwrap()
            .get(&(tenant_id, idempotency_key.to_string()))
            .copied())
    }

    async fn try_reserve(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<bool, AppError> {
        let mut guard = self.keys.lock().unwrap();
        let k = (tenant_id, idempotency_key.to_string());
        if guard.contains_key(&k) {
            return Ok(false);
        }
        guard.insert(k, delivery_id);
        Ok(true)
    }

    async fn release(
        &self,
        tenant_id: Uuid,
        idempotency_key: &str,
        delivery_id: Uuid,
    ) -> Result<(), AppError> {
        let mut guard = self.keys.lock().unwrap();
        let k = (tenant_id, idempotency_key.to_string());
        if guard.get(&k).copied() == Some(delivery_id) {
            guard.remove(&k);
        }
        Ok(())
    }
}

struct RecordingProvider {
    provider: EmailProviderType,
    sent: Arc<Mutex<Vec<OutboundEmailMessage>>>,
}

#[async_trait]
impl EmailProviderPort for RecordingProvider {
    fn provider_type(&self) -> EmailProviderType {
        self.provider
    }

    async fn send(
        &self,
        _provider_cfg: &ResolvedEmailProvider,
        message: &OutboundEmailMessage,
    ) -> Result<EmailSendResult, AppError> {
        self.sent.lock().unwrap().push(message.clone());
        Ok(EmailSendResult {
            provider_message_id: Some(format!("msg_{}", Uuid::new_v4())),
        })
    }
}

fn build_test_app(
    allow_insecure_smtp: bool,
) -> (axum::Router, Arc<Mutex<Vec<OutboundEmailMessage>>>, Uuid) {
    let tenant_id = Uuid::new_v4();
    let mut keys = HashMap::new();
    keys.insert(
        hash_api_key("key_platform_admin"),
        AuthenticatedKey {
            tenant_id,
            scopes: vec!["platform:admin".to_string()],
            enabled_features: Some(std::collections::HashSet::new()),
        },
    );
    keys.insert(
        hash_api_key("key_tenant_with_feature"),
        AuthenticatedKey {
            tenant_id,
            scopes: vec!["tenant:admin".to_string()],
            enabled_features: Some(["notifications".to_string()].into_iter().collect()),
        },
    );
    keys.insert(
        hash_api_key("key_tenant_disabled"),
        AuthenticatedKey {
            tenant_id,
            scopes: vec!["tenant:admin".to_string()],
            enabled_features: Some(std::collections::HashSet::new()),
        },
    );

    let sent = Arc::new(Mutex::new(Vec::new()));
    let mut providers = EmailProviderRegistry::new();
    providers.register(Arc::new(RecordingProvider {
        provider: EmailProviderType::Resend,
        sent: sent.clone(),
    }));
    providers.register(Arc::new(RecordingProvider {
        provider: EmailProviderType::Postmark,
        sent: sent.clone(),
    }));
    providers.register(Arc::new(RecordingProvider {
        provider: EmailProviderType::Smtp,
        sent: sent.clone(),
    }));

    let cipher = Arc::new(
        AesGcmSecretCipher::from_passphrase("test-notifications-secret-key-2026").unwrap(),
    );

    let state = AppState::new(
        Arc::new(InMemoryConfigRepo::default()),
        Arc::new(InMemoryTemplateRepo::default()),
        Arc::new(InMemoryDeliveryRepo::default()),
        Arc::new(InMemoryIdempotencyRepo::default()),
        providers,
        cipher,
        Arc::new(MockApiKeyValidator { keys }),
        None,
        allow_insecure_smtp,
    );

    (create_router(state), sent, tenant_id)
}

async fn json_body(res: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn tenant_routes_enforce_notifications_feature_gate() {
    let (app, _, _) = build_test_app(false);

    let req = Request::builder()
        .method("GET")
        .uri("/v1/email/config")
        .header("X-Api-Key", "key_tenant_disabled")
        .body(Body::empty())
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body = json_body(res).await;
    assert_eq!(body["code"], "MODULE_DISABLED");
}

#[tokio::test]
async fn platform_routes_work_without_commercial_feature_and_redact_secrets() {
    let (app, sent, _tenant_id) = build_test_app(false);

    // Non-platform admin is forbidden
    let forbidden_req = Request::builder()
        .method("GET")
        .uri("/v1/platform/email/config")
        .header("X-Api-Key", "key_tenant_with_feature")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(forbidden_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);

    // Platform admin saves Resend config
    let put_req = Request::builder()
        .method("PUT")
        .uri("/v1/platform/email/config")
        .header("X-Api-Key", "key_platform_admin")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "provider": "RESEND",
                "from_email": "avisos@kropy.cl",
                "from_name": "Kropy Plataforma",
                "api_key": "re_live_secret_9876"
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(put_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = json_body(res).await;
    assert_eq!(body["data"]["has_credentials"], true);
    assert_eq!(body["data"]["credentials_hint"], "re_***9876");
    // Secret must never appear in response
    assert!(!body.to_string().contains("re_live_secret_9876"));

    // Send platform email with Idempotency-Key twice -> only 1 actual provider call
    let target_tenant = Uuid::new_v4();
    let send_payload = json!({
        "to": ["admin@negocio.cl"],
        "subject": "Tu suscripción vence pronto",
        "html": "<p>Hola</p>",
        "target_tenant_id": target_tenant,
        "metadata": { "event": "platform.subscription.expiring_soon" }
    })
    .to_string();

    for _ in 0..2 {
        let req = Request::builder()
            .method("POST")
            .uri("/v1/platform/email/send")
            .header("X-Api-Key", "key_platform_admin")
            .header("Content-Type", "application/json")
            .header("Idempotency-Key", "sub-notif:expiring:2026-12-07")
            .body(Body::from(send_payload.clone()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
    }

    assert_eq!(sent.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn rejects_insecure_smtp_by_default() {
    let (app, _, _) = build_test_app(false);

    let req = Request::builder()
        .method("PUT")
        .uri("/v1/email/config")
        .header("X-Api-Key", "key_tenant_with_feature")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "provider": "SMTP",
                "from_email": "hola@negocio.cl",
                "smtp_host": "localhost",
                "smtp_port": 1025,
                "smtp_tls_mode": "NONE"
            })
            .to_string(),
        ))
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn rejects_tenant_supplied_api_base_url_for_ssrf_protection() {
    let (app, _, _) = build_test_app(false);

    let req = Request::builder()
        .method("PUT")
        .uri("/v1/email/config")
        .header("X-Api-Key", "key_tenant_with_feature")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "provider": "RESEND",
                "from_email": "hola@negocio.cl",
                "api_key": "re_live_12345",
                "api_base_url": "http://169.254.169.254/latest/meta-data"
            })
            .to_string(),
        ))
        .unwrap();

    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn rejects_private_and_loopback_smtp_hosts_for_ssrf_protection() {
    let (app, _, _) = build_test_app(false);

    for blocked_host in [
        "127.0.0.1",
        "localhost",
        "169.254.169.254",
        "10.0.0.5",
        "::1",
    ] {
        let req = Request::builder()
            .method("PUT")
            .uri("/v1/email/config")
            .header("X-Api-Key", "key_tenant_with_feature")
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({
                    "provider": "SMTP",
                    "from_email": "hola@negocio.cl",
                    "smtp_host": blocked_host,
                    "smtp_port": 587,
                    "smtp_tls_mode": "STARTTLS"
                })
                .to_string(),
            ))
            .unwrap();

        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::BAD_REQUEST,
            "Expected SSRF rejection for smtp_host={blocked_host}"
        );
    }
}

#[tokio::test]
async fn rejects_crlf_header_injection_and_comma_in_email() {
    let (app, _, _) = build_test_app(false);

    // Save valid Resend config first
    let put_req = Request::builder()
        .method("PUT")
        .uri("/v1/email/config")
        .header("X-Api-Key", "key_tenant_with_feature")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "provider": "RESEND",
                "from_email": "hola@negocio.cl",
                "api_key": "re_live_12345"
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(put_req).await.unwrap().status(),
        StatusCode::OK
    );

    // Reject CRLF in subject
    let bad_subject = Request::builder()
        .method("POST")
        .uri("/v1/email/send")
        .header("X-Api-Key", "key_tenant_with_feature")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "to": ["cliente@example.com"],
                "subject": "Hola\r\nBcc: attacker@evil.com",
                "text": "body"
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(bad_subject).await.unwrap().status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // Reject comma-injected recipient
    let bad_email = Request::builder()
        .method("POST")
        .uri("/v1/email/send")
        .header("X-Api-Key", "key_tenant_with_feature")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "to": ["victim@example.com,attacker@evil.com"],
                "subject": "Hola",
                "text": "body"
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(bad_email).await.unwrap().status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
}
