use super::context::{AuthSource, TenantContext};
use super::extractor::{HEADER_API_KEY, HEADER_TENANT_ID};
#[cfg(feature = "dev-auth")]
use super::extractor::{HEADER_SCOPES, HEADER_USER_ID};
use super::jwt::{JwksConfig, JwksJwtValidator, JwtValidator};
use super::validator::{hash_api_key, ApiKeyValidator, AuthenticatedKey};
use crate::error::AppError;
use async_trait::async_trait;
use axum::{
    body::Body,
    extract::FromRequestParts,
    http::{header, Request},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use jsonwebtoken::{
    encode,
    jwk::{AlgorithmParameters, CommonParameters, Jwk, JwkSet, KeyAlgorithm, RSAKeyParameters},
    Algorithm, EncodingKey, Header,
};
use rand::rngs::OsRng;
use rsa::{
    pkcs1::{EncodeRsaPrivateKey, LineEnding},
    traits::PublicKeyParts,
    RsaPrivateKey, RsaPublicKey,
};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

struct MockApiKeyValidator {
    keys: HashMap<String, AuthenticatedKey>,
}

impl MockApiKeyValidator {
    fn new() -> Self {
        Self {
            keys: HashMap::new(),
        }
    }

    fn add_key(&mut self, raw_key: &str, tenant_id: Uuid, scopes: Vec<String>) {
        let hash = hash_api_key(raw_key);
        self.keys.insert(
            hash,
            AuthenticatedKey {
                tenant_id,
                scopes,
                enabled_features: None,
            },
        );
    }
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

#[derive(Clone)]
struct TestAppState {
    validator: Arc<dyn ApiKeyValidator>,
    jwt_validator: Option<Arc<dyn JwtValidator>>,
}

impl TestAppState {
    fn new(validator: Arc<dyn ApiKeyValidator>) -> Self {
        Self {
            validator,
            jwt_validator: None,
        }
    }

    fn with_jwt(mut self, jwt_validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(jwt_validator);
        self
    }
}

impl axum::extract::FromRef<TestAppState> for Arc<dyn ApiKeyValidator> {
    fn from_ref(state: &TestAppState) -> Self {
        state.validator.clone()
    }
}

impl axum::extract::FromRef<TestAppState> for Option<Arc<dyn JwtValidator>> {
    fn from_ref(state: &TestAppState) -> Self {
        state.jwt_validator.clone()
    }
}

struct TestRsaKeyPair {
    kid: String,
    encoding_key: EncodingKey,
    jwk_set: JwkSet,
}

impl TestRsaKeyPair {
    fn generate(kid: &str) -> Self {
        let mut rng = OsRng;
        let priv_key = RsaPrivateKey::new(&mut rng, 2048).expect("failed to generate RSA key");
        let pub_key = RsaPublicKey::from(&priv_key);

        let pem = priv_key
            .to_pkcs1_pem(LineEnding::LF)
            .expect("failed to encode private key to PEM");
        let encoding_key =
            EncodingKey::from_rsa_pem(pem.as_bytes()).expect("failed to create EncodingKey");

        let n = URL_SAFE_NO_PAD.encode(pub_key.n().to_bytes_be());
        let e = URL_SAFE_NO_PAD.encode(pub_key.e().to_bytes_be());

        let jwk = Jwk {
            common: CommonParameters {
                key_id: Some(kid.to_string()),
                key_algorithm: Some(KeyAlgorithm::RS256),
                ..Default::default()
            },
            algorithm: AlgorithmParameters::RSA(RSAKeyParameters {
                key_type: Default::default(),
                n,
                e,
            }),
        };

        Self {
            kid: kid.to_string(),
            encoding_key,
            jwk_set: JwkSet { keys: vec![jwk] },
        }
    }

    fn sign(&self, claims: &serde_json::Value) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.kid.clone());
        encode(&header, claims, &self.encoding_key).expect("failed to sign JWT")
    }
}

#[test]
fn test_tenant_context_scopes() {
    let tenant_id = Uuid::new_v4();
    let ctx = TenantContext::new(tenant_id)
        .with_scopes(vec!["events:read".into(), "events:write".into()]);

    assert!(ctx.has_scope("events:read"));
    assert!(ctx.has_scope("events:write"));
    assert!(!ctx.has_scope("events:delete"));

    assert!(ctx.require_scope("events:read").is_ok());
    assert!(ctx.require_scope("events:delete").is_err());
}

#[test]
fn test_tenant_context_wildcard_scope() {
    let tenant_id = Uuid::new_v4();
    let ctx = TenantContext::new(tenant_id).with_scopes(vec!["*".into()]);

    assert!(ctx.has_scope("events:delete"));
    assert!(ctx.has_scope("admin:all"));
    assert!(ctx.require_scope("anything").is_ok());
}

#[test]
fn test_hash_api_key_deterministic() {
    let raw = "ikeda_sec_12345";
    let hash1 = hash_api_key(raw);
    let hash2 = hash_api_key(raw);
    assert_eq!(hash1, hash2);
    assert_eq!(hash1.len(), 64);
    assert!(hash1.chars().all(|c| c.is_ascii_hexdigit()));
}

#[tokio::test]
async fn test_jwks_valid_token_extracts_user_tenant_and_scopes() {
    let kp = TestRsaKeyPair::generate("test-kid-1");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer);
    let validator =
        JwksJwtValidator::with_static_jwks(config, kp.jwk_set.clone()).expect("validator init");

    let tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    let exp = (Utc::now().timestamp() + 600) as usize;

    let claims = json!({
        "iss": issuer,
        "sub": user_id.to_string(),
        "tenant_id": tenant_id.to_string(),
        "exp": exp,
        "scope": "openid profile events:read",
        "roles": ["tenant:admin", "events:read", "crm:write"]
    });

    let token = kp.sign(&claims);
    let user = validator
        .validate_token(&token)
        .await
        .expect("valid token should succeed");

    assert_eq!(user.tenant_id, tenant_id);
    assert_eq!(user.user_id, user_id);
    assert!(user.scopes.contains(&"openid".to_string()));
    assert!(user.scopes.contains(&"events:read".to_string()));
    assert!(user.scopes.contains(&"tenant:admin".to_string()));
    assert!(user.scopes.contains(&"crm:write".to_string()));
    // Deduplicated: `events:read` appears only once
    assert_eq!(
        user.scopes
            .iter()
            .filter(|s| s.as_str() == "events:read")
            .count(),
        1
    );
}

#[tokio::test]
async fn test_jwks_expired_token_returns_unauthorized() {
    let kp = TestRsaKeyPair::generate("test-kid-exp");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer);
    let validator =
        JwksJwtValidator::with_static_jwks(config, kp.jwk_set.clone()).expect("validator init");

    let claims = json!({
        "iss": issuer,
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "exp": (Utc::now().timestamp() - 300) as usize,
    });

    let token = kp.sign(&claims);
    let err = validator
        .validate_token(&token)
        .await
        .expect_err("expired token must fail");

    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[tokio::test]
async fn test_jwks_invalid_signature_returns_unauthorized() {
    let trusted_kp = TestRsaKeyPair::generate("shared-kid");
    let attacker_kp = TestRsaKeyPair::generate("shared-kid");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer);
    let validator = JwksJwtValidator::with_static_jwks(config, trusted_kp.jwk_set.clone())
        .expect("validator init");

    let claims = json!({
        "iss": issuer,
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "exp": (Utc::now().timestamp() + 600) as usize,
    });

    let forged_token = attacker_kp.sign(&claims);
    let err = validator
        .validate_token(&forged_token)
        .await
        .expect_err("forged signature must fail");

    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[tokio::test]
async fn test_jwks_missing_tenant_id_claim_returns_unauthorized() {
    let kp = TestRsaKeyPair::generate("test-kid-no-tenant");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer);
    let validator =
        JwksJwtValidator::with_static_jwks(config, kp.jwk_set.clone()).expect("validator init");

    let claims = json!({
        "iss": issuer,
        "sub": Uuid::new_v4().to_string(),
        "exp": (Utc::now().timestamp() + 600) as usize,
    });

    let token = kp.sign(&claims);
    let err = validator
        .validate_token(&token)
        .await
        .expect_err("token without tenant_id claim must fail");

    match err {
        AppError::Unauthorized(msg) => assert!(msg.contains("tenant_id")),
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[tokio::test]
async fn test_jwks_wrong_issuer_returns_unauthorized() {
    let kp = TestRsaKeyPair::generate("test-kid-iss");
    let config = JwksConfig::new("", "https://auth.ikedadev.com/realms/ikeda");
    let validator =
        JwksJwtValidator::with_static_jwks(config, kp.jwk_set.clone()).expect("validator init");

    let claims = json!({
        "iss": "https://evil.example.com/realms/other",
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "exp": (Utc::now().timestamp() + 600) as usize,
    });

    let token = kp.sign(&claims);
    let err = validator
        .validate_token(&token)
        .await
        .expect_err("wrong issuer must fail");

    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[tokio::test]
async fn test_extractor_with_valid_bearer_jwt_ignores_spoofed_tenant_header() {
    let kp = TestRsaKeyPair::generate("extractor-kid");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer);
    let jwt_validator =
        JwksJwtValidator::with_static_jwks(config, kp.jwk_set.clone()).expect("validator init");

    let state =
        TestAppState::new(Arc::new(MockApiKeyValidator::new())).with_jwt(Arc::new(jwt_validator));

    let real_tenant_id = Uuid::new_v4();
    let spoofed_tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();

    let claims = json!({
        "iss": issuer,
        "sub": user_id.to_string(),
        "tenant_id": real_tenant_id.to_string(),
        "exp": (Utc::now().timestamp() + 600) as usize,
        "roles": ["tenant:admin"]
    });
    let token = kp.sign(&claims);

    let req = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(HEADER_TENANT_ID, spoofed_tenant_id.to_string())
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let ctx = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect("extractor should succeed with valid JWT");

    assert_eq!(ctx.tenant_id, real_tenant_id);
    assert_ne!(ctx.tenant_id, spoofed_tenant_id);
    assert_eq!(ctx.user_id, Some(user_id));
    assert_eq!(ctx.auth_source, AuthSource::Jwt);
    assert!(ctx.has_scope("tenant:admin"));
}

#[tokio::test]
async fn test_extractor_with_valid_api_key_ignores_spoofed_tenant_header() {
    let mut mock = MockApiKeyValidator::new();
    let real_tenant_id = Uuid::new_v4();
    let spoofed_tenant_id = Uuid::new_v4();
    let raw_key = "ikeda_live_valid_key_999";

    mock.add_key(raw_key, real_tenant_id, vec!["events:write".into()]);
    let state = TestAppState::new(Arc::new(mock));

    let req = Request::builder()
        .header(HEADER_API_KEY, raw_key)
        .header(HEADER_TENANT_ID, spoofed_tenant_id.to_string())
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let ctx = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect("extractor should succeed with valid api key");

    // Real tenant MUST be resolved, spoofed header MUST be ignored
    assert_eq!(ctx.tenant_id, real_tenant_id);
    assert_ne!(ctx.tenant_id, spoofed_tenant_id);
    assert_eq!(ctx.auth_source, AuthSource::ApiKey);
    assert_eq!(ctx.scopes, vec!["events:write"]);
}

#[tokio::test]
async fn test_extractor_with_invalid_api_key_returns_unauthorized() {
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new()));

    let req = Request::builder()
        .header(HEADER_API_KEY, "invalid_or_revoked_key")
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("should reject invalid api key");

    match err {
        AppError::Unauthorized(msg) => {
            assert!(msg.contains("Invalid or expired API key"));
        }
        other => panic!("expected Unauthorized error, got {other:?}"),
    }
}

#[tokio::test]
async fn test_extractor_without_credentials_returns_unauthorized() {
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new()));

    let req = Request::builder()
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("should reject request with no credentials");

    match err {
        AppError::Unauthorized(_) => {}
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[tokio::test]
async fn test_extractor_bearer_returns_unauthorized_when_jwt_validator_not_configured() {
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new()));

    let req = Request::builder()
        .header(header::AUTHORIZATION, "Bearer some.jwt.token")
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("should reject bearer token when jwt validator is None");

    match err {
        AppError::Unauthorized(msg) => {
            assert!(msg.contains("JWT/JWKS is not configured"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[cfg(not(feature = "dev-auth"))]
#[tokio::test]
async fn test_extractor_without_dev_auth_ignores_plain_tenant_header() {
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new()));

    let req = Request::builder()
        .header(HEADER_TENANT_ID, Uuid::new_v4().to_string())
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("without dev-auth, X-Tenant-Id without API key must fail");

    match err {
        AppError::Unauthorized(msg) => {
            assert!(msg.contains("Missing or invalid authentication credentials"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[cfg(feature = "dev-auth")]
#[tokio::test]
async fn test_extractor_with_dev_auth_feature_allows_dev_headers() {
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new()));
    let tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();

    let req = Request::builder()
        .header(HEADER_TENANT_ID, tenant_id.to_string())
        .header(HEADER_USER_ID, user_id.to_string())
        .header(HEADER_SCOPES, "events:read, calendars:write")
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let ctx = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect("with dev-auth enabled, dev headers should succeed");

    assert_eq!(ctx.tenant_id, tenant_id);
    assert_eq!(ctx.user_id, Some(user_id));
    assert_eq!(ctx.auth_source, AuthSource::DevHeaders);
    assert_eq!(ctx.scopes, vec!["events:read", "calendars:write"]);
}

struct CountingApiKeyValidator {
    inner: MockApiKeyValidator,
    calls: Arc<std::sync::atomic::AtomicUsize>,
}

#[async_trait]
impl ApiKeyValidator for CountingApiKeyValidator {
    async fn validate_key_hash(
        &self,
        key_hash: &str,
    ) -> Result<Option<AuthenticatedKey>, AppError> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.validate_key_hash(key_hash).await
    }
}

#[tokio::test]
async fn test_cached_api_key_validator_hits_cache_and_expires_after_ttl() {
    use super::validator::CachedApiKeyValidator;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    let mut mock = MockApiKeyValidator::new();
    let tenant_id = Uuid::new_v4();
    let raw_key = "ik_live_cached_key_001";
    let key_hash = hash_api_key(raw_key);
    mock.add_key(raw_key, tenant_id, vec!["crm:read".into()]);

    let calls = Arc::new(AtomicUsize::new(0));
    let counting = CountingApiKeyValidator {
        inner: mock,
        calls: calls.clone(),
    };
    let cached = CachedApiKeyValidator::with_ttl(counting, Duration::from_millis(50));

    // 1. First call -> cache miss, delegates to inner validator
    let first = cached
        .validate_key_hash(&key_hash)
        .await
        .expect("first lookup failed")
        .expect("expected valid key");
    assert_eq!(first.tenant_id, tenant_id);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // 2. Second call within TTL -> cache hit, inner NOT called again
    let second = cached
        .validate_key_hash(&key_hash)
        .await
        .expect("second lookup failed")
        .expect("expected cached key");
    assert_eq!(second.tenant_id, tenant_id);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // 3. Sleep past TTL -> cache expired, delegates to inner validator again
    tokio::time::sleep(Duration::from_millis(70)).await;
    let third = cached
        .validate_key_hash(&key_hash)
        .await
        .expect("third lookup failed")
        .expect("expected refreshed key");
    assert_eq!(third.tenant_id, tenant_id);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn test_cached_api_key_validator_rejects_invalid_keys_without_caching() {
    use super::validator::CachedApiKeyValidator;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    let calls = Arc::new(AtomicUsize::new(0));
    let counting = CountingApiKeyValidator {
        inner: MockApiKeyValidator::new(),
        calls: calls.clone(),
    };
    let cached = CachedApiKeyValidator::with_ttl(counting, Duration::from_secs(60));

    let bogus_hash = hash_api_key("ik_live_invalid_key");

    let res1 = cached
        .validate_key_hash(&bogus_hash)
        .await
        .expect("validation error");
    assert!(res1.is_none());
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // Invalid keys are not cached as valid; second lookup delegates again and returns None
    let res2 = cached
        .validate_key_hash(&bogus_hash)
        .await
        .expect("validation error");
    assert!(res2.is_none());
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn test_extractor_rejects_conflicting_api_key_and_bearer_headers() {
    let mut mock = MockApiKeyValidator::new();
    let tenant_id = Uuid::new_v4();
    let raw_key = "ik_live_conflict_test";
    mock.add_key(raw_key, tenant_id, vec!["*".to_string()]);
    let state = TestAppState::new(Arc::new(mock));

    let req = Request::builder()
        .header(HEADER_API_KEY, raw_key)
        .header(header::AUTHORIZATION, "Bearer some.jwt.token")
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("must reject conflicting X-Api-Key and Authorization headers");

    match err {
        AppError::BadRequest(msg) => {
            assert!(msg.contains("Conflicting authentication credentials"));
        }
        other => panic!("expected BadRequest, got {other:?}"),
    }
}

#[tokio::test]
async fn test_extractor_rejects_nil_tenant_id_from_api_key() {
    let mut mock = MockApiKeyValidator::new();
    let raw_key = "ik_live_nil_tenant";
    mock.add_key(raw_key, Uuid::nil(), vec!["*".to_string()]);
    let state = TestAppState::new(Arc::new(mock));

    let req = Request::builder()
        .header(HEADER_API_KEY, raw_key)
        .body(Body::empty())
        .expect("request build failed");

    let (mut parts, _) = req.into_parts();
    let err = TenantContext::from_request_parts(&mut parts, &state)
        .await
        .expect_err("must reject API key bound to nil tenant_id");

    match err {
        AppError::Unauthorized(msg) => {
            assert!(msg.contains("nil tenant ID"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[tokio::test]
async fn test_jwt_validator_rejects_nil_tenant_id() {
    let keypair = TestRsaKeyPair::generate("nil-tenant-kid");
    let config = JwksConfig::new("", "https://auth.ikedadev.com/realms/ikeda");
    let validator = JwksJwtValidator::with_static_jwks(config, keypair.jwk_set.clone())
        .expect("validator init failed");

    let token = keypair.sign(&json!({
        "iss": "https://auth.ikedadev.com/realms/ikeda",
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::nil().to_string(),
        "exp": (Utc::now() + chrono::Duration::minutes(10)).timestamp(),
    }));

    let err = validator
        .validate_token(&token)
        .await
        .expect_err("must reject JWT with nil tenant_id");

    match err {
        AppError::Unauthorized(msg) => {
            assert!(msg.contains("nil UUID"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }
}

#[tokio::test]
async fn test_jwt_validator_rejects_wrong_audience_when_configured() {
    let keypair = TestRsaKeyPair::generate("aud-test-kid");
    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new("", issuer).with_audience("ikeda-apis");
    let validator = JwksJwtValidator::with_static_jwks(config, keypair.jwk_set.clone())
        .expect("validator init failed");

    let token = keypair.sign(&json!({
        "iss": issuer,
        "aud": "other-client",
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "exp": (Utc::now() + chrono::Duration::minutes(10)).timestamp(),
    }));

    let err = validator
        .validate_token(&token)
        .await
        .expect_err("must reject JWT with mismatched audience");

    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[tokio::test]
async fn test_jwks_unknown_kid_respects_refresh_cooldown() {
    use axum::{routing::get, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    let keypair = TestRsaKeyPair::generate("real-kid-1");
    let jwks_json = serde_json::to_string(&keypair.jwk_set).expect("serialize jwks");
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_handler = hits.clone();

    let app = Router::new().route(
        "/certs",
        get(move || {
            let body = jwks_json.clone();
            let counter = hits_handler.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                (
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    body,
                )
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock jwks listener");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let issuer = "https://auth.ikedadev.com/realms/ikeda";
    let config = JwksConfig::new(format!("http://{addr}/certs"), issuer)
        .with_refresh_cooldown(Duration::from_secs(10));
    let validator = JwksJwtValidator::new(config).expect("validator init failed");

    // Send 15 rapid tokens with distinct unknown `kid`s
    for i in 0..15 {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(format!("unknown-kid-{i}"));
        let token = encode(
            &header,
            &json!({
                "iss": issuer,
                "sub": Uuid::new_v4().to_string(),
                "tenant_id": Uuid::new_v4().to_string(),
                "exp": (Utc::now() + chrono::Duration::minutes(10)).timestamp(),
            }),
            &keypair.encoding_key,
        )
        .expect("sign token");

        let err = validator
            .validate_token(&token)
            .await
            .expect_err("unknown kid must be rejected");
        assert!(matches!(err, AppError::Unauthorized(_)));
    }

    // First unknown kid triggered initial fetch; subsequent 14 must be suppressed by cooldown
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    server.abort();
}

#[tokio::test]
async fn test_static_jwks_never_expires_and_reads_native_roles() {
    use std::time::Duration;

    let keypair = TestRsaKeyPair::generate("static-kid-1");
    let issuer = "ikeda-identity";
    let config = JwksConfig::new("", issuer).with_cache_ttl(Duration::ZERO);
    let validator = JwksJwtValidator::with_static_jwks(config, keypair.jwk_set.clone())
        .expect("validator init failed");

    let tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    let token = keypair.sign(&json!({
        "iss": issuer,
        "sub": user_id.to_string(),
        "tenant_id": tenant_id.to_string(),
        "scope": "tenant:admin crm:write",
        "roles": ["tenant:admin", "bookings:write"],
        "exp": (Utc::now() + chrono::Duration::minutes(10)).timestamp(),
    }));

    let user = validator
        .validate_token(&token)
        .await
        .expect("static JWKS must remain valid even when cache_ttl is zero");
    assert_eq!(user.tenant_id, tenant_id);
    assert_eq!(user.user_id, user_id);
    assert!(user.scopes.contains(&"tenant:admin".to_string()));
    assert!(user.scopes.contains(&"crm:write".to_string()));
    assert!(user.scopes.contains(&"bookings:write".to_string()));
    assert_eq!(
        user.scopes
            .iter()
            .filter(|s| s.as_str() == "tenant:admin")
            .count(),
        1
    );
}

#[tokio::test]
async fn test_jwks_falls_back_to_stale_cache_when_upstream_fails() {
    use axum::{http::StatusCode, routing::get, Router};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    let keypair = TestRsaKeyPair::generate("stale-kid-1");
    let jwks_json = serde_json::to_string(&keypair.jwk_set).expect("serialize jwks");
    let fail_now = Arc::new(AtomicBool::new(false));
    let fail_handler = fail_now.clone();

    let app = Router::new().route(
        "/jwks.json",
        get(move || {
            let body = jwks_json.clone();
            let flag = fail_handler.clone();
            async move {
                if flag.load(Ordering::SeqCst) {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        String::new(),
                    )
                } else {
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        body,
                    )
                }
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock jwks listener");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let issuer = "ikeda-identity";
    let config = JwksConfig::new(format!("http://{addr}/jwks.json"), issuer)
        .with_cache_ttl(Duration::from_millis(30));
    let validator = JwksJwtValidator::new(config).expect("validator init failed");

    let token = keypair.sign(&json!({
        "iss": issuer,
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "roles": ["tenant:admin"],
        "exp": (Utc::now() + chrono::Duration::minutes(10)).timestamp(),
    }));

    // Initial fetch succeeds and populates cache
    validator
        .validate_token(&token)
        .await
        .expect("initial validation must succeed");

    // Flip upstream to 503 and let cache TTL expire
    fail_now.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(50)).await;

    // Must fall back to stale cached key instead of failing with 401
    validator
        .validate_token(&token)
        .await
        .expect("must fall back to stale cached JWK when upstream returns 503");

    server.abort();
}

#[test]
fn test_filter_condition_is_null_deserializes_without_value_field() {
    use crate::criteria::{FilterCondition, FilterOperator};

    let cond: FilterCondition =
        serde_json::from_str(r#"{"field":"deleted_at","operator":"isNull"}"#)
            .expect("isNull condition without value field must deserialize");
    assert_eq!(cond.field, "deleted_at");
    assert_eq!(cond.operator, FilterOperator::IsNull);
    assert_eq!(cond.value, serde_json::Value::Null);
}

#[test]
fn test_router_options_swagger_ui_redirect_url() {
    use crate::RouterOptions;

    assert_eq!(
        RouterOptions::standalone().swagger_ui_redirect_url(),
        "/swagger-ui/"
    );
    assert_eq!(
        RouterOptions::nested("/crm").swagger_ui_redirect_url(),
        "/crm/swagger-ui/"
    );
    assert_eq!(
        RouterOptions::nested("/crm/").swagger_ui_redirect_url(),
        "/crm/swagger-ui/"
    );
}

#[test]
fn test_resolve_enabled_features_from_json_defaults_and_legacy_content_fallback() {
    use super::context::resolve_enabled_features_from_json;

    // Empty object -> all default modules enabled (aligned with DEFAULT_TENANT_SETTINGS)
    let empty = resolve_enabled_features_from_json(&json!({}));
    assert!(empty.contains("crm"));
    assert!(empty.contains("catalog"));
    assert!(empty.contains("events"));
    assert!(empty.contains("bookings"));
    assert!(empty.contains("telemetry"));
    assert!(empty.contains("media"));
    assert!(empty.contains("blog"));
    assert!(empty.contains("site_sections"));

    // Legacy `content: false` disables both `blog` and `site_sections` when explicit keys absent
    let legacy_off = resolve_enabled_features_from_json(&json!({ "content": false }));
    assert!(!legacy_off.contains("blog"));
    assert!(!legacy_off.contains("site_sections"));
    assert!(legacy_off.contains("crm"));

    // Explicit `site_sections: true` overrides legacy `content: false`
    let split = resolve_enabled_features_from_json(&json!({
        "content": false,
        "blog": false,
        "site_sections": true,
        "gallery": true
    }));
    assert!(!split.contains("blog"));
    assert!(split.contains("site_sections"));
    assert!(split.contains("gallery"));
}

#[tokio::test]
async fn test_tenant_context_require_feature_returns_403_module_disabled() {
    use axum::body::to_bytes;
    use axum::response::IntoResponse;

    let ctx = TenantContext::new(Uuid::new_v4())
        .with_scopes(vec!["tenant:admin".to_string()])
        .with_enabled_features(["site_sections", "crm"]);

    assert!(ctx.has_feature("site_sections"));
    assert!(!ctx.has_feature("blog"));
    assert!(ctx.require_feature("site_sections").is_ok());
    assert!(ctx.require_any_feature(&["blog", "site_sections"]).is_ok());

    let err = ctx
        .require_feature("blog")
        .expect_err("blog should be disabled");
    let resp = err.into_response();
    assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
    let body_bytes = to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("read body");
    let body_json: serde_json::Value =
        serde_json::from_slice(&body_bytes).expect("valid JSON response");
    assert_eq!(body_json["success"], false);
    assert_eq!(body_json["code"], "MODULE_DISABLED");

    assert!(ctx.require_any_feature(&["blog", "gallery"]).is_err());
}

#[tokio::test]
async fn test_jwt_validator_extracts_features_claim() {
    let mut rng = OsRng;
    let private_key = RsaPrivateKey::new(&mut rng, 2048).expect("rsa keygen");
    let public_key = RsaPublicKey::from(&private_key);
    let pem = private_key
        .to_pkcs1_pem(LineEnding::LF)
        .expect("pem encode");
    let encoding_key = EncodingKey::from_rsa_pem(pem.as_bytes()).expect("encoding key");

    let n = URL_SAFE_NO_PAD.encode(public_key.n().to_bytes_be());
    let e = URL_SAFE_NO_PAD.encode(public_key.e().to_bytes_be());
    let jwk = Jwk {
        common: CommonParameters {
            key_id: Some("k1".to_string()),
            key_algorithm: Some(KeyAlgorithm::RS256),
            ..Default::default()
        },
        algorithm: AlgorithmParameters::RSA(RSAKeyParameters {
            n,
            e,
            ..Default::default()
        }),
    };
    let validator = JwksJwtValidator::with_static_jwks(
        JwksConfig::new("", "ikeda-identity"),
        JwkSet { keys: vec![jwk] },
    )
    .expect("static jwks validator");

    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("k1".to_string());
    let now = Utc::now().timestamp();
    let claims = json!({
        "iss": "ikeda-identity",
        "sub": Uuid::new_v4().to_string(),
        "tenant_id": Uuid::new_v4().to_string(),
        "roles": ["tenant:admin"],
        "features": ["crm", "site_sections"],
        "iat": now,
        "exp": now + 300
    });
    let token = encode(&header, &claims, &encoding_key).expect("encode jwt");

    let user = validator.validate_token(&token).await.expect("valid jwt");
    let feats = user.enabled_features.expect("features must be populated");
    assert!(feats.contains("crm"));
    assert!(feats.contains("site_sections"));
    assert!(!feats.contains("blog"));
}

#[tokio::test]
async fn test_require_feature_layer_enforces_once_without_double_validation() {
    use super::middleware::require_feature_layer;
    use axum::{body::to_bytes, http::StatusCode, routing::get, Router};
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    let tenant_disabled = Uuid::new_v4();
    let tenant_enabled = Uuid::new_v4();

    let mut mock = MockApiKeyValidator::new();
    mock.keys.insert(
        hash_api_key("key-disabled"),
        AuthenticatedKey {
            tenant_id: tenant_disabled,
            scopes: vec!["crm:read".to_string()],
            enabled_features: Some(HashSet::from(["catalog".to_string()])),
        },
    );
    mock.keys.insert(
        hash_api_key("key-enabled"),
        AuthenticatedKey {
            tenant_id: tenant_enabled,
            scopes: vec!["crm:read".to_string()],
            enabled_features: Some(HashSet::from(["crm".to_string()])),
        },
    );

    let calls = Arc::new(AtomicUsize::new(0));
    let counting = Arc::new(CountingApiKeyValidator {
        inner: mock,
        calls: calls.clone(),
    });
    let state = TestAppState::new(counting);

    async fn handler(ctx: TenantContext) -> String {
        ctx.tenant_id.to_string()
    }

    let protected = Router::new()
        .route("/v1/clients", get(handler))
        .layer(require_feature_layer(&state, "crm"));

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .merge(protected)
        .with_state(state);

    // 1. Exempt /health passes without auth
    let health_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health_resp.status(), StatusCode::OK);
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // 2. Disabled module returns 403 MODULE_DISABLED before reaching handler
    let denied_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/clients")
                .header(HEADER_API_KEY, "key-disabled")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied_resp.status(), StatusCode::FORBIDDEN);
    let denied_body: serde_json::Value =
        serde_json::from_slice(&to_bytes(denied_resp.into_body(), usize::MAX).await.unwrap())
            .unwrap();
    assert_eq!(denied_body["code"], "MODULE_DISABLED");
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // 3. Enabled module returns 200 and validates API key ONLY ONCE (reused via extensions)
    let ok_resp = app
        .oneshot(
            Request::builder()
                .uri("/v1/clients")
                .header(HEADER_API_KEY, "key-enabled")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), StatusCode::OK);
    assert_eq!(calls.load(Ordering::SeqCst), 2); // +1 total, NOT +2!
}

#[tokio::test]
async fn test_cached_api_key_validator_invalidate_tenant_is_isolated() {
    use super::validator::CachedApiKeyValidator;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let mut mock = MockApiKeyValidator::new();
    mock.add_key("key-a", tenant_a, vec!["crm:read".into()]);
    mock.add_key("key-b", tenant_b, vec!["crm:read".into()]);

    let calls = Arc::new(AtomicUsize::new(0));
    let cached = CachedApiKeyValidator::with_ttl(
        CountingApiKeyValidator {
            inner: mock,
            calls: calls.clone(),
        },
        Duration::from_secs(60),
    );

    let hash_a = hash_api_key("key-a");
    let hash_b = hash_api_key("key-b");

    // Populate both tenants in cache
    assert!(cached.validate_key_hash(&hash_a).await.unwrap().is_some());
    assert!(cached.validate_key_hash(&hash_b).await.unwrap().is_some());
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    // Invalidate ONLY tenant_a
    cached.invalidate_tenant(tenant_a).await;

    // tenant_b still hits cache (no inner call)
    assert!(cached.validate_key_hash(&hash_b).await.unwrap().is_some());
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    // tenant_a misses cache and re-fetches from inner validator
    assert!(cached.validate_key_hash(&hash_a).await.unwrap().is_some());
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[test]
fn test_resolve_enabled_features_gallery_is_opt_in_false_by_default() {
    use super::resolve_enabled_features_from_json;

    let empty = resolve_enabled_features_from_json(&serde_json::json!({}));
    assert!(!empty.contains("gallery"));
    assert!(empty.contains("blog"));
    assert!(empty.contains("site_sections"));

    let legacy_only = resolve_enabled_features_from_json(&serde_json::json!({ "content": true }));
    assert!(!legacy_only.contains("gallery"));
    assert!(legacy_only.contains("blog"));
    assert!(legacy_only.contains("site_sections"));

    let explicit_false =
        resolve_enabled_features_from_json(&serde_json::json!({ "gallery": false }));
    assert!(!explicit_false.contains("gallery"));

    let explicit_true = resolve_enabled_features_from_json(&serde_json::json!({ "gallery": true }));
    assert!(explicit_true.contains("gallery"));
}

#[test]
fn test_resolve_enabled_features_customer_auth_is_opt_in_false_by_default() {
    use super::resolve_enabled_features_from_json;

    let empty = resolve_enabled_features_from_json(&serde_json::json!({}));
    assert!(!empty.contains("customer_auth"));

    let explicit_false =
        resolve_enabled_features_from_json(&serde_json::json!({ "customer_auth": false }));
    assert!(!explicit_false.contains("customer_auth"));

    let explicit_true =
        resolve_enabled_features_from_json(&serde_json::json!({ "customer_auth": true }));
    assert!(explicit_true.contains("customer_auth"));
}

#[tokio::test]
async fn test_b2b_b2c_cryptographic_actor_type_isolation() {
    use super::customer::CustomerContext;

    let kp = TestRsaKeyPair::generate("kid-b2c-iso");
    let issuer = "ikeda-identity";
    let cfg = JwksConfig::new("", issuer);
    let jwt_validator: Arc<dyn JwtValidator> =
        Arc::new(JwksJwtValidator::with_static_jwks(cfg, kp.jwk_set.clone()).unwrap());
    let state = TestAppState::new(Arc::new(MockApiKeyValidator::new())).with_jwt(jwt_validator);

    let tenant_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    let customer_id = Uuid::new_v4();
    let crm_client_id = Uuid::new_v4();
    let exp = Utc::now().timestamp() + 600;

    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(kp.kid.clone());

    // 1. Customer JWT (actor_type: "customer") -> rejected with 403 by TenantContext, accepted by CustomerContext
    let customer_token = encode(
        &header,
        &json!({
            "iss": issuer,
            "sub": customer_id.to_string(),
            "tenant_id": tenant_id.to_string(),
            "actor_type": "customer",
            "crm_client_id": crm_client_id.to_string(),
            "roles": ["customer:self"],
            "scope": "customer:self",
            "features": ["customer_auth"],
            "exp": exp,
        }),
        &kp.encoding_key,
    )
    .unwrap();

    let (mut parts_b2b, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {customer_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let err = TenantContext::from_request_parts(&mut parts_b2b, &state)
        .await
        .unwrap_err();
    assert!(
        matches!(err, AppError::Forbidden(_)),
        "expected 403 Forbidden for customer JWT on TenantContext, got {err:?}"
    );

    let (mut parts_b2c, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {customer_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let customer_ctx = CustomerContext::from_request_parts(&mut parts_b2c, &state)
        .await
        .unwrap();
    assert_eq!(customer_ctx.tenant_id, tenant_id);
    assert_eq!(customer_ctx.customer_account_id, customer_id);
    assert_eq!(customer_ctx.crm_client_id, Some(crm_client_id));
    assert!(customer_ctx.require_feature("customer_auth").is_ok());
    assert!(matches!(
        customer_ctx.require_feature("billing"),
        Err(AppError::ModuleDisabled(_))
    ));

    // 2. B2B TenantUser JWT (actor_type: "tenant_user") -> accepted by TenantContext, rejected with 403 by CustomerContext
    let b2b_token = encode(
        &header,
        &json!({
            "iss": issuer,
            "sub": user_id.to_string(),
            "tenant_id": tenant_id.to_string(),
            "actor_type": "tenant_user",
            "roles": ["tenant:admin"],
            "scope": "tenant:admin",
            "features": ["crm", "customer_auth"],
            "exp": exp,
        }),
        &kp.encoding_key,
    )
    .unwrap();

    let (mut parts_b2b_ok, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {b2b_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let tenant_ctx = TenantContext::from_request_parts(&mut parts_b2b_ok, &state)
        .await
        .unwrap();
    assert_eq!(tenant_ctx.tenant_id, tenant_id);
    assert_eq!(tenant_ctx.user_id, Some(user_id));

    let (mut parts_b2c_reject, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {b2b_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let err = CustomerContext::from_request_parts(&mut parts_b2c_reject, &state)
        .await
        .unwrap_err();
    assert!(
        matches!(err, AppError::Forbidden(_)),
        "expected 403 Forbidden for tenant_user JWT on CustomerContext, got {err:?}"
    );

    // 3. Legacy B2B JWT WITHOUT actor_type -> accepted by TenantContext, rejected with 403 by CustomerContext
    let legacy_b2b_token = encode(
        &header,
        &json!({
            "iss": issuer,
            "sub": user_id.to_string(),
            "tenant_id": tenant_id.to_string(),
            "roles": ["tenant:member"],
            "features": ["crm"],
            "exp": exp,
        }),
        &kp.encoding_key,
    )
    .unwrap();

    let (mut parts_legacy_ok, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {legacy_b2b_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let legacy_ctx = TenantContext::from_request_parts(&mut parts_legacy_ok, &state)
        .await
        .unwrap();
    assert_eq!(legacy_ctx.tenant_id, tenant_id);
    assert_eq!(legacy_ctx.user_id, Some(user_id));

    let (mut parts_legacy_b2c, _) = Request::builder()
        .header(header::AUTHORIZATION, format!("Bearer {legacy_b2b_token}"))
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let err = CustomerContext::from_request_parts(&mut parts_legacy_b2c, &state)
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));

    // 4. CustomerContext rejects X-Api-Key
    let (mut parts_apikey, _) = Request::builder()
        .header(HEADER_API_KEY, "ik_live_some_key")
        .body(Body::empty())
        .unwrap()
        .into_parts();
    let err = CustomerContext::from_request_parts(&mut parts_apikey, &state)
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Unauthorized(_)));
}

#[test]
fn test_resolve_enabled_features_inventory_is_opt_in() {
    use super::context::resolve_enabled_features_from_json;

    // Empty or omitted `inventory` -> disabled by default
    let from_empty = resolve_enabled_features_from_json(&json!({}));
    assert!(!from_empty.contains("inventory"));

    // Explicitly false -> disabled
    let from_false = resolve_enabled_features_from_json(&json!({ "inventory": false }));
    assert!(!from_false.contains("inventory"));

    // Non-boolean value -> disabled (fail closed)
    let from_non_bool = resolve_enabled_features_from_json(&json!({ "inventory": "true" }));
    assert!(!from_non_bool.contains("inventory"));

    // Explicitly true -> enabled
    let from_true = resolve_enabled_features_from_json(&json!({ "inventory": true }));
    assert!(from_true.contains("inventory"));
}
