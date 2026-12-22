use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferRedemption, OfferTargetInput, OfferType,
    PublicActiveOffer, RedemptionReferenceType,
};
use crate::domain::services::EvaluationLineInput;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use std::collections::HashMap;
use uuid::Uuid;

/// Validated data for creating an offer and its targets atomically.
#[derive(Debug, Clone)]
pub struct CreateOfferData {
    pub offer_type: OfferType,
    pub code: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    pub max_discount_amount: Option<i64>,
    pub currency: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub min_subtotal_amount: i64,
    pub max_redemptions: Option<i32>,
    pub max_redemptions_per_client: Option<i32>,
    pub conditions_version: i16,
    pub conditions: OfferConditionsV1,
    pub priority: i32,
    pub is_stackable: bool,
    pub is_public: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
    pub targets: Vec<OfferTargetInput>,
}

/// Validated patch data for updating an existing offer.
#[derive(Debug, Clone)]
pub struct UpdateOfferData {
    pub name: String,
    pub description: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    pub max_discount_amount: Option<i64>,
    pub currency: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    pub min_subtotal_amount: i64,
    pub max_redemptions: Option<i32>,
    pub max_redemptions_per_client: Option<i32>,
    pub conditions_version: i16,
    pub conditions: OfferConditionsV1,
    pub priority: i32,
    pub is_stackable: bool,
    pub is_public: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
    pub targets: Option<Vec<OfferTargetInput>>,
}

/// Usage counts (`APPLIED` only) for an offer, used by pure evaluation and transactional redeem.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OfferRedemptionCounts {
    pub total_applied: i64,
    pub client_applied: i64,
}

/// Input to execute an atomic transactional redemption under `SELECT ... FOR UPDATE`.
#[derive(Debug, Clone)]
pub struct RedemptionExecutionInput {
    pub idempotency_key: String,
    pub request_hash: String,
    pub lines: Vec<EvaluationLineInput>,
    pub coupon_code: Option<String>,
    pub client_id: Option<Uuid>,
    pub reference_type: RedemptionReferenceType,
    pub reference_id: Option<Uuid>,
    pub server_now: DateTime<Utc>,
    pub schedule_at: Option<DateTime<Utc>>,
    pub expected_discount_total: Option<i64>,
    pub expected_final_total: Option<i64>,
    pub metadata: serde_json::Value,
}

/// Output of an atomic transactional redemption (either newly applied or idempotently replayed).
#[derive(Debug, Clone)]
pub struct RedemptionExecutionResult {
    pub replayed: bool,
    pub redemptions: Vec<OfferRedemption>,
}

/// Domain repository port for `offers`, `offer_targets`, and `offer_redemptions`.
#[async_trait]
pub trait OfferRepository: Send + Sync {
    async fn create(&self, tenant_id: Uuid, data: CreateOfferData) -> Result<Offer, AppError>;

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Offer>, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        data: UpdateOfferData,
    ) -> Result<Offer, AppError>;

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<Offer>, u64), AppError>;

    /// Lists public automatic promotions valid at `now` (`offer_type = 'PROMOTION'`, `is_public = true`,
    /// `is_active = true`, `starts_at <= now` and `(ends_at IS NULL OR ends_at > now)`).
    async fn list_public_active(
        &self,
        tenant_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<Vec<PublicActiveOffer>, AppError>;

    /// Loads candidate offers (active promotions + optional matching coupon) for pure `/evaluate`,
    /// along with current `APPLIED` redemption counts.
    async fn load_evaluation_candidates(
        &self,
        tenant_id: Uuid,
        currency: &str,
        coupon_code: Option<&str>,
        client_id: Option<Uuid>,
    ) -> Result<
        (
            Vec<Offer>,
            Option<Offer>,
            HashMap<Uuid, OfferRedemptionCounts>,
        ),
        AppError,
    >;

    /// Executes an atomic transactional redemption:
    /// 1. Checks `Idempotency-Key` (returns existing redemptions on identical `request_hash`,
    ///    or `409 Conflict` if payload differs).
    /// 2. Locks candidate `offers` rows with `ORDER BY id ASC FOR UPDATE` to prevent deadlocks
    ///    and concurrent limit bypasses.
    /// 3. Re-evaluates eligibility, schedule, and limits inside the transaction.
    /// 4. Persists `offer_redemptions` snapshots and commits atomically.
    async fn execute_redemption(
        &self,
        tenant_id: Uuid,
        input: RedemptionExecutionInput,
    ) -> Result<RedemptionExecutionResult, AppError>;

    /// Reverses an `APPLIED` redemption (`status = 'REVERSED'`, `reversed_at = NOW()`),
    /// freeing quota without deleting ledger history.
    async fn reverse_redemption(
        &self,
        tenant_id: Uuid,
        redemption_id: Uuid,
    ) -> Result<OfferRedemption, AppError>;

    /// Lists paginated redemptions for a given offer.
    async fn list_redemptions_by_offer(
        &self,
        tenant_id: Uuid,
        offer_id: Uuid,
        page: u32,
        limit: u32,
    ) -> Result<(Vec<OfferRedemption>, u64), AppError>;
}
