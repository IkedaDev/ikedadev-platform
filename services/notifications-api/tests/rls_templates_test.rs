use chrono::Utc;
use notifications_api::domain::models::{EmailTemplate, NotificationScope, TemplateEditorMode};
use notifications_api::domain::ports::EmailTemplateRepository;
use notifications_api::domain::system_templates::DEFAULT_EMAIL_CHANNEL;
use notifications_api::infrastructure::{create_pool, DatabaseConfig, SqlxEmailTemplateRepository};
use uuid::Uuid;

/// Real PostgreSQL RLS integration test under `ikeda_app` (`NOBYPASSRLS`).
/// Runs automatically when `NOTIFICATIONS_TEST_DATABASE_URL` (pointing to `notifications_db`
/// connected as `ikeda_app`) is set in the environment.
#[tokio::test]
async fn rls_isolates_email_templates_between_tenants_under_ikeda_app() {
    let Ok(database_url) = std::env::var("NOTIFICATIONS_TEST_DATABASE_URL") else {
        // Skip cleanly when no local Postgres test DB is configured
        return;
    };

    let pool = create_pool(&DatabaseConfig {
        url: database_url,
        max_connections: 4,
        min_connections: 1,
        acquire_timeout_secs: 5,
    })
    .await
    .expect("connect to notifications test database");

    let repo = SqlxEmailTemplateRepository::new(pool);
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let now = Utc::now();

    let tpl_a = EmailTemplate {
        id: Uuid::new_v4(),
        tenant_id: tenant_a,
        scope: NotificationScope::Tenant,
        channel: DEFAULT_EMAIL_CHANNEL.to_string(),
        key: "auth.customer.reset_password".to_string(),
        name: "Reset Tenant A".to_string(),
        subject: "Clave Tenant A".to_string(),
        html_body: "<p><a href=\"{{reset_url}}\">Reset A</a></p>".to_string(),
        text_body: None,
        is_active: true,
        editor_mode: TemplateEditorMode::Simple,
        design_json: None,
        metadata: serde_json::json!({}),
        created_at: now,
        updated_at: now,
    };

    let saved = repo.upsert_by_key(&tpl_a).await.expect("upsert tenant A");
    assert_eq!(saved.tenant_id, tenant_a);

    // Tenant A sees its override
    let found_a = repo
        .find_by_key(
            tenant_a,
            NotificationScope::Tenant,
            DEFAULT_EMAIL_CHANNEL,
            "auth.customer.reset_password",
        )
        .await
        .expect("find A");
    assert!(found_a.is_some());

    // Tenant B MUST NOT see Tenant A's override under PostgreSQL RLS
    let found_b = repo
        .find_by_key(
            tenant_b,
            NotificationScope::Tenant,
            DEFAULT_EMAIL_CHANNEL,
            "auth.customer.reset_password",
        )
        .await
        .expect("find B");
    assert!(found_b.is_none());

    let list_b = repo
        .list_by_scope(tenant_b, NotificationScope::Tenant)
        .await
        .expect("list B");
    assert!(list_b.is_empty());

    // Tenant B cannot delete Tenant A's template
    let deleted_by_b = repo
        .soft_delete_by_key(
            tenant_b,
            NotificationScope::Tenant,
            DEFAULT_EMAIL_CHANNEL,
            "auth.customer.reset_password",
        )
        .await
        .expect("delete by B");
    assert!(!deleted_by_b);

    // Cleanup by Tenant A succeeds
    let deleted_by_a = repo
        .soft_delete_by_key(
            tenant_a,
            NotificationScope::Tenant,
            DEFAULT_EMAIL_CHANNEL,
            "auth.customer.reset_password",
        )
        .await
        .expect("delete by A");
    assert!(deleted_by_a);
}
