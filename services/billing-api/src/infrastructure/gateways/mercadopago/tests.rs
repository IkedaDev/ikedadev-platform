use super::dto::extract_mp_error_detail;
use super::signature::HmacSha256;
use super::*;
use crate::domain::ports::{
    CreateProviderSubscriptionRequest, GatewayCredentials, PaymentGatewayPort,
};
use hmac::Mac;
use http::HeaderMap;
use http::HeaderValue;
use ikeda_core::money::CurrencyCode;
use serde_json::json;
use uuid::Uuid;

#[test]
fn mercadopago_hmac_signature_valid_and_tampered() {
    let secret = "mp_webhook_secret_test_123";
    let data_id = "987654321";
    let req_id = "req-abc-123";
    let ts = "1733500000";

    let valid_v1 = compute_mercadopago_signature(secret, data_id, req_id, ts).unwrap();
    let header = format!("ts={ts},v1={valid_v1}");

    assert!(verify_mercadopago_signature(secret, &header, req_id, data_id).unwrap());

    // Tampered data_id must fail
    assert!(!verify_mercadopago_signature(secret, &header, req_id, "987654322").unwrap());
    // Tampered secret must fail
    assert!(!verify_mercadopago_signature("wrong-secret", &header, req_id, data_id).unwrap());
    // Malformed header must fail
    assert!(!verify_mercadopago_signature(secret, "ts=123", req_id, data_id).unwrap());

    // Full verify_and_parse_webhook check
    let gw = MercadoPagoGateway::new(None).unwrap();
    let body = serde_json::to_vec(&json!({
        "id": "evt-001",
        "type": "payment",
        "data": { "id": data_id }
    }))
    .unwrap();

    let mut headers = HeaderMap::new();
    headers.insert("x-signature", HeaderValue::from_str(&header).unwrap());
    headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

    let parsed = gw
        .verify_and_parse_webhook(Some(secret), &headers, &body)
        .unwrap();
    assert!(parsed.signature_valid);
    assert_eq!(parsed.provider_event_id, "evt-001");
    assert_eq!(parsed.external_payment_id.as_deref(), Some(data_id));

    // Tampered signature must return Unauthorized
    let mut bad_headers = HeaderMap::new();
    bad_headers.insert(
        "x-signature",
        HeaderValue::from_static("ts=1733500000,v1=deadbeef"),
    );
    bad_headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());
    assert!(gw
        .verify_and_parse_webhook(Some(secret), &bad_headers, &body)
        .is_err());
}

#[test]
fn mercadopago_preapproval_query_data_id_and_omitted_id_signatures() {
    let secret = "mp_sandbox_secret_xyz";
    let gw = MercadoPagoGateway::new(None).unwrap();
    let req_id = "req-sub-001";
    let ts = "1733600000";

    // 1. Alphanumeric preapproval ID passed via `?data.id=...` query param
    let preapproval_id = "2c93808490A1B2C30190D4E5F6";
    let v1_query = compute_mercadopago_signature(secret, preapproval_id, req_id, ts).unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-signature",
        HeaderValue::from_str(&format!("ts={ts},v1={v1_query}")).unwrap(),
    );
    headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

    let body = serde_json::to_vec(&json!({
        "id": "evt-preapproval-1",
        "type": "subscription_preapproval",
        "data": { "id": preapproval_id }
    }))
    .unwrap();

    let parsed = gw
        .verify_and_parse_webhook_with_query(Some(secret), &headers, &body, Some(preapproval_id))
        .unwrap();
    assert!(parsed.signature_valid);
    assert_eq!(
        parsed.external_subscription_id.as_deref(),
        Some(preapproval_id)
    );

    // 2. Omitted `data.id` in query string (manifest `request-id:<id>;ts:<ts>;`)
    let manifest_no_id = format!("request-id:{req_id};ts:{ts};");
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(manifest_no_id.as_bytes());
    let v1_no_id = hex::encode(mac.finalize().into_bytes());
    let mut no_id_headers = HeaderMap::new();
    no_id_headers.insert(
        "x-signature",
        HeaderValue::from_str(&format!("ts={ts},v1={v1_no_id}")).unwrap(),
    );
    no_id_headers.insert("x-request-id", HeaderValue::from_str(req_id).unwrap());

    let parsed_no_id = gw
        .verify_and_parse_webhook_with_query(Some(secret), &no_id_headers, &body, None)
        .unwrap();
    assert!(parsed_no_id.signature_valid);
}

#[test]
fn extract_mp_error_detail_formats_message_and_cause() {
    let with_cause = json!({
        "message": "Invalid transaction_amount",
        "cause": [{ "code": 2001, "description": "transaction_amount must be >= 500 CLP" }]
    });
    assert_eq!(
        extract_mp_error_detail(&with_cause).as_deref(),
        Some("Invalid transaction_amount (transaction_amount must be >= 500 CLP)")
    );

    let msg_only = json!({ "message": "back_url is required" });
    assert_eq!(
        extract_mp_error_detail(&msg_only).as_deref(),
        Some("back_url is required")
    );

    let empty = json!({});
    assert!(extract_mp_error_detail(&empty).is_none());
}

#[tokio::test]
async fn mercadopago_preapproval_requires_back_url_fail_fast() {
    let gw = MercadoPagoGateway::new(None).unwrap();
    let creds = GatewayCredentials {
        environment: crate::domain::models::GatewayEnvironment::Sandbox,
        access_token: Some("TEST-token".to_string()),
        webhook_secret: None,
        api_base_url: Some("https://api.mercadopago.test".to_string()),
        raw: json!({}),
    };
    let err = gw
        .create_recurring_subscription(
            &creds,
            CreateProviderSubscriptionRequest {
                subscription_id: Uuid::new_v4(),
                plan_name: "Plan Pro".to_string(),
                payer_email: Some("buyer@example.com".to_string()),
                billing_interval: crate::domain::models::BillingInterval::Month,
                interval_count: 1,
                amount_minor: 15_000,
                currency: CurrencyCode::parse("CLP").unwrap(),
                back_url: None,
                idempotency_key: None,
            },
        )
        .await;
    assert!(matches!(err, Err(AppError::UnprocessableEntity { .. })));
}
