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
