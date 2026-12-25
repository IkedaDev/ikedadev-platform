mod offers;
mod redemptions;
mod rows;

use crate::domain::models::{Offer, OfferRedemption, PublicActiveOffer};
use crate::domain::repositories::{
    CreateOfferData, OfferRedemptionCounts, OfferRepository, RedemptionExecutionInput,
    RedemptionExecutionResult, UpdateOfferData,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

/// PostgreSQL/SQLx implementation of OfferRepository with strict RLS and transactional locking.
pub struct SqlxOfferRepository {
    pub(super) pool: PgPool,
}

impl SqlxOfferRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl OfferRepository for SqlxOfferRepository {
    async fn create(&self, tenant_id: Uuid, data: CreateOfferData) -> Result<Offer, AppError> {
        self.create_offer(tenant_id, data).await
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Offer>, AppError> {
        self.find_offer_by_id(tenant_id, id).await
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateOfferData,
    ) -> Result<Offer, AppError> {
        self.update_offer(tenant_id, id, data).await
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        self.soft_delete_offer(tenant_id, id).await
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Offer>, u64), AppError> {
        self.search_offers(tenant_id, criteria).await
    }

    async fn list_public_active(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<Vec<PublicActiveOffer>, AppError> {
        self.list_public_active_offers(tenant_id, now).await
    }

    async fn load_evaluation_candidates(
        &self,
        tenant_id: Uuid,
        currency: &str,
        coupon_code_normalized: Option<&str>,
        client_id: Option<Uuid>,
    ) -> Result<
        (
            Vec<Offer>,
            Option<Offer>,
            HashMap<Uuid, OfferRedemptionCounts>,
        ),
        AppError,
    > {
        self.load_offer_evaluation_candidates(
            tenant_id,
            currency,
            coupon_code_normalized,
            client_id,
        )
        .await
    }

    async fn execute_redemption(
        &self,
        tenant_id: Uuid,
        input: RedemptionExecutionInput,
    ) -> Result<RedemptionExecutionResult, AppError> {
        self.execute_offer_redemption(tenant_id, input).await
    }

    async fn reverse_redemption(
        &self,
        tenant_id: Uuid,
        redemption_id: Uuid,
    ) -> Result<OfferRedemption, AppError> {
        self.reverse_offer_redemption(tenant_id, redemption_id)
            .await
    }

    async fn list_redemptions_by_offer(
        &self,
        tenant_id: Uuid,
        offer_id: Uuid,
        page: u32,
        per_page: u32,
    ) -> Result<(Vec<OfferRedemption>, u64), AppError> {
        self.list_offer_redemptions(tenant_id, offer_id, page, per_page)
            .await
    }
}
