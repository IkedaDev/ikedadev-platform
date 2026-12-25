use axum::{
    body::Body,
    extract::Path,
    http::{header, Request, StatusCode},
    routing::{get, post},
    Json, Router,
};
use billing_api::infrastructure::compute_mercadopago_signature;
use billing_api::presentation::ApiDoc;
use billing_api::Config;
use chrono::{Duration, Utc};
use ikeda_core::tenant::{
    hash_api_key, CachedApiKeyValidator, SqlxApiKeyValidator, HEADER_API_KEY,
};
use ikeda_core::{RouterOptions, SharedAuth};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use utoipa::OpenApi;
use uuid::Uuid;

#[test]
fn test_billing_openapi_spec_generation() {
    let openapi = ApiDoc::openapi();
    assert_eq!(openapi.info.title, "IkedaDev Billing API");
    assert!(openapi.paths.paths.contains_key("/health"));
    assert!(openapi.paths.paths.contains_key("/v1/gateways"));
    assert!(openapi.paths.paths.contains_key("/v1/plans"));
    assert!(openapi.paths.paths.contains_key("/v1/subscriptions"));
    assert!(openapi.paths.paths.contains_key("/v1/subscriptions/search"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/subscriptions/process-due"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/subscriptions/expiring-soon"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform-subscription"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform-subscription/recurring"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform-subscriptions"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform-subscriptions/{id}/recurring"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform-subscriptions/tenant/{tenant_id}"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform/tenants/{tenant_id}/billing-webhooks"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}/test"));
    assert!(openapi.paths.paths.contains_key("/v1/billing/summary"));
    assert!(openapi.paths.paths.contains_key("/v1/invoices"));
    assert!(openapi.paths.paths.contains_key("/v1/invoices/search"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/invoices/{id}/payments"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/invoices/{id}/checkout"));
    assert!(openapi.paths.paths.contains_key("/v1/payments/{id}/refund"));
    assert!(openapi
        .paths
        .paths
        .contains_key("/v1/webhooks/gateways/{provider}"));
}

async fn send_json(
    app: &Router,
    method: &str,
    uri: &str,
    api_key: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(key) = api_key {
        builder = builder.header(HEADER_API_KEY, key);
    }
    for (k, v) in extra_headers {
        builder = builder.header(*k, *v);
    }
    let req = match body {
        Some(val) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(&val).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, json)
}

#[tokio::test]
async fn test_billing_rls_multicurrency_mercadopago_webhook_subscriptions_and_platform() {
    let db_url = std::env::var("BILLING_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://ikeda_app:ikeda_app_password@localhost:5432/billing_db?sslmode=disable"
            .to_string()
    });

    let pool = match sqlx::PgPool::connect(&db_url).await {
        Ok(p) => p,
        Err(err) => {
            if std::env::var("REQUIRE_LIVE_DB_TESTS")
                .ok()
                .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1")
            {
                panic!("REQUIRE_LIVE_DB_TESTS is enabled but PostgreSQL billing_db is unreachable at {db_url}: {err}");
            }
            eprintln!("PostgreSQL billing_db not reachable at {db_url}. Skipping live DB test.");
            return;
        }
    };

    // Enforce P0 invariant: runtime DB role MUST NOT bypass RLS
    let bypass_rls: bool =
        sqlx::query_scalar("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")
            .fetch_one(&pool)
            .await
            .expect("failed to query pg_roles for current_user");
    assert!(
        !bypass_rls,
        "Runtime DB role MUST have NOBYPASSRLS (rolbypassrls = false) for valid RLS testing"
    );

    // Start a local mock Mercado Pago HTTP server on an ephemeral port
    let last_invoice_ref: Arc<Mutex<(String, f64, String)>> =
        Arc::new(Mutex::new((String::new(), 0.0, "CLP".to_string())));
    let mock_state_pref = last_invoice_ref.clone();
    let mock_state_pay = last_invoice_ref.clone();

    let mp_mock = Router::new()
        .route(
            "/checkout/preferences",
            post(move |Json(payload): Json<Value>| {
                let st = mock_state_pref.clone();
                async move {
                    let ext_ref = payload["external_reference"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                    let amount = payload["items"][0]["unit_price"].as_f64().unwrap_or(0.0);
                    let currency = payload["items"][0]["currency_id"]
                        .as_str()
                        .unwrap_or("CLP")
                        .to_string();
                    if let Ok(mut guard) = st.lock() {
                        *guard = (ext_ref, amount, currency);
                    }
                    Json(json!({
                        "id": "pref_mock_12345",
                        "init_point": "https://www.mercadopago.cl/checkout/v1/redirect?pref_id=pref_mock_12345",
                        "sandbox_init_point": "https://sandbox.mercadopago.cl/checkout/v1/redirect?pref_id=pref_mock_12345"
                    }))
                }
            }),
        )
        .route(
            "/v1/payments/{id}",
            get(move |Path(id): Path<String>| {
                let st = mock_state_pay.clone();
                async move {
                    let (ext_ref, amount, currency) = st.lock().unwrap().clone();
                    Json(json!({
                        "id": id,
                        "status": "approved",
                        "status_detail": "accredited",
                        "transaction_amount": amount,
                        "currency_id": currency,
                        "external_reference": ext_ref,
                        "payment_type_id": "credit_card"
                    }))
                }
            }),
        );

    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    let mock_base_url = format!("http://{mock_addr}");
    tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mp_mock).await;
    });

    // Seed Tenant A (tenant:admin), Tenant B (tenant:admin), and Tenant A platform:admin key
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let key_a = format!("ik_bill_a_{}", Uuid::new_v4().simple());
    let key_b = format!("ik_bill_b_{}", Uuid::new_v4().simple());
    let key_platform_admin = format!("ik_bill_pa_{}", Uuid::new_v4().simple());

    for (tid, name, raw_key, scopes) in [
        (
            tenant_a,
            "Tenant A Billing",
            &key_a,
            vec![
                "tenant:admin",
                "billing:read",
                "billing:write",
                "billing:refund",
            ],
        ),
        (
            tenant_b,
            "Tenant B Billing",
            &key_b,
            vec!["tenant:admin", "billing:read", "billing:write"],
        ),
        (
            tenant_a,
            "Tenant A Platform Admin",
            &key_platform_admin,
            vec![
                "platform:admin",
                "tenant:admin",
                "billing:read",
                "billing:write",
            ],
        ),
    ] {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.current_tenant', $1, true)")
            .bind(tid.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            r#"
            INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, tenant_features, is_active)
            VALUES ($1, $2, $3, $4, $5, '{"billing": true}'::jsonb, true)
            "#,
        )
        .bind(tid)
        .bind(name)
        .bind(&raw_key[..16])
        .bind(hash_api_key(raw_key))
        .bind(&scopes)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    let validator = Arc::new(CachedApiKeyValidator::new(SqlxApiKeyValidator::new(
        pool.clone(),
    )));
    let auth = SharedAuth::new(validator, None);
    let mut cfg = Config::from_env();
    cfg.encryption_key = cfg
        .encryption_key
        .or_else(|| Some("test-integration-billing-encryption-key-0123456789".to_string()));
    cfg.mercadopago_api_base_url = Some(mock_base_url.clone());
    cfg.allow_insecure_http_urls = true;

    let module =
        billing_api::build_with_pool(pool.clone(), &cfg, auth, RouterOptions::standalone())
            .unwrap();
    let app = module.router;

    // 1. Configure Mercado Pago gateway for Tenant A (with secret) and verify secrets are redacted
    let webhook_secret = "mp_super_secret_key_2026";
    let (status, gw_res) = send_json(
        &app,
        "POST",
        "/v1/gateways",
        Some(&key_a),
        &[],
        Some(json!({
            "provider": "MERCADOPAGO",
            "display_name": "Mercado Pago Sandbox",
            "environment": "SANDBOX",
            "supported_currencies": ["CLP", "USD"],
            "credentials": {
                "access_token": "TEST-123456",
                "webhook_secret": webhook_secret
            },
            "is_default": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(gw_res["data"]["has_credentials"], true);
    assert_eq!(gw_res["data"]["has_webhook_secret"], true);
    assert!(gw_res["data"].get("credentials_encrypted").is_none());
    assert!(gw_res["data"].get("webhook_secret_hash").is_none());

    // RLS check: Tenant B must NOT see Tenant A's gateways
    let (status, gw_list_b) = send_json(&app, "GET", "/v1/gateways", Some(&key_b), &[], None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(gw_list_b["data"].as_array().unwrap().len(), 0);

    // 2. Multi-currency CLP & USD invoices with discount_amount_snapshot + applied_offer_id
    let offer_id = Uuid::new_v4();
    let client_id = Uuid::new_v4();
    let (status, inv_clp) = send_json(
        &app,
        "POST",
        "/v1/invoices",
        Some(&key_a),
        &[("Idempotency-Key", "idem-inv-clp-1")],
        Some(json!({
            "client_id": client_id,
            "currency": "CLP",
            "items": [{
                "description_snapshot": "Membresía Mensual Gimnasio",
                "quantity": 1,
                "unit_price_snapshot": 25700,
                "discount_amount_snapshot": 1900,
                "applied_offer_id": offer_id,
                "tax_rate_bps": 1900,
                "tax_included": true
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let inv_clp_id = inv_clp["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(inv_clp["data"]["currency"], "CLP");
    assert_eq!(inv_clp["data"]["minor_unit_decimals"], 0);
    assert_eq!(inv_clp["data"]["total_amount"], 23_800);
    assert_eq!(inv_clp["data"]["discount_total"], 1_900);
    assert_eq!(
        inv_clp["data"]["items"][0]["applied_offer_id"],
        offer_id.to_string()
    );

    // USD invoice check (2 decimals)
    let (status, inv_usd) = send_json(
        &app,
        "POST",
        "/v1/invoices",
        Some(&key_a),
        &[("Idempotency-Key", "idem-inv-usd-1")],
        Some(json!({
            "client_id": client_id,
            "currency": "USD",
            "items": [{
                "description_snapshot": "Personal Training Pack",
                "quantity": 2,
                "unit_price_snapshot": 2500,
                "discount_amount_snapshot": 500,
                "tax_rate_bps": 1000,
                "tax_included": false
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(inv_usd["data"]["currency"], "USD");
    assert_eq!(inv_usd["data"]["minor_unit_decimals"], 2);
    assert_eq!(inv_usd["data"]["total_amount"], 4_950); // (5000 - 500) + 450 tax

    // RLS check: Tenant B cannot read Tenant A's invoice
    let (status, _) = send_json(
        &app,
        "GET",
        &format!("/v1/invoices/{inv_clp_id}"),
        Some(&key_b),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Checkout CLP invoice via mock Mercado Pago
    let (status, tx_res) = send_json(
        &app,
        "POST",
        &format!("/v1/invoices/{inv_clp_id}/checkout"),
        Some(&key_a),
        &[("Idempotency-Key", "idem-chk-1")],
        Some(json!({ "provider": "MERCADOPAGO" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(tx_res["data"]["external_preference_id"], "pref_mock_12345");
    assert_eq!(tx_res["data"]["status"], "PENDING");

    // Send signed Mercado Pago webhook -> Invoice becomes PAID
    let mp_payment_id = "99887766";
    let req_id = "mp-req-001";
    let ts = "1733500001";
    let sig_v1 = compute_mercadopago_signature(webhook_secret, mp_payment_id, req_id, ts).unwrap();
    let x_sig = format!("ts={ts},v1={sig_v1}");
    let mp_event_id = format!("evt_mp_{}", Uuid::new_v4().simple());
    let webhook_payload = json!({
        "id": mp_event_id,
        "type": "payment",
        "external_reference": inv_clp_id,
        "data": { "id": mp_payment_id }
    });

    // Tampered signature must fail with 401
    let (bad_status, _) = send_json(
        &app,
        "POST",
        "/v1/webhooks/gateways/mercadopago",
        None,
        &[
            ("x-signature", "ts=1733500001,v1=deadbeef"),
            ("x-request-id", req_id),
        ],
        Some(webhook_payload.clone()),
    )
    .await;
    assert_eq!(bad_status, StatusCode::UNAUTHORIZED);

    // Valid signature succeeds and marks invoice PAID
    let (wh_status, wh_body) = send_json(
        &app,
        "POST",
        "/v1/webhooks/gateways/mercadopago",
        None,
        &[("x-signature", &x_sig), ("x-request-id", req_id)],
        Some(webhook_payload.clone()),
    )
    .await;
    assert_eq!(wh_status, StatusCode::OK);
    assert_eq!(wh_body["data"]["deduplicated"], false);

    // Replay same webhook -> idempotently deduplicated
    let (wh_status_2, wh_body_2) = send_json(
        &app,
        "POST",
        "/v1/webhooks/gateways/mercadopago",
        None,
        &[("x-signature", &x_sig), ("x-request-id", req_id)],
        Some(webhook_payload),
    )
    .await;
    assert_eq!(wh_status_2, StatusCode::OK);
    assert_eq!(wh_body_2["data"]["deduplicated"], true);

    // Verify invoice is now PAID
    let (status, inv_after) = send_json(
        &app,
        "GET",
        &format!("/v1/invoices/{inv_clp_id}"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inv_after["data"]["status"], "PAID");
    assert_eq!(inv_after["data"]["amount_paid"], 23_800);

    // 3. Gym customer subscription lifecycle: ACTIVE -> PAUSED -> ACTIVE -> PAST_DUE -> EXPIRED
    let (status, plan_res) = send_json(
        &app,
        "POST",
        "/v1/plans",
        Some(&key_a),
        &[],
        Some(json!({
            "code": format!("GYM-FULL-{}", &Uuid::new_v4().simple().to_string()[..6]),
            "name": "Plan Full Gimnasio",
            "billing_interval": "MONTH",
            "interval_count": 1,
            "trial_days": 0,
            "grace_period_days": 3,
            "amount": 35000,
            "currency": "CLP"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let plan_id = plan_res["data"]["id"].as_str().unwrap().to_string();

    let starts_at = Utc::now() - Duration::days(35);
    let (status, sub_res) = send_json(
        &app,
        "POST",
        "/v1/subscriptions",
        Some(&key_a),
        &[("Idempotency-Key", "idem-sub-gym-1")],
        Some(json!({
            "plan_id": plan_id,
            "client_id": client_id,
            "gateway_provider": "MANUAL",
            "discount_amount_snapshot": 5000,
            "applied_offer_id": offer_id,
            "starts_at": starts_at
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let sub_id = sub_res["data"]["id"].as_str().unwrap().to_string();
    assert_eq!(sub_res["data"]["status"], "ACTIVE");
    assert_eq!(sub_res["data"]["discount_amount_snapshot"], 5000);

    // Pause -> PAUSED -> Resume -> ACTIVE
    let (status, paused) = send_json(
        &app,
        "POST",
        &format!("/v1/subscriptions/{sub_id}/pause"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(paused["data"]["status"], "PAUSED");

    let (status, resumed) = send_json(
        &app,
        "POST",
        &format!("/v1/subscriptions/{sub_id}/resume"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resumed["data"]["status"], "ACTIVE");

    // Process due -> PAST_DUE (grace period = 3 days)
    let now = Utc::now();
    let (status, due_res) = send_json(
        &app,
        "POST",
        "/v1/subscriptions/process-due",
        Some(&key_a),
        &[],
        Some(json!({ "as_of": now })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(due_res["data"]["moved_to_past_due"].as_u64().unwrap() >= 1);

    let (_, sub_past_due) = send_json(
        &app,
        "GET",
        &format!("/v1/subscriptions/{sub_id}"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(sub_past_due["data"]["status"], "PAST_DUE");

    // Process due after grace period -> EXPIRED
    let after_grace = now + Duration::days(5);
    let (status, due_res_2) = send_json(
        &app,
        "POST",
        "/v1/subscriptions/process-due",
        Some(&key_a),
        &[],
        Some(json!({ "as_of": after_grace })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(due_res_2["data"]["moved_to_expired"].as_u64().unwrap() >= 1);
    assert!(due_res_2["data"]["notifications"]
        .as_array()
        .is_some_and(|arr| !arr.is_empty()));

    let (_, sub_expired) = send_json(
        &app,
        "GET",
        &format!("/v1/subscriptions/{sub_id}"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(sub_expired["data"]["status"], "EXPIRED");

    // 4. Platform subscriptions strictly separated & guarded by platform:admin
    let (status, _) = send_json(
        &app,
        "POST",
        "/v1/platform-subscriptions",
        Some(&key_a), // tenant:admin without platform:admin -> 403
        &[],
        Some(json!({
            "plan_code": "PRO-MONTHLY",
            "plan_name": "IkedaDev Pro",
            "amount": 4900,
            "currency": "USD"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, psub) = send_json(
        &app,
        "POST",
        "/v1/platform-subscriptions",
        Some(&key_platform_admin),
        &[],
        Some(json!({
            "plan_code": "PRO-MONTHLY",
            "plan_name": "IkedaDev Pro",
            "amount": 4900,
            "currency": "USD",
            "entitlements_snapshot": { "billing": true, "crm": true }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(psub["data"]["currency"], "USD");
    assert_eq!(psub["data"]["minor_unit_decimals"], 2);

    // Tenant A can read its own platform subscription
    let (status, psub_read) = send_json(
        &app,
        "GET",
        "/v1/platform-subscription",
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(psub_read["data"]["plan_code"], "PRO-MONTHLY");

    // Tenant B cannot see Tenant A's platform subscription (RLS)
    let (status, _) = send_json(
        &app,
        "GET",
        "/v1/platform-subscription",
        Some(&key_b),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // 5. Platform Billing Webhooks (strictly platform:admin only + HMAC-SHA256 dispatch)
    let (status, _) = send_json(
        &app,
        "GET",
        &format!("/v1/platform/tenants/{tenant_a}/billing-webhooks"),
        Some(&key_a), // tenant:admin without platform:admin -> 403
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, _) = send_json(
        &app,
        "GET",
        &format!("/v1/platform-subscriptions/tenant/{tenant_a}"),
        Some(&key_a), // tenant:admin without platform:admin -> 403
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, psub_admin) = send_json(
        &app,
        "GET",
        &format!("/v1/platform-subscriptions/tenant/{tenant_a}"),
        Some(&key_platform_admin),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let psub_id = psub_admin["data"]["id"].as_str().unwrap().to_string();

    // Verify expiring-soon endpoint returns 200 OK
    let (status, _) = send_json(
        &app,
        "GET",
        "/v1/subscriptions/expiring-soon?within_days=30",
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Register a local mock receiver for signed platform suspension webhooks
    let received_events: Arc<Mutex<Vec<(String, String, Value)>>> =
        Arc::new(Mutex::new(Vec::new()));
    let received_clone = received_events.clone();
    let hook_router = Router::new().route(
        "/hook",
        post(
            move |headers: axum::http::HeaderMap, Json(body): Json<Value>| {
                let store = received_clone.clone();
                async move {
                    let event_hdr = headers
                        .get("x-ikeda-event")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let sig_hdr = headers
                        .get("x-ikeda-signature")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    store.lock().unwrap().push((event_hdr, sig_hdr, body));
                    StatusCode::OK
                }
            },
        ),
    );
    let hook_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hook_addr = hook_listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(hook_listener, hook_router).await;
    });

    let (status, created_hook) = send_json(
        &app,
        "POST",
        &format!("/v1/platform/tenants/{tenant_a}/billing-webhooks"),
        Some(&key_platform_admin),
        &[],
        Some(json!({
            "name": "Site Suspension Controller",
            "target_url": format!("http://{hook_addr}/hook"),
            "signing_secret": "whsec_platform_test_secret",
            "events": [
                "platform.subscription.past_due",
                "platform.subscription.suspended",
                "platform.subscription.reactivated"
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created_hook["data"]["has_signing_secret"], true);
    assert!(created_hook["data"].get("signing_secret").is_none());
    let hook_id = created_hook["data"]["id"].as_str().unwrap().to_string();

    // Test delivery endpoint (platform:admin only)
    let (status, _) = send_json(
        &app,
        "POST",
        &format!("/v1/platform/tenants/{tenant_a}/billing-webhooks/{hook_id}/test"),
        Some(&key_a),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, test_res) = send_json(
        &app,
        "POST",
        &format!("/v1/platform/tenants/{tenant_a}/billing-webhooks/{hook_id}/test"),
        Some(&key_platform_admin),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(test_res["data"]["ok"], true);

    // Transition platform subscription ACTIVE -> SUSPENDED -> ACTIVE and verify signed events
    let (status, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/platform-subscriptions/{psub_id}"),
        Some(&key_platform_admin),
        &[],
        Some(json!({
            "target_tenant_id": tenant_a,
            "status": "SUSPENDED"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/platform-subscriptions/{psub_id}"),
        Some(&key_platform_admin),
        &[],
        Some(json!({
            "target_tenant_id": tenant_a,
            "status": "ACTIVE"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let events = received_events.lock().unwrap();
    assert!(events
        .iter()
        .any(|(ev, sig, body)| ev == "platform.subscription.suspended"
            && sig.starts_with("t=")
            && sig.contains(",v1=")
            && body["site_action"] == "suspend"
            && body["non_destructive"] == true));
    assert!(events
        .iter()
        .any(|(ev, sig, body)| ev == "platform.subscription.reactivated"
            && sig.starts_with("t=")
            && sig.contains(",v1=")
            && body["site_action"] == "activate"
            && body["non_destructive"] == true));
}
