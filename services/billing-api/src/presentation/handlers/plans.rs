use crate::application::use_cases::plan_use_cases::{CreatePlanCommand, UpdatePlanCommand};
use crate::domain::models::SubscriptionPlan;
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
    path = "/v1/plans",
    tag = "Plans",
    request_body = CreatePlanCommand,
    responses(
        (status = 201, description = "Subscription plan created", body = ApiResponse<SubscriptionPlan>)
    )
)]
pub async fn create_plan(
    State(state): State<AppState>,
    ctx: TenantContext,
    Json(cmd): Json<CreatePlanCommand>,
) -> Result<(StatusCode, ApiResponse<SubscriptionPlan>), AppError> {
    let created = state.plan_uc.create(&ctx, cmd).await?;
    Ok((StatusCode::CREATED, ApiResponse::ok(created)))
}

#[utoipa::path(
    get,
    path = "/v1/plans",
    tag = "Plans",
    responses(
        (status = 200, description = "List of subscription plans", body = ApiResponse<Vec<SubscriptionPlan>>)
    )
)]
pub async fn list_plans(
    State(state): State<AppState>,
    ctx: TenantContext,
) -> Result<ApiResponse<Vec<SubscriptionPlan>>, AppError> {
    let list = state.plan_uc.list(&ctx).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    patch,
    path = "/v1/plans/{id}",
    tag = "Plans",
    params(("id" = Uuid, Path, description = "Subscription plan ID")),
    request_body = UpdatePlanCommand,
    responses(
        (status = 200, description = "Subscription plan updated", body = ApiResponse<SubscriptionPlan>)
    )
)]
pub async fn update_plan(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
    Json(cmd): Json<UpdatePlanCommand>,
) -> Result<ApiResponse<SubscriptionPlan>, AppError> {
    let updated = state.plan_uc.update(&ctx, id, cmd).await?;
    Ok(ApiResponse::ok(updated))
}

#[utoipa::path(
    delete,
    path = "/v1/plans/{id}",
    tag = "Plans",
    params(("id" = Uuid, Path, description = "Subscription plan ID")),
    responses(
        (status = 204, description = "Subscription plan soft-deleted")
    )
)]
pub async fn delete_plan(
    State(state): State<AppState>,
    ctx: TenantContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    state.plan_uc.delete(&ctx, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
