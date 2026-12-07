use crate::application::use_cases::gateway_use_cases::{
    CreateGatewayCommand, UpdateGatewayCommand,
};
use crate::domain::models::PaymentGatewayPublicView;
use crate::presentation::state::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use ikeda_core::{ApiResponse, AppError, TenantContext};
use uuid::Uuid;

#[utoipa::path(
    post,
    path = "/v1/gateways",
    tag = "Gateways",
    request_body = CreateGatewayCommand,
    responses(
        (status = 201, description = "Payment gateway configured", body = ApiResponse<PaymentGatewayPublicView>)
    )
)]
pub async fn create_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateGatewayCommand>,
) -> Result<(StatusCode, ApiResponse<PaymentGatewayPublicView>), AppError> {
    let created = state.gateway_uc.create(&ctx, cmd).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    get,
    path = "/v1/gateways",
    tag = "Gateways",
    responses(
        (status = 200, description = "List of configured payment gateways (secrets redacted)", body = ApiResponse<Vec<PaymentGatewayPublicView>>)
    )
)]
pub async fn list_gateways(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PaymentGatewayPublicView>>, AppError> {
    let list = state.gateway_uc.list(&ctx).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    patch,
    path = "/v1/gateways/{id}",
    tag = "Gateways",
    params(("id" = Uuid, Path, description = "Gateway config ID")),
    request_body = UpdateGatewayCommand,
    responses(
        (status = 200, description = "Payment gateway updated", body = ApiResponse<PaymentGatewayPublicView>)
    )
)]
pub async fn update_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateGatewayCommand>,
) -> Result<ApiResponse<PaymentGatewayPublicView>, AppError> {
    let updated = state.gateway_uc.update(&ctx, id, cmd).await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    delete,
    path = "/v1/gateways/{id}",
    tag = "Gateways",
    params(("id" = Uuid, Path, description = "Gateway config ID")),
    responses(
        (status = 204, description = "Payment gateway soft-deleted")
    )
)]
pub async fn delete_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    state.gateway_uc.delete(&ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/v1/platform/gateways",
    tag = "Gateways",
    request_body = CreateGatewayCommand,
    responses(
        (status = 201, description = "Platform collector payment gateway configured (platform:admin)", body = ApiResponse<PaymentGatewayPublicView>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn create_platform_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreateGatewayCommand>,
) -> Result<(StatusCode, ApiResponse<PaymentGatewayPublicView>), AppError> {
    let created = state.gateway_uc.create_platform(&ctx, cmd).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    get,
    path = "/v1/platform/gateways",
    tag = "Gateways",
    responses(
        (status = 200, description = "List of platform collector payment gateways (platform:admin, secrets redacted)", body = ApiResponse<Vec<PaymentGatewayPublicView>>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn list_platform_gateways(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<PaymentGatewayPublicView>>, AppError> {
    let list = state.gateway_uc.list_platform(&ctx).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    patch,
    path = "/v1/platform/gateways/{id}",
    tag = "Gateways",
    params(("id" = Uuid, Path, description = "Platform gateway config ID")),
    request_body = UpdateGatewayCommand,
    responses(
        (status = 200, description = "Platform collector payment gateway updated (platform:admin)", body = ApiResponse<PaymentGatewayPublicView>),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn update_platform_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdateGatewayCommand>,
) -> Result<ApiResponse<PaymentGatewayPublicView>, AppError> {
    let updated = state.gateway_uc.update_platform(&ctx, id, cmd).await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    delete,
    path = "/v1/platform/gateways/{id}",
    tag = "Gateways",
    params(("id" = Uuid, Path, description = "Platform gateway config ID")),
    responses(
        (status = 204, description = "Platform collector payment gateway soft-deleted (platform:admin)"),
        (status = 403, description = "Forbidden: requires platform:admin")
    )
)]
pub async fn delete_platform_gateway(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    state.gateway_uc.delete_platform(&ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
