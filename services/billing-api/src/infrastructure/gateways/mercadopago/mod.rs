mod dto;
mod gateway;
mod signature;

#[cfg(test)]
mod tests;

pub use signature::{
    compute_mercadopago_signature, verify_mercadopago_signature,
    verify_mercadopago_signature_without_id,
};

use crate::domain::ports::GatewayCredentials;
use ikeda_core::error::AppError;
use std::time::Duration;
pub const DEFAULT_MERCADOPAGO_API_BASE_URL: &str = "https://api.mercadopago.com";
const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 15;

/// Official Mercado Pago REST API v1 / Checkout Pro / Preapproval adapter.
#[derive(Clone)]
pub struct MercadoPagoGateway {
    pub(super) client: reqwest::Client,
    pub(super) default_base_url: String,
}

impl MercadoPagoGateway {
    pub fn new(default_base_url: Option<String>) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| {
                AppError::InternalServerError(format!("Failed to build HTTP client: {e}"))
            })?;

        let base = default_base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MERCADOPAGO_API_BASE_URL.to_string());

        Ok(Self {
            client,
            default_base_url: base.trim_end_matches('/').to_string(),
        })
    }

    pub(super) fn resolve_base_url(&self, _config: &GatewayCredentials) -> String {
        self.default_base_url.clone()
    }

    pub(super) fn require_access_token<'a>(
        &self,
        config: &'a GatewayCredentials,
    ) -> Result<&'a str, AppError> {
        config
            .access_token
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                AppError::BadRequest(
                    "Mercado Pago access_token is missing in gateway configuration".to_string(),
                )
            })
    }
}
