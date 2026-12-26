use super::handlers::{
    gateways, health, invoices, payments, plans, platform_subscriptions, platform_webhooks,
    subscriptions, webhooks,
};
use super::state::AppState;
use crate::application::use_cases::{
    gateway_use_cases::{CreateGatewayCommand, UpdateGatewayCommand},
    invoice_use_cases::CreateInvoiceCommand,
    payment_use_cases::{
        CreateCheckoutCommand, CreatePlatformSubscriptionCheckoutCommand,
        PlatformCheckoutGatewayOption, PlatformRecurringSetupResult,
        PlatformSubscriptionCheckoutResult, RefundPaymentCommand,
        SelfServicePlatformCheckoutCommand, SelfServicePlatformRecurringCommand,
        SetupPlatformRecurringCommand, WebhookAckResponse,
    },
    plan_use_cases::{CreatePlanCommand, UpdatePlanCommand},
    platform_subscription_use_cases::{
        CreatePlatformSubscriptionCommand, PlatformSubscriptionDueTransition,
        ProcessDuePlatformSubscriptionsCommand, ProcessDuePlatformSubscriptionsResult,
        UpdatePlatformSubscriptionCommand,
    },
    platform_webhook_use_cases::{
        CreatePlatformBillingWebhookCommand, UpdatePlatformBillingWebhookCommand,
    },
    subscription_use_cases::{
        CancelSubscriptionCommand, CreateSubscriptionCommand, ProcessDueCommand, ProcessDueResult,
    },
};
use crate::domain::models::{
    BillingInterval, BillingSummary, CurrencyBillingSummary, GatewayEnvironment, GatewayProvider,
    Invoice, InvoiceItem, InvoiceStatus, PaymentGatewayPublicView, PaymentRefund, PaymentSource,
    PaymentTransaction, PaymentTransactionStatus, PlatformBillingMode,
    PlatformBillingWebhookPublicView, PlatformBillingWebhookTestResult, PlatformSubscription,
    PlatformSubscriptionStatus, RefundStatus, Subscription, SubscriptionLifecycleEvent,
    SubscriptionPlan, SubscriptionStatus,
};
use crate::domain::services::InvoiceItemInput;
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, patch, post},
    Json, Router,
};
use ikeda_core::prelude::*;
use ikeda_core::RouterOptions;
use utoipa::OpenApi;
use utoipa_swagger_ui::{Config as SwaggerConfig, SwaggerUi};

#[derive(OpenApi)]
#[openapi(
    paths(
        health::health_check,
        webhooks::receive_gateway_webhook,
        gateways::create_gateway,
        gateways::list_gateways,
        gateways::update_gateway,
        gateways::delete_gateway,
        gateways::create_platform_gateway,
        gateways::list_platform_gateways,
        gateways::update_platform_gateway,
        gateways::delete_platform_gateway,
        plans::create_plan,
        plans::list_plans,
        plans::update_plan,
        plans::delete_plan,
        subscriptions::create_subscription,
        subscriptions::get_subscription,
        subscriptions::search_subscriptions,
        subscriptions::pause_subscription,
        subscriptions::resume_subscription,
        subscriptions::cancel_subscription,
        subscriptions::process_due_subscriptions,
        subscriptions::list_expiring_subscriptions,
        platform_subscriptions::get_platform_subscription,
        platform_subscriptions::list_self_service_platform_invoices,
        platform_subscriptions::list_self_service_platform_gateways,
        platform_subscriptions::checkout_self_service_platform_subscription,
        platform_subscriptions::setup_self_service_platform_recurring,
        platform_subscriptions::cancel_self_service_platform_recurring,
        platform_subscriptions::list_all_platform_subscriptions,
        platform_subscriptions::list_platform_subscription_invoices,
        platform_subscriptions::get_platform_subscription_by_tenant,
        platform_subscriptions::list_platform_checkout_gateways,
        platform_subscriptions::create_platform_subscription,
        platform_subscriptions::process_due_platform_subscriptions,
        platform_subscriptions::update_platform_subscription,
        platform_subscriptions::checkout_platform_subscription,
        platform_subscriptions::setup_platform_recurring,
        platform_subscriptions::cancel_platform_recurring,
        platform_webhooks::list_platform_billing_webhooks,
        platform_webhooks::create_platform_billing_webhook,
        platform_webhooks::update_platform_billing_webhook,
        platform_webhooks::delete_platform_billing_webhook,
        platform_webhooks::test_platform_billing_webhook,
        invoices::create_invoice,
        invoices::get_invoice,
        invoices::search_invoices,
        invoices::void_invoice,
        invoices::get_billing_summary,
        payments::list_invoice_payments,
        payments::checkout_invoice,
        payments::refund_payment,
    ),
    components(
        schemas(
            health::HealthStatus,
            ApiResponse<health::HealthStatus>,
            ApiResponse<PaymentGatewayPublicView>,
            ApiResponse<Vec<PaymentGatewayPublicView>>,
            ApiResponse<SubscriptionPlan>,
            ApiResponse<Vec<SubscriptionPlan>>,
            ApiResponse<Subscription>,
            PaginatedApiResponse<Subscription>,
            ApiResponse<ProcessDueResult>,
            ApiResponse<Vec<SubscriptionLifecycleEvent>>,
            ApiResponse<PlatformSubscription>,
            ApiResponse<Vec<PlatformSubscription>>,
            ApiResponse<ProcessDuePlatformSubscriptionsResult>,
            ProcessDuePlatformSubscriptionsCommand,
            ProcessDuePlatformSubscriptionsResult,
            PlatformSubscriptionDueTransition,
            ApiResponse<Vec<Invoice>>,
            ApiResponse<Vec<PlatformCheckoutGatewayOption>>,
            ApiResponse<PlatformSubscriptionCheckoutResult>,
            ApiResponse<PlatformRecurringSetupResult>,
            ApiResponse<PlatformBillingWebhookPublicView>,
            ApiResponse<Vec<PlatformBillingWebhookPublicView>>,
            ApiResponse<PlatformBillingWebhookTestResult>,
            ApiResponse<Invoice>,
            PaginatedApiResponse<Invoice>,
            ApiResponse<BillingSummary>,
            ApiResponse<PaymentTransaction>,
            ApiResponse<Vec<PaymentTransaction>>,
            ApiResponse<PaymentRefund>,
            ApiResponse<WebhookAckResponse>,
            BillingSummary,
            CurrencyBillingSummary,
            GatewayProvider,
            GatewayEnvironment,
            PaymentGatewayPublicView,
            PaymentSource,
            BillingInterval,
            SubscriptionPlan,
            SubscriptionStatus,
            Subscription,
            SubscriptionLifecycleEvent,
            PlatformBillingMode,
            PlatformSubscriptionStatus,
            PlatformSubscription,
            PlatformBillingWebhookPublicView,
            PlatformBillingWebhookTestResult,
            InvoiceStatus,
            Invoice,
            InvoiceItem,
            InvoiceItemInput,
            PaymentTransactionStatus,
            PaymentTransaction,
            RefundStatus,
            PaymentRefund,
            CreateGatewayCommand,
            UpdateGatewayCommand,
            CreatePlanCommand,
            UpdatePlanCommand,
            CreateSubscriptionCommand,
            CancelSubscriptionCommand,
            ProcessDueCommand,
            ProcessDueResult,
            CreatePlatformSubscriptionCommand,
            UpdatePlatformSubscriptionCommand,
            PlatformCheckoutGatewayOption,
            CreatePlatformSubscriptionCheckoutCommand,
            SelfServicePlatformCheckoutCommand,
            PlatformSubscriptionCheckoutResult,
            SetupPlatformRecurringCommand,
            SelfServicePlatformRecurringCommand,
            PlatformRecurringSetupResult,
            CreatePlatformBillingWebhookCommand,
            UpdatePlatformBillingWebhookCommand,
            CreateInvoiceCommand,
            CreateCheckoutCommand,
            RefundPaymentCommand,
            WebhookAckResponse,
            Criteria,
            FilterCondition,
            FilterGroup,
            FilterRule,
            FilterOperator,
            OrderBy,
            OrderDirection,
            Pagination,
            PaginationMeta
        )
    ),
    tags(
        (name = "Health", description = "Service lifecycle and readiness endpoints"),
        (name = "Gateways", description = "Multi-gateway tenant configuration (secrets redacted)"),
        (name = "Plans", description = "Recurring subscription plans defined by each tenant"),
        (name = "Subscriptions", description = "End-customer recurring subscriptions with grace period and Criteria search"),
        (name = "Platform Subscriptions", description = "Tenant SaaS subscriptions towards IkedaDev Platform (platform:admin)"),
        (name = "Platform Webhooks", description = "Signed platform:admin webhooks for non-destructive tenant website suspension/reactivation"),
        (name = "Invoices", description = "Multi-currency invoices with immutable line-item snapshots"),
        (name = "Payments", description = "Gateway checkout sessions and full/partial refunds"),
        (name = "Webhooks", description = "Public cryptographically verified payment gateway webhook receivers")
    ),
    info(
        title = "IkedaDev Billing API",
        version = "0.1.0",
        description = "Multi-tenant, multi-currency, multi-gateway billing microservice covering one-off checkouts/invoices, tenant customer subscriptions, and SaaS platform subscriptions with strict PostgreSQL RLS."
    )
)]
pub struct ApiDoc;

pub fn create_router(state: AppState) -> Router {
    build_router(state, RouterOptions::standalone())
}

pub fn build_router(state: AppState, opts: RouterOptions) -> Router {
    let mut openapi = ApiDoc::openapi();
    if !opts.mount_prefix.is_empty() {
        openapi.servers = Some(vec![utoipa::openapi::Server::new(
            opts.mount_prefix.clone(),
        )]);
    }
    let openapi_url = opts.openapi_url();
    let swagger_redirect = opts.swagger_ui_redirect_url();

    let protected = Router::new()
        // Payment gateways
        .route(
            "/v1/gateways",
            post(gateways::create_gateway).get(gateways::list_gateways),
        )
        .route(
            "/v1/gateways/{id}",
            patch(gateways::update_gateway).delete(gateways::delete_gateway),
        )
        // Subscription plans
        .route("/v1/plans", post(plans::create_plan).get(plans::list_plans))
        .route(
            "/v1/plans/{id}",
            patch(plans::update_plan).delete(plans::delete_plan),
        )
        // Customer subscriptions
        .route(
            "/v1/subscriptions",
            post(subscriptions::create_subscription),
        )
        .route(
            "/v1/subscriptions/search",
            post(subscriptions::search_subscriptions),
        )
        .route(
            "/v1/subscriptions/process-due",
            post(subscriptions::process_due_subscriptions),
        )
        .route(
            "/v1/subscriptions/expiring-soon",
            get(subscriptions::list_expiring_subscriptions),
        )
        .route(
            "/v1/subscriptions/{id}",
            get(subscriptions::get_subscription),
        )
        .route(
            "/v1/subscriptions/{id}/pause",
            post(subscriptions::pause_subscription),
        )
        .route(
            "/v1/subscriptions/{id}/resume",
            post(subscriptions::resume_subscription),
        )
        .route(
            "/v1/subscriptions/{id}/cancel",
            post(subscriptions::cancel_subscription),
        )
        // Invoices & payments
        .route("/v1/billing/summary", get(invoices::get_billing_summary))
        .route("/v1/invoices", post(invoices::create_invoice))
        .route("/v1/invoices/search", post(invoices::search_invoices))
        .route("/v1/invoices/{id}", get(invoices::get_invoice))
        .route("/v1/invoices/{id}/void", post(invoices::void_invoice))
        .route(
            "/v1/invoices/{id}/payments",
            get(payments::list_invoice_payments),
        )
        .route(
            "/v1/invoices/{id}/checkout",
            post(payments::checkout_invoice),
        )
        .route("/v1/payments/{id}/refund", post(payments::refund_payment))
        .layer(require_feature_layer(&state, "billing"));

    // Tenant self-service SaaS plan routes (strictly guarded by `require_tenant_admin` in
    // every use case; exempt from commercial `features.billing` so any tenant can view and
    // renew their own IkedaDev SaaS plan regardless of which commercial modules they bought).
    let self_service_platform_routes = Router::new()
        .route(
            "/v1/platform-subscription",
            get(platform_subscriptions::get_platform_subscription),
        )
        .route(
            "/v1/platform-subscription/invoices",
            get(platform_subscriptions::list_self_service_platform_invoices),
        )
        .route(
            "/v1/platform-subscription/gateways",
            get(platform_subscriptions::list_self_service_platform_gateways),
        )
        .route(
            "/v1/platform-subscription/checkout",
            post(platform_subscriptions::checkout_self_service_platform_subscription),
        )
        .route(
            "/v1/platform-subscription/recurring",
            post(platform_subscriptions::setup_self_service_platform_recurring)
                .delete(platform_subscriptions::cancel_self_service_platform_recurring),
        );

    // Platform-level SaaS administration routes (strictly guarded by `require_platform_admin`
    // in every use case; exempt from the caller's own tenant commercial `billing` feature flag
    // so `platform:admin` can always manage any tenant's SaaS subscription and suspension webhooks).
    let platform_admin_routes = Router::new()
        .route(
            "/v1/platform/gateways",
            get(gateways::list_platform_gateways).post(gateways::create_platform_gateway),
        )
        .route(
            "/v1/platform/gateways/{id}",
            patch(gateways::update_platform_gateway).delete(gateways::delete_platform_gateway),
        )
        .route(
            "/v1/platform-subscriptions",
            get(platform_subscriptions::list_all_platform_subscriptions)
                .post(platform_subscriptions::create_platform_subscription),
        )
        .route(
            "/v1/platform-subscriptions/process-due",
            post(platform_subscriptions::process_due_platform_subscriptions),
        )
        .route(
            "/v1/platform-subscriptions/invoices",
            get(platform_subscriptions::list_platform_subscription_invoices),
        )
        .route(
            "/v1/platform-subscriptions/gateways",
            get(platform_subscriptions::list_platform_checkout_gateways),
        )
        .route(
            "/v1/platform-subscriptions/tenant/{tenant_id}",
            get(platform_subscriptions::get_platform_subscription_by_tenant),
        )
        .route(
            "/v1/platform-subscriptions/{id}",
            patch(platform_subscriptions::update_platform_subscription),
        )
        .route(
            "/v1/platform-subscriptions/{id}/checkout",
            post(platform_subscriptions::checkout_platform_subscription),
        )
        .route(
            "/v1/platform-subscriptions/{id}/recurring",
            post(platform_subscriptions::setup_platform_recurring)
                .delete(platform_subscriptions::cancel_platform_recurring),
        )
        .route(
            "/v1/platform/tenants/{tenant_id}/billing-webhooks",
            get(platform_webhooks::list_platform_billing_webhooks)
                .post(platform_webhooks::create_platform_billing_webhook),
        )
        .route(
            "/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}",
            patch(platform_webhooks::update_platform_billing_webhook)
                .delete(platform_webhooks::delete_platform_billing_webhook),
        )
        .route(
            "/v1/platform/tenants/{tenant_id}/billing-webhooks/{webhook_id}/test",
            post(platform_webhooks::test_platform_billing_webhook),
        );

    Router::new()
        .route("/health", get(health::health_check))
        // Public cryptographically verified payment gateway webhooks (outside JWT/session layer)
        .route(
            "/v1/webhooks/gateways/{provider}",
            post(webhooks::receive_gateway_webhook),
        )
        .merge(protected)
        .merge(self_service_platform_routes)
        .merge(platform_admin_routes)
        .route("/openapi.json", get(move || async move { Json(openapi) }))
        .route(
            "/swagger-ui",
            get(move || async move { axum::response::Redirect::to(&swagger_redirect) }),
        )
        .nest(
            "/swagger-ui/",
            Router::from(SwaggerUi::new("/").config(SwaggerConfig::from(openapi_url))),
        )
        .layer(DefaultBodyLimit::max(512 * 1024))
        .with_state(state)
}
