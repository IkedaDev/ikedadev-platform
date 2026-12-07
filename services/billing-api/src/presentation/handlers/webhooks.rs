use crate::application::use_cases::payment_use_cases::WebhookAckResponse;
use crate::domain::models::GatewayProvider;
use crate::presentation::state::AppState;
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use ikeda_core::{ApiResponse, AppError};
use serde::Deserialize;
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize)]
pub struct WebhookQueryParams {
    pub tenant_id: Option<Uuid>,
    pub invoice_id: Option<Uuid>,
    #[serde(rename = "data.id")]
    pub data_id: Option<String>,
}

#[utoipa::path(
    post,
    path = "/v1/webhooks/gateways/{provider}",
    tag = "Webhooks",
    params(
        ("provider" = String, Path, description = "Gateway provider slug (e.g. mercadopago)"),
        ("tenant_id" = Option<Uuid>, Query, description = "Optional collector tenant UUID for Checkout Pro webhooks without external_reference in body"),
        ("invoice_id" = Option<Uuid>, Query, description = "Optional invoice UUID hint (validated against authoritative provider payment external_reference)")
    ),
    request_body = serde_json::Value,
    responses(
        (status = 200, description = "Webhook processed or deduplicated", body = ApiResponse<WebhookAckResponse>),
        (status = 401, description = "Invalid cryptographic signature")
    )
)]
pub async fn receive_gateway_webhook(
    State(state): State<AppState>,
    Path(provider_raw): Path<String>,
    Query(query): Query<WebhookQueryParams>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<ApiResponse<WebhookAckResponse>, AppError> {
    let provider = GatewayProvider::from_str(&provider_raw)?;
    let ack = state
        .payment_uc
        .process_gateway_webhook_with_query(
            provider,
            &headers,
            &body,
            query.tenant_id,
            query.invoice_id,
            query.data_id.as_deref(),
        )
        .await?;
    Ok(ApiResponse::ok(ack))
}
