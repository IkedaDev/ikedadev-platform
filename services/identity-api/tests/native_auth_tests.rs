use async_trait::async_trait;
use axum::{
    body::Body,
    http::{header, Request, StatusCode},
    Router,
};
use chrono::{DateTime, Utc};
use identity_api::domain::models::{
    ApiKeyRecord, ApiKeySummary, ClientMeta, LoginCandidate, RefreshTokenRecord, Tenant, TenantUser,
};
use identity_api::domain::repositories::{
    ApiKeyRepository, CredentialRepository, RefreshTokenRepository, RotateRefreshOutcome,
    TenantRepository, TenantUserRepository,
};
use identity_api::domain::services::PasswordHasherPort;
use identity_api::infrastructure::{
    Argon2PasswordHasher, InMemoryAuthRateLimiter, JwtIssuerConfig, KeyRingConfig,
    NativeIdentityProvider, RateLimiterConfig, Rs256TokenIssuer, RsaKeyRing, SqlxApiKeyRepository,
    SqlxCredentialRepository, SqlxRefreshTokenRepository, SqlxTenantRepository,
    SqlxTenantUserRepository, DEFAULT_JWT_ISSUER,
};
use identity_api::presentation::{create_router, AppState};
use ikeda_core::error::AppError;
use ikeda_core::tenant::{
    ApiKeyValidator, AuthenticatedKey, JwksConfig, JwksJwtValidator, JwtValidator,
    SqlxApiKeyValidator,
};
use jsonwebtoken::jwk::JwkSet;
use rsa::pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding};
use rsa::{RsaPrivateKey, RsaPublicKey};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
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
    async fn list(
        &self,
        _filter: &identity_api::domain::repositories::TenantListFilter,
    ) -> Result<(Vec<Tenant>, u64), AppError> {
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
struct InMemApiKeyRepo;
#[async_trait]
impl ApiKeyRepository for InMemApiKeyRepo {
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

struct DummyApiKeyValidator;
#[async_trait]
impl ApiKeyValidator for DummyApiKeyValidator {
    async fn validate_key_hash(&self, _h: &str) -> Result<Option<AuthenticatedKey>, AppError> {
        Ok(None)
    }
}

#[derive(Default)]
struct InMemAuthStore {
    tenants: Mutex<HashMap<Uuid, (String, String)>>, // tenant_id -> (slug, name)
    users: Mutex<Vec<(TenantUser, Option<String>)>>,
    refresh_tokens: Mutex<Vec<RefreshTokenRecord>>,
}

impl InMemAuthStore {
    fn add_tenant(&self, id: Uuid, slug: &str, name: &str) {
        self.tenants
            .lock()
            .unwrap()
            .insert(id, (slug.to_string(), name.to_string()));
    }

    fn add_user(&self, user: TenantUser, password_hash: String) {
        self.users.lock().unwrap().push((user, Some(password_hash)));
    }
}

#[async_trait]
impl TenantUserRepository for InMemAuthStore {
    async fn create(
        &self,
        _tenant_id: Uuid,
        user: &TenantUser,
        password_hash: Option<&str>,
    ) -> Result<TenantUser, AppError> {
        self.users
            .lock()
            .unwrap()
            .push((user.clone(), password_hash.map(ToString::to_string)));
        Ok(user.clone())
    }
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<TenantUser>, AppError> {
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .find(|(u, _)| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
            .map(|(u, _)| u.clone()))
    }
    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<TenantUser>, AppError> {
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .filter(|(u, _)| u.tenant_id == tenant_id && !u.is_deleted())
            .map(|(u, _)| u.clone())
            .collect())
    }
    async fn update_roles(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        roles: &[String],
    ) -> Result<Option<TenantUser>, AppError> {
        let mut guard = self.users.lock().unwrap();
        if let Some((u, _)) = guard
            .iter_mut()
            .find(|(u, _)| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
        {
            u.roles = roles.to_vec();
            return Ok(Some(u.clone()));
        }
        Ok(None)
    }
    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut guard = self.users.lock().unwrap();
        if let Some((u, _)) = guard
            .iter_mut()
            .find(|(u, _)| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
        {
            u.mark_deleted();
            return Ok(true);
        }
        Ok(false)
    }
}

#[async_trait]
impl CredentialRepository for InMemAuthStore {
    async fn find_login_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<LoginCandidate>, AppError> {
        let tenants = self.tenants.lock().unwrap();
        let users = self.users.lock().unwrap();
        let mut out = Vec::new();
        for (u, hash_opt) in users.iter() {
            if !u.is_active || u.is_deleted() {
                continue;
            }
            let Some(hash) = hash_opt else { continue };
            if !u.email.eq_ignore_ascii_case(email) {
                continue;
            }
            let Some((slug, name)) = tenants.get(&u.tenant_id) else {
                continue;
            };
            if let Some(req_slug) = tenant_slug {
                if !slug.eq_ignore_ascii_case(req_slug) {
                    continue;
                }
            }
            out.push(LoginCandidate {
                user_id: u.id,
                tenant_id: u.tenant_id,
                tenant_slug: slug.clone(),
                tenant_name: name.clone(),
                email: u.email.clone(),
                full_name: u.full_name.clone(),
                roles: u.roles.clone(),
                password_hash: hash.clone(),
                must_change_password: u.must_change_password,
            });
        }
        Ok(out)
    }

    async fn find_user_with_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<(TenantUser, Option<String>)>, AppError> {
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .find(|(u, _)| u.tenant_id == tenant_id && u.id == user_id && !u.is_deleted())
            .cloned())
    }

    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        password_hash: &str,
        must_change_password: bool,
    ) -> Result<bool, AppError> {
        let mut guard = self.users.lock().unwrap();
        if let Some((u, h)) = guard
            .iter_mut()
            .find(|(u, _)| u.tenant_id == tenant_id && u.id == user_id && !u.is_deleted())
        {
            *h = Some(password_hash.to_string());
            u.must_change_password = must_change_password;
            return Ok(true);
        }
        Ok(false)
    }

    async fn touch_last_login(&self, _tenant_id: Uuid, _user_id: Uuid) -> Result<(), AppError> {
        Ok(())
    }
}

#[async_trait]
impl RefreshTokenRepository for InMemAuthStore {
    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError> {
        Ok(self
            .refresh_tokens
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.token_hash == token_hash)
            .map(|r| r.tenant_id))
    }

    async fn insert(&self, _tenant_id: Uuid, record: &RefreshTokenRecord) -> Result<(), AppError> {
        self.refresh_tokens.lock().unwrap().push(record.clone());
        Ok(())
    }

    async fn rotate(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        meta: &ClientMeta,
    ) -> Result<RotateRefreshOutcome, AppError> {
        let mut guard = self.refresh_tokens.lock().unwrap();
        let Some(pos) = guard
            .iter()
            .position(|r| r.tenant_id == tenant_id && r.token_hash == old_token_hash)
        else {
            return Ok(RotateRefreshOutcome::InvalidOrExpired);
        };

        let family_id = guard[pos].family_id;
        let user_id = guard[pos].user_id;

        if guard[pos].revoked_at.is_some() || guard[pos].replaced_by_id.is_some() {
            let now = Utc::now();
            for r in guard.iter_mut() {
                if r.tenant_id == tenant_id && r.family_id == family_id && r.revoked_at.is_none() {
                    r.revoked_at = Some(now);
                }
            }
            return Ok(RotateRefreshOutcome::ReusedToken { family_id });
        }

        if guard[pos].expires_at <= Utc::now() {
            guard[pos].revoked_at = Some(Utc::now());
            return Ok(RotateRefreshOutcome::InvalidOrExpired);
        }

        let new_id = Uuid::new_v4();
        let now = Utc::now();
        guard[pos].revoked_at = Some(now);
        guard[pos].replaced_by_id = Some(new_id);
        guard.push(RefreshTokenRecord {
            id: new_id,
            tenant_id,
            user_id,
            family_id,
            token_hash: new_token_hash.to_string(),
            expires_at: new_expires_at,
            revoked_at: None,
            replaced_by_id: None,
            user_agent: meta.user_agent.clone(),
            ip_address: meta.ip_address.clone(),
            created_at: now,
        });

        Ok(RotateRefreshOutcome::Rotated {
            user_id,
            family_id,
            new_record_id: new_id,
        })
    }

    async fn revoke_by_hash(&self, tenant_id: Uuid, token_hash: &str) -> Result<bool, AppError> {
        let mut guard = self.refresh_tokens.lock().unwrap();
        if let Some(r) = guard.iter_mut().find(|r| {
            r.tenant_id == tenant_id && r.token_hash == token_hash && r.revoked_at.is_none()
        }) {
            r.revoked_at = Some(Utc::now());
            return Ok(true);
        }
        Ok(false)
    }

    async fn revoke_all_for_user(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        except_token_hash: Option<&str>,
    ) -> Result<u64, AppError> {
        let mut guard = self.refresh_tokens.lock().unwrap();
        let now = Utc::now();
        let mut count = 0u64;
        for r in guard.iter_mut() {
            if r.tenant_id == tenant_id
                && r.user_id == user_id
                && r.revoked_at.is_none()
                && except_token_hash.is_none_or(|ex| r.token_hash != ex)
            {
                r.revoked_at = Some(now);
                count += 1;
            }
        }
        Ok(count)
    }
}

#[async_trait]
impl TenantRepository for InMemAuthStore {
    async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        self.add_tenant(tenant.id, &tenant.slug, &tenant.name);
        Ok(tenant.clone())
    }
    async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError> {
        Ok(self.tenants.lock().unwrap().get(&id).map(|(slug, name)| {
            let mut t = Tenant::new(slug.clone(), name.clone(), json!({}));
            t.id = id;
            t
        }))
    }
    async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError> {
        Ok(self
            .tenants
            .lock()
            .unwrap()
            .iter()
            .find(|(_, (s, _))| s == slug)
            .map(|(id, (s, name))| {
                let mut t = Tenant::new(s.clone(), name.clone(), json!({}));
                t.id = *id;
                t
            }))
    }
    async fn list(
        &self,
        _filter: &identity_api::domain::repositories::TenantListFilter,
    ) -> Result<(Vec<Tenant>, u64), AppError> {
        let items: Vec<Tenant> = self
            .tenants
            .lock()
            .unwrap()
            .iter()
            .map(|(id, (slug, name))| {
                let mut t = Tenant::new(slug.clone(), name.clone(), json!({}));
                t.id = *id;
                t
            })
            .collect();
        let len = items.len() as u64;
        Ok((items, len))
    }
    async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        self.add_tenant(tenant.id, &tenant.slug, &tenant.name);
        Ok(tenant.clone())
    }
    async fn soft_delete(&self, id: Uuid) -> Result<bool, AppError> {
        Ok(self.tenants.lock().unwrap().remove(&id).is_some())
    }
}

fn build_test_app(
    store: Arc<InMemAuthStore>,
    key_ring: RsaKeyRing,
    rate_cfg: RateLimiterConfig,
) -> (Router, Arc<Argon2PasswordHasher>) {
    let hasher = Arc::new(Argon2PasswordHasher::with_params(8 * 1024, 1, 1).unwrap());
    let jwk_set = key_ring.jwk_set();
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));
    let idp = Arc::new(NativeIdentityProvider::new(
        store.clone(),
        store.clone(),
        store.clone(),
        store.clone(),
        hasher.clone(),
        issuer,
        Arc::new(InMemoryAuthRateLimiter::new(rate_cfg)),
    ));
    let jwt_validator = Arc::new(
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", DEFAULT_JWT_ISSUER), jwk_set)
            .unwrap(),
    );
    let state = AppState::new(
        store.clone(),
        store,
        Arc::new(InMemApiKeyRepo),
        idp,
        Arc::new(DummyApiKeyValidator),
    )
    .with_jwt_validator(jwt_validator);
    (create_router(state), hasher)
}

#[tokio::test]
async fn test_login_jwks_validation_and_change_password() {
    let store = Arc::new(InMemAuthStore::default());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-v1").unwrap();
    let (app, hasher) = build_test_app(store.clone(), key_ring, RateLimiterConfig::default());

    let tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    store.add_tenant(tenant_id, "acme", "Acme Corp");
    let hash = hasher.hash_password("SecretPass123!").await.unwrap();
    store.add_user(
        TenantUser::new(
            tenant_id,
            user_id,
            "admin@acme.test".to_string(),
            "Acme Admin".to_string(),
            vec!["tenant:admin".to_string(), "crm:write".to_string()],
            false,
        ),
        hash,
    );

    // 1. Login
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "admin@acme.test", "password": "SecretPass123!" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let access_token = body["data"]["access_token"].as_str().unwrap().to_string();
    let refresh_token = body["data"]["refresh_token"].as_str().unwrap().to_string();

    // 2. Fetch JWKS from GET /.well-known/jwks.json and validate token via JwksJwtValidator
    let jwks_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/.well-known/jwks.json")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(jwks_res.status(), StatusCode::OK);
    let jwk_set: JwkSet = serde_json::from_slice(
        &axum::body::to_bytes(jwks_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(jwk_set.keys.len(), 1);

    let validator =
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", DEFAULT_JWT_ISSUER), jwk_set)
            .unwrap();
    let auth_user = validator.validate_token(&access_token).await.unwrap();
    assert_eq!(auth_user.tenant_id, tenant_id);
    assert_eq!(auth_user.user_id, user_id);
    assert!(auth_user.scopes.contains(&"tenant:admin".to_string()));
    assert!(auth_user.scopes.contains(&"crm:write".to_string()));

    // 3. Change password using Bearer JWT -> revokes existing refresh token
    let cp_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/change-password")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {access_token}"))
                .body(Body::from(
                    json!({
                        "current_password": "SecretPass123!",
                        "new_password": "NewStrongPassword456!"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cp_res.status(), StatusCode::OK);

    // Old refresh token must now fail with 401
    let ref_after_cp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/refresh")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "refresh_token": refresh_token }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ref_after_cp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_anti_enumeration_identical_401_and_rate_limit_429() {
    let store = Arc::new(InMemAuthStore::default());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-rl").unwrap();
    let rate_cfg = RateLimiterConfig {
        ip_max_attempts: 20,
        ip_window: Duration::from_secs(60),
        email_max_failures: 3,
        email_window: Duration::from_secs(60),
    };
    let (app, hasher) = build_test_app(store.clone(), key_ring, rate_cfg);

    let tenant_id = Uuid::new_v4();
    store.add_tenant(tenant_id, "demo", "Demo");
    let hash = hasher.hash_password("CorrectPass123!").await.unwrap();
    store.add_user(
        TenantUser::new(
            tenant_id,
            Uuid::new_v4(),
            "exists@demo.test".to_string(),
            "Real User".to_string(),
            vec!["tenant:member".to_string()],
            false,
        ),
        hash,
    );

    // Wrong password for existing email
    let r1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "exists@demo.test", "password": "WrongPassword!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r1.status(), StatusCode::UNAUTHORIZED);
    let b1: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r1.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();

    // Non-existent email
    let r2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "ghost@demo.test", "password": "WrongPassword!" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r2.status(), StatusCode::UNAUTHORIZED);
    let b2: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r2.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(b1["success"], b2["success"]);
    assert_eq!(b1["message"], b2["message"]);
    assert_eq!(b1["data"], b2["data"]);

    // Trigger email rate limit (2 more failures -> 4th attempt returns 429 + Retry-After)
    for _ in 0..2 {
        let r = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/auth/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "email": "exists@demo.test", "password": "WrongPassword!" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }

    let r_limited = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "exists@demo.test", "password": "CorrectPass123!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(r_limited.headers().contains_key(header::RETRY_AFTER));
}

#[tokio::test]
async fn test_refresh_rotation_and_theft_reuse_revokes_entire_family() {
    let store = Arc::new(InMemAuthStore::default());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-rot").unwrap();
    let (app, hasher) = build_test_app(store.clone(), key_ring, RateLimiterConfig::default());

    let tenant_id = Uuid::new_v4();
    store.add_tenant(tenant_id, "rot", "Rotation Tenant");
    let hash = hasher.hash_password("RotatePass123!").await.unwrap();
    store.add_user(
        TenantUser::new(
            tenant_id,
            Uuid::new_v4(),
            "rot@demo.test".to_string(),
            "Rot User".to_string(),
            vec!["tenant:member".to_string()],
            false,
        ),
        hash,
    );

    // Login -> rt1
    let r_login = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "rot@demo.test", "password": "RotatePass123!" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let login_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r_login.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let rt1 = login_json["data"]["refresh_token"]
        .as_str()
        .unwrap()
        .to_string();

    // Rotate rt1 -> rt2 (200 OK)
    let r_rot = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/refresh")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "refresh_token": rt1 }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_rot.status(), StatusCode::OK);
    let rot_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r_rot.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let rt2 = rot_json["data"]["refresh_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(rt1, rt2);

    // Theft simulation: attacker replays already-rotated rt1 -> 401 AND revokes family!
    let r_replay = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/refresh")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "refresh_token": rt1 }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_replay.status(), StatusCode::UNAUTHORIZED);

    // Legitimate user's rt2 MUST now also be revoked (entire family compromised) -> 401
    let r_rt2_after_theft = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/refresh")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "refresh_token": rt2 }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_rt2_after_theft.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_rsa_key_rotation_validates_both_current_and_previous_kid() {
    let mut rng = rand::thread_rng();
    let old_priv = RsaPrivateKey::new(&mut rng, 2048).unwrap();
    let old_pub = RsaPublicKey::from(&old_priv);
    let old_priv_pem = old_priv.to_pkcs8_pem(LineEnding::LF).unwrap().to_string();
    let old_pub_pem = old_pub.to_public_key_pem(LineEnding::LF).unwrap();

    let new_priv = RsaPrivateKey::new(&mut rng, 2048).unwrap();
    let new_priv_pem = new_priv.to_pkcs8_pem(LineEnding::LF).unwrap().to_string();

    // Issuer 1 signs with old key (kid-1)
    let ring_old = RsaKeyRing::from_config(&KeyRingConfig {
        primary_kid: "kid-1".to_string(),
        private_key_pem: Some(old_priv_pem),
        ..Default::default()
    })
    .unwrap();
    let issuer_old = Rs256TokenIssuer::new(ring_old, JwtIssuerConfig::default());

    // Issuer 2 signs with new key (kid-2) AND publishes kid-1 as previous public key
    let ring_rotated = RsaKeyRing::from_config(&KeyRingConfig {
        primary_kid: "kid-2".to_string(),
        private_key_pem: Some(new_priv_pem),
        previous_kid: Some("kid-1".to_string()),
        previous_public_key_pem: Some(old_pub_pem),
        ..Default::default()
    })
    .unwrap();
    let jwks_rotated = ring_rotated.jwk_set();
    assert_eq!(jwks_rotated.keys.len(), 2);
    let issuer_new = Rs256TokenIssuer::new(ring_rotated, JwtIssuerConfig::default());

    let user = identity_api::domain::models::AuthUserInfo {
        id: Uuid::new_v4(),
        tenant_id: Uuid::new_v4(),
        tenant_status: "ACTIVE".to_string(),
        suspension_reasons: Vec::new(),
        email: "rotate@ikeda.dev".to_string(),
        full_name: "Rotate".to_string(),
        roles: vec!["tenant:admin".to_string()],
        features: vec!["crm".to_string(), "blog".to_string()],
        must_change_password: false,
    };

    use identity_api::domain::services::TokenIssuerPort;
    let (tok_old, _) = issuer_old.issue_access_token(&user).unwrap();
    let (tok_new, _) = issuer_new.issue_access_token(&user).unwrap();

    let validator =
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", DEFAULT_JWT_ISSUER), jwks_rotated)
            .unwrap();

    let u1 = validator.validate_token(&tok_old).await.unwrap();
    let u2 = validator.validate_token(&tok_new).await.unwrap();
    assert_eq!(u1.user_id, user.id);
    assert_eq!(u2.user_id, user.id);
}

#[tokio::test]
async fn test_multi_tenant_email_returns_409_then_succeeds_with_tenant_slug() {
    let store = Arc::new(InMemAuthStore::default());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-mt").unwrap();
    let (app, hasher) = build_test_app(store.clone(), key_ring, RateLimiterConfig::default());

    let t1 = Uuid::new_v4();
    let t2 = Uuid::new_v4();
    store.add_tenant(t1, "clinic-alpha", "Clinic Alpha");
    store.add_tenant(t2, "clinic-beta", "Clinic Beta");

    let hash1 = hasher.hash_password("SharedPass123!").await.unwrap();
    let hash2 = hasher.hash_password("SharedPass123!").await.unwrap();
    store.add_user(
        TenantUser::new(
            t1,
            Uuid::new_v4(),
            "shared@ikeda.dev".to_string(),
            "Shared User".to_string(),
            vec!["tenant:admin".to_string()],
            false,
        ),
        hash1,
    );
    store.add_user(
        TenantUser::new(
            t2,
            Uuid::new_v4(),
            "shared@ikeda.dev".to_string(),
            "Shared User".to_string(),
            vec!["tenant:member".to_string()],
            false,
        ),
        hash2,
    );

    // Without tenant_slug -> 409 TENANT_SELECTION_REQUIRED
    let r_conflict = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "shared@ikeda.dev", "password": "SharedPass123!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_conflict.status(), StatusCode::CONFLICT);
    let c_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r_conflict.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(c_json["data"]["code"], "TENANT_SELECTION_REQUIRED");
    assert_eq!(c_json["data"]["tenants"].as_array().unwrap().len(), 2);

    // With tenant_slug -> 200 OK for clinic-beta
    let r_ok = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "email": "shared@ikeda.dev",
                        "password": "SharedPass123!",
                        "tenant_slug": "clinic-beta"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_ok.status(), StatusCode::OK);
    let ok_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(r_ok.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(ok_json["data"]["user"]["tenant_id"], t2.to_string());
}

#[test]
fn test_ephemeral_key_rejected_in_production() {
    let err = RsaKeyRing::from_config(&KeyRingConfig {
        primary_kid: "prod-kid".to_string(),
        private_key_pem: None,
        private_key_file: None,
        allow_dev_ephemeral_key: true,
        app_env: "production".to_string(),
        ..Default::default()
    });
    assert!(err.is_err());
}

#[tokio::test]
async fn test_refresh_tokens_and_tenant_users_rls_isolation_on_postgres() {
    let db_url = std::env::var("IDENTITY_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/identity_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL identity_db not reachable at {db_url}. Skipping live RLS test.");
            return;
        }
    };

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let slug_a = format!("rls-a-{}", Uuid::new_v4().simple());
    let slug_b = format!("rls-b-{}", Uuid::new_v4().simple());

    for (tid, slug) in [(tenant_a, &slug_a), (tenant_b, &slug_b)] {
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'RLS Test')")
            .bind(tid)
            .bind(slug)
            .execute(&pool)
            .await
            .expect("insert tenant");
    }

    let tenant_repo = Arc::new(SqlxTenantRepository::new(pool.clone()));
    let user_repo = Arc::new(SqlxTenantUserRepository::new(pool.clone()));
    let cred_repo = Arc::new(SqlxCredentialRepository::new(pool.clone()));
    let refresh_repo = Arc::new(SqlxRefreshTokenRepository::new(pool.clone()));
    let hasher = Arc::new(Argon2PasswordHasher::with_params(8 * 1024, 1, 1).unwrap());
    let key_ring = RsaKeyRing::generate_ephemeral("rls-kid").unwrap();
    let idp = Arc::new(NativeIdentityProvider::new(
        cred_repo,
        refresh_repo,
        user_repo.clone(),
        tenant_repo,
        hasher.clone(),
        Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default())),
        Arc::new(InMemoryAuthRateLimiter::default()),
    ));

    let email_a = format!("rls-a-{}@test.dev", Uuid::new_v4().simple());
    let hash_a = hasher.hash_password("RlsPass123!").await.unwrap();
    let user_a = TenantUser::new(
        tenant_a,
        Uuid::new_v4(),
        email_a.clone(),
        "RLS User A".to_string(),
        vec!["tenant:admin".to_string()],
        false,
    );
    user_repo
        .create(tenant_a, &user_a, Some(&hash_a))
        .await
        .expect("create user A");

    let state = AppState::new(
        Arc::new(SqlxTenantRepository::new(pool.clone())),
        user_repo,
        Arc::new(SqlxApiKeyRepository::new(pool.clone())),
        idp,
        Arc::new(SqlxApiKeyValidator::new(pool.clone())),
    );
    let app = create_router(state);

    // Login as User A -> creates a row in refresh_tokens for tenant_a
    let res = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": email_a, "password": "RlsPass123!" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Under tenant_b RLS context (ikeda_app NOBYPASSRLS), refresh_tokens and tenant_users of tenant_a MUST be invisible
    let mut tx_b = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
        .bind(tenant_b.to_string())
        .execute(&mut *tx_b)
        .await
        .unwrap();

    let count_users_b: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tenant_users WHERE id = $1")
        .bind(user_a.id)
        .fetch_one(&mut *tx_b)
        .await
        .unwrap();
    assert_eq!(count_users_b, 0, "Tenant B must not see Tenant A's user");

    let count_rt_b: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM refresh_tokens WHERE user_id = $1")
            .bind(user_a.id)
            .fetch_one(&mut *tx_b)
            .await
            .unwrap();
    assert_eq!(
        count_rt_b, 0,
        "Tenant B must not see Tenant A's refresh_tokens"
    );

    // Cross-tenant INSERT into refresh_tokens under tenant_b context MUST fail WITH CHECK
    let cross_insert = sqlx::query(
        r#"
        INSERT INTO refresh_tokens (id, tenant_id, user_id, family_id, token_hash, expires_at)
        VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '1 day')
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(tenant_a) // attempting to write tenant_a row while app.current_tenant = tenant_b
    .bind(user_a.id)
    .bind(Uuid::new_v4())
    .bind(format!("cross-{}", Uuid::new_v4().simple()))
    .execute(&mut *tx_b)
    .await;
    assert!(
        cross_insert.is_err(),
        "Cross-tenant INSERT into refresh_tokens must be rejected by RLS WITH CHECK"
    );
}

#[tokio::test]
async fn test_verify_dummy_handles_multibyte_utf8_over_128_bytes_without_panic() {
    use identity_api::domain::services::PasswordHasherPort;
    use identity_api::infrastructure::Argon2PasswordHasher;

    let hasher = Argon2PasswordHasher::new().expect("hasher init");
    // 127 ASCII bytes + 2-byte UTF-8 char 'é' -> byte 128 lands inside a multibyte char
    let mut payload = "a".repeat(127);
    payload.push('é');
    payload.push_str("extra");

    hasher
        .verify_dummy(&payload)
        .await
        .expect("verify_dummy must never panic on multibyte UTF-8 boundaries");
    hasher
        .verify_dummy("")
        .await
        .expect("verify_dummy must handle empty password");
}

#[tokio::test]
async fn test_login_and_refresh_embed_live_tenant_features_claim_in_jwt() {
    use identity_api::domain::models::LoginOutcome;
    use identity_api::domain::services::IdentityProviderPort;

    let store = Arc::new(InMemAuthStore::default());
    let tenant_repo = Arc::new(InMemTenantRepo::default());
    let hasher = Arc::new(Argon2PasswordHasher::with_params(8 * 1024, 1, 1).unwrap());
    let key_ring = RsaKeyRing::generate_ephemeral("feat-kid").unwrap();
    let jwk_set = key_ring.jwk_set();
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));

    let mut tenant = Tenant::new(
        "only-sections".to_string(),
        "Only Sections Studio".to_string(),
        json!({
            "features": {
                "crm": true,
                "blog": false,
                "site_sections": true,
                "telemetry": false
            }
        }),
    );
    let tenant_id = tenant.id;
    tenant_repo.create(&tenant).await.unwrap();
    store.add_tenant(tenant_id, "only-sections", "Only Sections Studio");

    let pwd_hash = hasher.hash_password("SuperPass123!").await.unwrap();
    let user = TenantUser::new(
        tenant_id,
        Uuid::new_v4(),
        "owner@onlysections.cl".to_string(),
        "Owner".to_string(),
        vec!["tenant:admin".to_string()],
        false,
    );
    store.add_user(user.clone(), pwd_hash);

    let idp = Arc::new(NativeIdentityProvider::new(
        store.clone(),
        store.clone(),
        store.clone(),
        tenant_repo.clone(),
        hasher,
        issuer,
        Arc::new(InMemoryAuthRateLimiter::default()),
    ));

    let validator =
        JwksJwtValidator::with_static_jwks(JwksConfig::new("", DEFAULT_JWT_ISSUER), jwk_set)
            .unwrap();

    // 1. Login issues JWT with site_sections=true, blog=false, telemetry=false
    let outcome = idp
        .authenticate(
            "owner@onlysections.cl",
            "SuperPass123!",
            Some("only-sections"),
            &ClientMeta::default(),
        )
        .await
        .unwrap();

    let LoginOutcome::Authenticated(tokens) = outcome else {
        panic!("expected authenticated outcome");
    };
    let validated = validator
        .validate_token(&tokens.access_token)
        .await
        .unwrap();
    let feats = validated
        .enabled_features
        .expect("JWT must contain features claim");
    assert!(feats.contains("site_sections"));
    assert!(feats.contains("crm"));
    assert!(!feats.contains("blog"));
    assert!(!feats.contains("telemetry"));

    // 2. Super admin enables `blog: true` and disables `site_sections: false` -> refresh reflects live DB state
    tenant.config = json!({
        "features": {
            "crm": true,
            "blog": true,
            "site_sections": false
        }
    });
    tenant_repo.update(&tenant).await.unwrap();

    let refreshed = idp
        .refresh(&tokens.refresh_token, &ClientMeta::default())
        .await
        .unwrap();
    let validated_refreshed = validator
        .validate_token(&refreshed.access_token)
        .await
        .unwrap();
    let refreshed_feats = validated_refreshed
        .enabled_features
        .expect("refreshed JWT must contain features claim");
    assert!(refreshed_feats.contains("blog"));
    assert!(!refreshed_feats.contains("site_sections"));
}

#[tokio::test]
async fn test_suspended_tenant_allows_tenant_admin_blocks_staff_and_refreshes_to_active() {
    use base64::Engine;
    use identity_api::domain::models::{AuthError, LoginOutcome};
    use identity_api::domain::services::IdentityProviderPort;

    let store = Arc::new(InMemAuthStore::default());
    let tenant_repo = Arc::new(InMemTenantRepo::default());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-susp").unwrap();
    let hasher = Arc::new(Argon2PasswordHasher::new().unwrap());
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));
    let limiter = Arc::new(InMemoryAuthRateLimiter::new(RateLimiterConfig::default()));

    let mut suspended_tenant = Tenant::new(
        "barberia-mora".to_string(),
        "Barbería Mora".to_string(),
        serde_json::json!({}),
    );
    suspended_tenant.status = "SUSPENDED".to_string();
    suspended_tenant.suspension_reasons = vec!["BILLING".to_string()];
    let tid = suspended_tenant.id;
    tenant_repo.create(&suspended_tenant).await.unwrap();
    store.add_tenant(tid, "barberia-mora", "Barbería Mora");

    let pwd_hash = hasher.hash_password("SecurePass123!").await.unwrap();
    let admin_user = TenantUser::new(
        tid,
        Uuid::new_v4(),
        "admin@mora.cl".to_string(),
        "Admin Mora".to_string(),
        vec!["tenant:admin".to_string()],
        true,
    );
    let staff_user = TenantUser::new(
        tid,
        Uuid::new_v4(),
        "staff@mora.cl".to_string(),
        "Staff Mora".to_string(),
        vec!["tenant:member".to_string(), "crm:read".to_string()],
        true,
    );
    store.add_user(admin_user, pwd_hash.clone());
    store.add_user(staff_user, pwd_hash);

    let idp = NativeIdentityProvider::new(
        store.clone(),
        store.clone(),
        store.clone(),
        tenant_repo.clone(),
        hasher,
        issuer,
        limiter,
    );

    // 1. staff in SUSPENDED tenant must be rejected with InvalidCredentials
    let staff_res = idp
        .authenticate(
            "staff@mora.cl",
            "SecurePass123!",
            Some("barberia-mora"),
            &ClientMeta::default(),
        )
        .await;
    assert!(matches!(staff_res, Err(AuthError::InvalidCredentials)));

    // 2. tenant:admin in SUSPENDED tenant succeeds and receives tenant_status = "SUSPENDED" in user & JWT
    let admin_res = idp
        .authenticate(
            "admin@mora.cl",
            "SecurePass123!",
            Some("barberia-mora"),
            &ClientMeta::default(),
        )
        .await
        .unwrap();
    let tokens = match admin_res {
        LoginOutcome::Authenticated(t) => t,
        _ => panic!("Expected Authenticated outcome for tenant:admin"),
    };
    assert_eq!(tokens.user.tenant_status, "SUSPENDED");
    assert_eq!(tokens.user.suspension_reasons, vec!["BILLING".to_string()]);
    let jwt_parts: Vec<&str> = tokens.access_token.split('.').collect();
    assert_eq!(jwt_parts.len(), 3);
    let payload_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(jwt_parts[1])
        .unwrap();
    let claims: serde_json::Value = serde_json::from_slice(&payload_bytes).unwrap();
    assert_eq!(claims["tenant_status"], "SUSPENDED");
    assert_eq!(claims["suspension_reasons"], serde_json::json!(["BILLING"]));

    // 3. After tenant is reactivated to ACTIVE, refresh returns fresh tenant_status = "ACTIVE" and empty reasons
    suspended_tenant.status = "ACTIVE".to_string();
    suspended_tenant.suspension_reasons.clear();
    tenant_repo.update(&suspended_tenant).await.unwrap();
    let refreshed = idp
        .refresh(&tokens.refresh_token, &ClientMeta::default())
        .await
        .unwrap();
    assert_eq!(refreshed.user.tenant_status, "ACTIVE");
    assert!(refreshed.user.suspension_reasons.is_empty());
}

#[tokio::test]
async fn test_get_my_tenant_status_endpoint_and_patch_idempotency() {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use identity_api::domain::models::TenantSiteStatus;
    use identity_api::domain::repositories::TenantListFilter;
    use identity_api::presentation::{create_router, AppState};
    use ikeda_core::tenant::{hash_api_key, ApiKeyValidator, AuthenticatedKey, HEADER_API_KEY};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    struct StatusAwareTenantRepo {
        tenants: std::sync::Mutex<std::collections::HashMap<Uuid, Tenant>>,
        key_owners: std::sync::Mutex<std::collections::HashMap<String, (Uuid, bool)>>,
    }

    impl StatusAwareTenantRepo {
        fn new() -> Self {
            Self {
                tenants: std::sync::Mutex::new(std::collections::HashMap::new()),
                key_owners: std::sync::Mutex::new(std::collections::HashMap::new()),
            }
        }

        fn register_key(&self, raw_key: &str, tenant_id: Uuid, active: bool) {
            self.key_owners
                .lock()
                .unwrap()
                .insert(hash_api_key(raw_key), (tenant_id, active));
        }
    }

    #[async_trait]
    impl TenantRepository for StatusAwareTenantRepo {
        async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
            self.tenants
                .lock()
                .unwrap()
                .insert(tenant.id, tenant.clone());
            Ok(tenant.clone())
        }

        async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError> {
            Ok(self.tenants.lock().unwrap().get(&id).cloned())
        }

        async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError> {
            Ok(self
                .tenants
                .lock()
                .unwrap()
                .values()
                .find(|t| t.slug == slug)
                .cloned())
        }

        async fn list(&self, _filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError> {
            let list: Vec<Tenant> = self.tenants.lock().unwrap().values().cloned().collect();
            let count = list.len() as u64;
            Ok((list, count))
        }

        async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
            self.tenants
                .lock()
                .unwrap()
                .insert(tenant.id, tenant.clone());
            Ok(tenant.clone())
        }

        async fn soft_delete(&self, id: Uuid) -> Result<bool, AppError> {
            Ok(self.tenants.lock().unwrap().remove(&id).is_some())
        }

        async fn resolve_status_by_api_key_hash(
            &self,
            key_hash: &str,
        ) -> Result<Option<TenantSiteStatus>, AppError> {
            let Some((tid, is_active_key)) = self.key_owners.lock().unwrap().get(key_hash).copied()
            else {
                return Ok(None);
            };
            if !is_active_key {
                return Ok(None);
            }
            let guard = self.tenants.lock().unwrap();
            let Some(tenant) = guard.get(&tid) else {
                return Ok(None);
            };
            if tenant.deleted_at.is_some()
                || (!tenant.status.eq_ignore_ascii_case("ACTIVE")
                    && !tenant.status.eq_ignore_ascii_case("SUSPENDED"))
            {
                return Ok(None);
            }
            Ok(Some(TenantSiteStatus::from_status_and_reasons(
                tenant.status.clone(),
                tenant.suspension_reasons.clone(),
            )))
        }
    }

    struct CountingApiKeyValidator {
        admin_tenant_id: Uuid,
        admin_key_hash: String,
        invalidations: AtomicUsize,
    }

    #[async_trait]
    impl ApiKeyValidator for CountingApiKeyValidator {
        async fn validate_key_hash(
            &self,
            key_hash: &str,
        ) -> Result<Option<AuthenticatedKey>, AppError> {
            if key_hash == self.admin_key_hash {
                return Ok(Some(AuthenticatedKey {
                    tenant_id: self.admin_tenant_id,
                    scopes: vec!["platform:admin".to_string()],
                    enabled_features: None,
                }));
            }
            Ok(None)
        }

        async fn invalidate_tenant(&self, _tenant_id: Uuid) {
            self.invalidations.fetch_add(1, Ordering::SeqCst);
        }
    }

    let store = Arc::new(InMemAuthStore::default());
    let tenant_repo = Arc::new(StatusAwareTenantRepo::new());
    let key_ring = RsaKeyRing::generate_ephemeral("kid-status").unwrap();
    let hasher = Arc::new(Argon2PasswordHasher::new().unwrap());
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));
    let limiter = Arc::new(InMemoryAuthRateLimiter::new(RateLimiterConfig::default()));

    let admin_tenant = Tenant::new(
        "platform".to_string(),
        "Platform".to_string(),
        serde_json::json!({}),
    );
    let tenant_a = Tenant::new(
        "tenant-a".to_string(),
        "Tenant A".to_string(),
        serde_json::json!({}),
    );
    let mut tenant_b = Tenant::new(
        "tenant-b".to_string(),
        "Tenant B".to_string(),
        serde_json::json!({}),
    );
    tenant_b.status = "SUSPENDED".to_string();
    tenant_b.suspension_reasons = vec!["BILLING".to_string(), "ADMIN".to_string()];

    tenant_repo.create(&admin_tenant).await.unwrap();
    tenant_repo.create(&tenant_a).await.unwrap();
    tenant_repo.create(&tenant_b).await.unwrap();

    let key_a = "ik_live_tenant_a_active";
    let key_b = "ik_live_tenant_b_suspended";
    let key_revoked = "ik_live_revoked_key";
    let admin_key = "ik_live_platform_admin_key";

    tenant_repo.register_key(key_a, tenant_a.id, true);
    tenant_repo.register_key(key_b, tenant_b.id, true);
    tenant_repo.register_key(key_revoked, tenant_a.id, false);

    let validator = Arc::new(CountingApiKeyValidator {
        admin_tenant_id: admin_tenant.id,
        admin_key_hash: hash_api_key(admin_key),
        invalidations: AtomicUsize::new(0),
    });

    let idp = Arc::new(NativeIdentityProvider::new(
        store.clone(),
        store.clone(),
        store.clone(),
        tenant_repo.clone(),
        hasher,
        issuer,
        limiter,
    ));

    let state = AppState::new(
        tenant_repo.clone(),
        store.clone(),
        Arc::new(InMemApiKeyRepo),
        idp,
        validator.clone(),
    );
    let app = create_router(state);

    // 1. Active tenant key -> 200 ACTIVE with empty reasons & null primary_reason
    let res_a = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/tenants/me/status")
                .header(HEADER_API_KEY, key_a)
                .body(Body::empty())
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
    assert_eq!(body_a["data"]["status"], "ACTIVE");
    assert_eq!(body_a["data"]["reasons"], serde_json::json!([]));
    assert!(body_a["data"]["primary_reason"].is_null());

    // 2. Suspended tenant B key -> 200 SUSPENDED with reasons & primary_reason=ADMIN (strictly tenant B)
    let res_b = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/tenants/me/status")
                .header(HEADER_API_KEY, key_b)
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
    assert_eq!(body_b["data"]["status"], "SUSPENDED");
    assert_eq!(
        body_b["data"]["reasons"],
        serde_json::json!(["BILLING", "ADMIN"])
    );
    assert_eq!(body_b["data"]["primary_reason"], "ADMIN");

    // 3. Revoked key or missing key -> 401 Unauthorized
    for maybe_key in [Some(key_revoked), Some("ik_live_unknown"), None] {
        let mut req = Request::builder().uri("/v1/tenants/me/status");
        if let Some(k) = maybe_key {
            req = req.header(HEADER_API_KEY, k);
        }
        let res = app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }

    // 4. PATCH /v1/tenants/{id} idempotent no-op guard:
    //    Applying add_suspension_reason="BILLING" twice to tenant_a invalidates cache ONLY once.
    let patch_body = serde_json::json!({ "add_suspension_reason": "BILLING" }).to_string();
    for _ in 0..2 {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/v1/tenants/{}", tenant_a.id))
                    .header("Content-Type", "application/json")
                    .header(HEADER_API_KEY, admin_key)
                    .body(Body::from(patch_body.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
    assert_eq!(
        validator.invalidations.load(Ordering::SeqCst),
        1,
        "Second identical add_suspension_reason PATCH must be a no-op without extra invalidations"
    );
}

struct InMemResetTokenRow {
    tenant_id: Uuid,
    user_id: Uuid,
    token_hash: String,
    expires_at: chrono::DateTime<chrono::Utc>,
    used: bool,
}

#[derive(Default)]
struct InMemPasswordResetStore {
    candidates: Mutex<Vec<identity_api::domain::models::PasswordResetCandidate>>,
    tokens: Mutex<Vec<InMemResetTokenRow>>,
    revoked_users: Mutex<Vec<(Uuid, Uuid)>>,
}

#[async_trait::async_trait]
impl identity_api::domain::repositories::PasswordResetTokenRepository for InMemPasswordResetStore {
    async fn find_reset_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<identity_api::domain::models::PasswordResetCandidate>, AppError> {
        let guard = self.candidates.lock().unwrap();
        Ok(guard
            .iter()
            .filter(|c| c.email.eq_ignore_ascii_case(email))
            .filter(|c| {
                tenant_slug
                    .map(|s| c.tenant_slug.eq_ignore_ascii_case(s))
                    .unwrap_or(true)
            })
            .cloned()
            .collect())
    }

    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError> {
        let guard = self.tokens.lock().unwrap();
        Ok(guard
            .iter()
            .find(|row| row.token_hash == token_hash)
            .map(|row| row.tenant_id))
    }

    async fn create_token(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        token_hash: &str,
        expires_at: chrono::DateTime<chrono::Utc>,
    ) -> Result<Uuid, AppError> {
        let mut guard = self.tokens.lock().unwrap();
        for row in guard.iter_mut() {
            if row.tenant_id == tenant_id && row.user_id == user_id && !row.used {
                row.used = true;
            }
        }
        guard.push(InMemResetTokenRow {
            tenant_id,
            user_id,
            token_hash: token_hash.to_string(),
            expires_at,
            used: false,
        });
        Ok(Uuid::new_v4())
    }

    async fn consume_and_reset_password(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
        _new_password_hash: &str,
    ) -> Result<identity_api::domain::repositories::ConsumePasswordResetOutcome, AppError> {
        let mut guard = self.tokens.lock().unwrap();
        let Some(row) = guard
            .iter_mut()
            .find(|row| row.tenant_id == tenant_id && row.token_hash == token_hash)
        else {
            return Ok(
                identity_api::domain::repositories::ConsumePasswordResetOutcome::InvalidOrExpired,
            );
        };
        if row.used || row.expires_at <= chrono::Utc::now() {
            return Ok(
                identity_api::domain::repositories::ConsumePasswordResetOutcome::InvalidOrExpired,
            );
        }
        row.used = true;
        let user_id = row.user_id;
        self.revoked_users
            .lock()
            .unwrap()
            .push((tenant_id, user_id));
        Ok(
            identity_api::domain::repositories::ConsumePasswordResetOutcome::ResetCompleted {
                user_id,
            },
        )
    }
}

struct MultiScopeApiKeyValidator {
    keys: Mutex<std::collections::HashMap<String, (Uuid, Vec<String>)>>,
}

#[async_trait::async_trait]
impl ApiKeyValidator for MultiScopeApiKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<ikeda_core::prelude::AuthenticatedKey>, AppError> {
        let guard = self.keys.lock().unwrap();
        Ok(guard
            .get(key_hash)
            .map(|(tid, scopes)| ikeda_core::prelude::AuthenticatedKey {
                tenant_id: *tid,
                scopes: scopes.clone(),
                enabled_features: None,
            }))
    }
}

#[tokio::test]
async fn test_password_reset_http_authz_single_use_and_rate_limit() {
    let store = Arc::new(InMemAuthStore::default());
    let reset_store = Arc::new(InMemPasswordResetStore::default());
    let tenant_repo = Arc::new(InMemTenantRepo::default());
    let hasher = Arc::new(Argon2PasswordHasher::with_params(8 * 1024, 1, 1).unwrap());
    let key_ring = RsaKeyRing::generate_ephemeral("reset-http-kid").unwrap();
    let issuer = Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default()));
    let limiter = Arc::new(InMemoryAuthRateLimiter::new(RateLimiterConfig {
        ip_max_attempts: 3,
        ip_window: std::time::Duration::from_secs(60),
        email_max_failures: 3,
        email_window: std::time::Duration::from_secs(60),
    }));

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let user_a = Uuid::new_v4();
    let user_b = Uuid::new_v4();
    {
        let mut cands = reset_store.candidates.lock().unwrap();
        cands.push(identity_api::domain::models::PasswordResetCandidate {
            user_id: user_a,
            tenant_id: tenant_a,
            tenant_slug: "negocio-a".to_string(),
            tenant_name: "Negocio A".to_string(),
            email: "shared@example.com".to_string(),
            full_name: "Usuario Compartido".to_string(),
        });
        cands.push(identity_api::domain::models::PasswordResetCandidate {
            user_id: user_b,
            tenant_id: tenant_b,
            tenant_slug: "negocio-b".to_string(),
            tenant_name: "Negocio B".to_string(),
            email: "shared@example.com".to_string(),
            full_name: "Usuario Compartido".to_string(),
        });
    }

    let admin_key = "ik_live_platform_admin_reset";
    let tenant_key = "ik_live_tenant_admin_reset";
    let mut keys_map = std::collections::HashMap::new();
    keys_map.insert(
        ikeda_core::tenant::hash_api_key(admin_key),
        (tenant_a, vec!["platform:admin".to_string()]),
    );
    keys_map.insert(
        ikeda_core::tenant::hash_api_key(tenant_key),
        (tenant_a, vec!["tenant:admin".to_string()]),
    );
    let validator = Arc::new(MultiScopeApiKeyValidator {
        keys: Mutex::new(keys_map),
    });

    let idp = Arc::new(
        NativeIdentityProvider::new(
            store.clone(),
            store.clone(),
            store.clone(),
            tenant_repo.clone(),
            hasher,
            issuer,
            limiter,
        )
        .with_password_reset_repo(reset_store.clone()),
    );

    let state = AppState::new(
        tenant_repo,
        store,
        Arc::new(InMemApiKeyRepo),
        idp,
        validator,
    )
    .with_trust_forwarded_for(true);
    let app = create_router(state);

    // 1. Unauthenticated caller -> 401
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/password-reset/request")
                .header("Content-Type", "application/json")
                .body(Body::from(r#"{"email":"shared@example.com"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // 2. Non-platform:admin caller -> 403
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/password-reset/request")
                .header("Content-Type", "application/json")
                .header("x-api-key", tenant_key)
                .body(Body::from(r#"{"email":"shared@example.com"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);

    // 3. Trusted platform:admin caller -> 200 with 2 independent tenant tokens
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/password-reset/request")
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", "203.0.113.10")
                .header("x-api-key", admin_key)
                .body(Body::from(r#"{"email":"shared@example.com"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let tokens = body["data"]["tokens"].as_array().unwrap();
    assert_eq!(tokens.len(), 2);
    let raw_token_a = tokens[0]["reset_token"].as_str().unwrap().to_string();
    let raw_token_b = tokens[1]["reset_token"].as_str().unwrap().to_string();
    assert_ne!(raw_token_a, raw_token_b);

    // 4. Short password rejected with 400
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/reset-password")
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", "203.0.113.20")
                .body(Body::from(
                    serde_json::json!({ "token": raw_token_a, "new_password": "short" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // 5. Valid reset -> 200 OK
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/reset-password")
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", "203.0.113.20")
                .body(Body::from(
                    serde_json::json!({ "token": raw_token_a, "new_password": "NewSecurePassword123!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 6. Single-use replay -> 401 Unauthorized
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/reset-password")
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", "203.0.113.20")
                .body(Body::from(
                    serde_json::json!({ "token": raw_token_a, "new_password": "AnotherPassword123!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // 7. Rate limiting after repeated invalid attempts from same forwarded IP -> 429
    for _ in 0..2 {
        let _ = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/auth/reset-password")
                    .header("Content-Type", "application/json")
                    .header("X-Forwarded-For", "203.0.113.20")
                    .body(Body::from(
                        serde_json::json!({ "token": "invalid-tok", "new_password": "AnotherPassword123!" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
    }
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/auth/reset-password")
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", "203.0.113.20")
                .body(Body::from(
                    serde_json::json!({ "token": "invalid-tok", "new_password": "AnotherPassword123!" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn test_password_reset_tokens_rls_expiration_and_session_revocation_on_postgres() {
    use identity_api::domain::models::{AuthError, LoginOutcome};
    use identity_api::domain::repositories::PasswordResetTokenRepository as _;
    use identity_api::domain::services::IdentityProviderPort as _;

    let db_url = std::env::var("IDENTITY_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/identity_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(_) => {
            eprintln!("PostgreSQL identity_db not reachable at {db_url}. Skipping live password reset RLS test.");
            return;
        }
    };

    // Ensure the new migration is present before running live test
    let table_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'password_reset_tokens')",
    )
    .fetch_one(&pool)
    .await
    .unwrap_or(false);
    if !table_exists {
        eprintln!("password_reset_tokens table not yet migrated in local DB. Skipping live test.");
        return;
    }

    let tenant_active_a = Uuid::new_v4();
    let tenant_active_b = Uuid::new_v4();
    let tenant_suspended = Uuid::new_v4();
    let slug_a = format!("pr-a-{}", Uuid::new_v4().simple());
    let slug_b = format!("pr-b-{}", Uuid::new_v4().simple());
    let slug_s = format!("pr-s-{}", Uuid::new_v4().simple());

    for (tid, slug, status) in [
        (tenant_active_a, &slug_a, "ACTIVE"),
        (tenant_active_b, &slug_b, "ACTIVE"),
        (tenant_suspended, &slug_s, "SUSPENDED"),
    ] {
        sqlx::query("INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, $3, $4)")
            .bind(tid)
            .bind(slug)
            .bind(format!("Tenant {slug}"))
            .bind(status)
            .execute(&pool)
            .await
            .expect("insert tenant");
    }

    let tenant_repo = Arc::new(SqlxTenantRepository::new(pool.clone()));
    let user_repo = Arc::new(SqlxTenantUserRepository::new(pool.clone()));
    let cred_repo = Arc::new(SqlxCredentialRepository::new(pool.clone()));
    let refresh_repo = Arc::new(SqlxRefreshTokenRepository::new(pool.clone()));
    let reset_repo =
        Arc::new(identity_api::infrastructure::SqlxPasswordResetTokenRepository::new(pool.clone()));
    let hasher = Arc::new(Argon2PasswordHasher::with_params(8 * 1024, 1, 1).unwrap());
    let key_ring = RsaKeyRing::generate_ephemeral("rls-pr-kid").unwrap();
    let idp = Arc::new(
        NativeIdentityProvider::new(
            cred_repo,
            refresh_repo,
            user_repo.clone(),
            tenant_repo,
            hasher.clone(),
            Arc::new(Rs256TokenIssuer::new(key_ring, JwtIssuerConfig::default())),
            Arc::new(InMemoryAuthRateLimiter::default()),
        )
        .with_password_reset_repo(reset_repo.clone()),
    );

    let shared_email = format!("reset-{}@test.dev", Uuid::new_v4().simple());
    let old_hash = hasher.hash_password("OldPass123!").await.unwrap();
    let mut user_b_id = Uuid::nil();

    for tid in [tenant_active_a, tenant_active_b, tenant_suspended] {
        let uid = Uuid::new_v4();
        if tid == tenant_active_b {
            user_b_id = uid;
        }
        let u = TenantUser::new(
            tid,
            uid,
            shared_email.clone(),
            "Reset User".to_string(),
            vec!["tenant:admin".to_string()],
            false,
        );
        user_repo
            .create(tid, &u, Some(&old_hash))
            .await
            .expect("create user");
    }

    // Login in tenant_active_a to obtain an active refresh token
    let login_outcome = idp
        .authenticate(
            &shared_email,
            "OldPass123!",
            Some(&slug_a),
            &ClientMeta::default(),
        )
        .await
        .expect("initial login");
    let pre_reset_refresh = match login_outcome {
        LoginOutcome::Authenticated(resp) => resp.refresh_token,
        other => panic!("Expected Authenticated, got {other:?}"),
    };

    // Request password reset without tenant_slug -> only ACTIVE tenants (A and B), NOT SUSPENDED
    let req_resp = idp
        .request_password_reset(&shared_email, None, &ClientMeta::default())
        .await
        .expect("request password reset");
    assert_eq!(req_resp.tokens.len(), 2);
    assert!(req_resp
        .tokens
        .iter()
        .any(|t| t.tenant_id == tenant_active_a));
    assert!(req_resp
        .tokens
        .iter()
        .any(|t| t.tenant_id == tenant_active_b));
    assert!(!req_resp
        .tokens
        .iter()
        .any(|t| t.tenant_id == tenant_suspended));

    // RLS isolation check: without app.current_tenant, ikeda_app sees 0 rows
    let visible_without_rls: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM password_reset_tokens")
        .fetch_one(&pool)
        .await
        .expect("query without rls");
    assert_eq!(visible_without_rls, 0);

    // RLS isolation check: setting app.current_tenant = tenant_active_a sees ONLY tenant_active_a's row
    let mut tx_a = identity_api::infrastructure::begin_tenant_tx(&pool, tenant_active_a)
        .await
        .expect("begin tx A");
    let visible_in_a: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM password_reset_tokens")
        .fetch_one(&mut *tx_a)
        .await
        .expect("count in A");
    assert_eq!(visible_in_a, 1);
    tx_a.commit().await.unwrap();

    // Expired token test: insert an already-expired token for tenant_active_b and verify 401
    let expired_raw = format!("expired_token_{}", Uuid::new_v4().simple());
    let expired_hash =
        identity_api::infrastructure::native_auth::native_identity_provider::hash_refresh_token(
            &expired_raw,
        );
    reset_repo
        .create_token(
            tenant_active_b,
            user_b_id,
            &expired_hash,
            chrono::Utc::now() - chrono::Duration::minutes(5),
        )
        .await
        .expect("insert expired token");
    let exp_res = idp
        .reset_password(&expired_raw, "BrandNewPass123!", &ClientMeta::default())
        .await;
    assert!(matches!(exp_res, Err(AuthError::InvalidCredentials)));

    // Consume valid token for tenant_active_a
    let token_a = req_resp
        .tokens
        .iter()
        .find(|t| t.tenant_id == tenant_active_a)
        .unwrap()
        .reset_token
        .clone();
    idp.reset_password(&token_a, "BrandNewPass123!", &ClientMeta::default())
        .await
        .expect("reset password succeeded");

    // Single-use check: reusing token_a fails
    let replay = idp
        .reset_password(&token_a, "AnotherPass123!", &ClientMeta::default())
        .await;
    assert!(matches!(replay, Err(AuthError::InvalidCredentials)));

    // Pre-reset refresh token must be revoked
    let refresh_after = idp
        .refresh(&pre_reset_refresh, &ClientMeta::default())
        .await;
    assert!(matches!(refresh_after, Err(AuthError::InvalidCredentials)));

    // Old password login fails, new password login succeeds
    let old_login = idp
        .authenticate(
            &shared_email,
            "OldPass123!",
            Some(&slug_a),
            &ClientMeta::default(),
        )
        .await;
    assert!(matches!(old_login, Err(AuthError::InvalidCredentials)));

    let new_login = idp
        .authenticate(
            &shared_email,
            "BrandNewPass123!",
            Some(&slug_a),
            &ClientMeta::default(),
        )
        .await;
    assert!(matches!(new_login, Ok(LoginOutcome::Authenticated(_))));
}
