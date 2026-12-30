use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tower::ServiceExt;

#[tokio::test]
async fn test_monolith_lite_health_ready_and_mounted_prefixes() {
    std::env::set_var("JWT_DEV_EPHEMERAL_KEY", "true");
    std::env::set_var("APP_ENV", "test");
    std::env::set_var("ALLOW_LOCAL_MEDIA_STORAGE", "true");
    std::env::set_var(
        "PREVIEW_TOKEN_SECRET",
        "test-preview-token-secret-at-least-32-bytes-long",
    );
    std::env::set_var(
        "NOTIFICATIONS_ENCRYPTION_KEY",
        "test-notifications-encryption-key-0123456789",
    );
    std::env::set_var(
        "BILLING_ENCRYPTION_KEY",
        "test-billing-encryption-key-0123456789",
    );
    std::env::set_var(
        "IDENTITY_ENCRYPTION_KEY",
        "test-identity-encryption-key-0123456789",
    );

    let monolith = ikeda_monolith::build_from_env(true)
        .await
        .expect("monolith should assemble with lazy pools");
    let app = monolith.router;

    // 1. Root /health (liveness)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let health_json: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(health_json["data"]["service"], "ikeda-monolith");

    // 2. /identity/.well-known/jwks.json (when identity feature is enabled)
    #[cfg(feature = "identity")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/identity/.well-known/jwks.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let jwks: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert!(!jwks["keys"].as_array().unwrap().is_empty());
    }

    // 3. Mounted Lite module health endpoints
    #[cfg(feature = "crm")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/crm/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // Swagger UI redirect must preserve the /crm mount prefix
        let swagger_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/crm/swagger-ui")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(swagger_res.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            swagger_res
                .headers()
                .get(axum::http::header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/crm/swagger-ui/")
        );

        // OpenAPI spec must declare servers = [{ url: "/crm" }] for Try-it-out
        let spec_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/crm/openapi.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(spec_res.status(), StatusCode::OK);
        let spec_json: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(spec_res.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(spec_json["servers"][0]["url"], "/crm");
    }

    #[cfg(feature = "events")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/events/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "catalog")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/catalog/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "bookings")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bookings/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "content")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/content/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "media")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/media/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "billing")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/billing/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(feature = "notifications")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/notifications/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    // 4. When compiled with lite only (without telemetry), /telemetry/health must return 404
    #[cfg(not(feature = "telemetry"))]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/telemetry/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    #[cfg(feature = "offers")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/offers/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[cfg(not(feature = "offers"))]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/offers/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    #[cfg(feature = "inventory")]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/inventory/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        let spec_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/inventory/openapi.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(spec_res.status(), StatusCode::OK);
        let spec_json: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(spec_res.into_body(), usize::MAX)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(spec_json["servers"][0]["url"], "/inventory");
    }

    #[cfg(not(feature = "inventory"))]
    {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/inventory/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    // 5. /ready returns 200 (if local Postgres reachable) or 503 (if unreachable), never 500
    let ready_res = app
        .oneshot(
            Request::builder()
                .uri("/ready")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        ready_res.status() == StatusCode::OK
            || ready_res.status() == StatusCode::SERVICE_UNAVAILABLE
    );
}
