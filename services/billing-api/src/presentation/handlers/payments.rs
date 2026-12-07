use crate::application::use_cases::payment_use_cases::{
    CreateCheckoutCommand, RefundPaymentCommand,
};
use crate::domain::models::{PaymentRefund, PaymentTransaction};
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use ikeda_core::{ApiResponse, AppError, TenantContext};
use uuid::Uuid;

fn extract_idempotency_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

#[utoipa::path(
    post,
    path = "/v1/invoices/{id}/checkout",
    tag = "Payments",
    params(("id" = Uuid, Path, description = "Invoice ID")),
    request_body = CreateCheckoutCommand,
    responses(
        (status = 201, description = "Checkout session / payment transaction created", body = ApiResponse<PaymentTransaction>)
    )
)]
pub async fn checkout_invoice(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    payload: Option<Json<CreateCheckoutCommand>>,
) -> Result<(StatusCode, ApiResponse<PaymentTransaction>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or(CreateCheckoutCommand {
        provider: None,
        environment: None,
        payer_email: None,
        notification_url: None,
        success_url: None,
        failure_url: None,
        pending_url: None,
        payment_method_type: None,
    });
    let tx = state
        .payment_uc
        .create_checkout(&ctx, id, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(tx)))
}

#[utoipa::path(
    post,
    path = "/v1/payments/{id}/refund",
    tag = "Payments",
    params(("id" = Uuid, Path, description = "Payment Transaction ID")),
    request_body = RefundPaymentCommand,
    responses(
        (status = 201, description = "Payment refund processed", body = ApiResponse<PaymentRefund>)
    )
)]
pub async fn refund_payment(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    payload: Option<Json<RefundPaymentCommand>>,
) -> Result<(StatusCode, ApiResponse<PaymentRefund>), AppError> {
    let cmd = payload.map(|j| j.0).unwrap_or(RefundPaymentCommand {
        amount: None,
        reason: None,
    });
    let refund = state
        .payment_uc
        .refund_payment(&ctx, id, cmd, extract_idempotency_key(&headers))
        .await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(refund)))
}
