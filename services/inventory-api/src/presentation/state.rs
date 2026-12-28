use crate::domain::repositories::{
    MovementRepository, ReservationRepository, StockRepository, WarehouseRepository,
};
use axum::extract::FromRef;
use ikeda_core::tenant::{ApiKeyValidator, JwtValidator};
use sqlx::PgPool;
use std::sync::Arc;

/// Shared application state injected into `inventory-api` Axum handlers and middleware.
#[derive(Clone)]
pub struct AppState {
    pub warehouse_repo: Arc<dyn WarehouseRepository>,
    pub stock_repo: Arc<dyn StockRepository>,
    pub movement_repo: Arc<dyn MovementRepository>,
    pub reservation_repo: Arc<dyn ReservationRepository>,
    pub api_key_validator: Arc<dyn ApiKeyValidator>,
    pub jwt_validator: Option<Arc<dyn JwtValidator>>,
    pub readiness_pool: Option<PgPool>,
}

impl AppState {
    #[must_use]
    pub fn new(
        warehouse_repo: Arc<dyn WarehouseRepository>,
        stock_repo: Arc<dyn StockRepository>,
        movement_repo: Arc<dyn MovementRepository>,
        reservation_repo: Arc<dyn ReservationRepository>,
        api_key_validator: Arc<dyn ApiKeyValidator>,
    ) -> Self {
        Self {
            warehouse_repo,
            stock_repo,
            movement_repo,
            reservation_repo,
            api_key_validator,
            jwt_validator: None,
            readiness_pool: None,
        }
    }

    #[must_use]
    pub fn with_jwt_validator(mut self, validator: Arc<dyn JwtValidator>) -> Self {
        self.jwt_validator = Some(validator);
        self
    }

    #[must_use]
    pub fn with_readiness_pool(mut self, pool: PgPool) -> Self {
        self.readiness_pool = Some(pool);
        self
    }
}

impl FromRef<AppState> for Arc<dyn ApiKeyValidator> {
    fn from_ref(state: &AppState) -> Self {
        state.api_key_validator.clone()
    }
}

impl FromRef<AppState> for Option<Arc<dyn JwtValidator>> {
    fn from_ref(state: &AppState) -> Self {
        state.jwt_validator.clone()
    }
}
