use crate::application::rbac::{require_offers_read, require_offers_write};
use crate::domain::models::offer::{
    normalize_and_validate_coupon_code, validate_offer_targets, CURRENT_CONDITIONS_VERSION,
};
use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferTargetInput, OfferType, PublicActiveOffer,
};
use crate::domain::repositories::{CreateOfferData, OfferRepository, UpdateOfferData};
use crate::domain::services::validate_offer_conditions;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::{CurrencyCode, MAX_TAX_RATE_BPS};
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

fn default_currency() -> String {
    "CLP".to_string()
}

fn default_conditions_version() -> i16 {
    CURRENT_CONDITIONS_VERSION
}

fn default_true() -> bool {
    true
}

fn default_empty_object() -> serde_json::Value {
    serde_json::json!({})
}

/// Helper deserializer for double-option PATCH fields (`absent` = `None`, `null` = `Some(None)`, `val` = `Some(Some(val))`).
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

/// Command payload for `POST /v1/offers`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateOfferCommand {
    pub offer_type: OfferType,
    #[serde(default)]
    pub code: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub discount_type: DiscountType,
    pub discount_value: i64,
    #[serde(default)]
    pub max_discount_amount: Option<i64>,
    #[serde(default = "default_currency")]
    pub currency: String,
    pub starts_at: DateTime<Utc>,
    #[serde(default)]
    pub ends_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub min_subtotal_amount: i64,
    #[serde(default)]
    pub max_redemptions: Option<i32>,
    #[serde(default)]
    pub max_redemptions_per_client: Option<i32>,
    #[serde(default = "default_conditions_version")]
    pub conditions_version: i16,
    #[serde(default)]
    pub conditions: OfferConditionsV1,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub is_stackable: bool,
    #[serde(default)]
    pub is_public: bool,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default = "default_empty_object")]
    pub metadata: serde_json::Value,
    pub targets: Vec<OfferTargetInput>,
}

/// Command payload for `PATCH /v1/offers/{id}`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateOfferCommand {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<String>)]
    pub description: Option<Option<String>>,
    #[serde(default)]
    pub discount_type: Option<DiscountType>,
    #[serde(default)]
    pub discount_value: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<i64>)]
    pub max_discount_amount: Option<Option<i64>>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub starts_at: Option<DateTime<Utc>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<DateTime<Utc>>)]
    pub ends_at: Option<Option<DateTime<Utc>>>,
    #[serde(default)]
    pub min_subtotal_amount: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<i32>)]
    pub max_redemptions: Option<Option<i32>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    #[schema(value_type = Option<i32>)]
    pub max_redemptions_per_client: Option<Option<i32>>,
    #[serde(default)]
    pub conditions_version: Option<i16>,
    #[serde(default)]
    pub conditions: Option<OfferConditionsV1>,
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default)]
    pub is_stackable: Option<bool>,
    #[serde(default)]
    pub is_public: Option<bool>,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
    #[serde(default)]
    pub targets: Option<Vec<OfferTargetInput>>,
}

/// Public active promotions bundle paired with a deterministic strong `ETag`.
#[derive(Debug, Clone)]
pub struct PublicActiveOffersBundle {
    pub offers: Vec<PublicActiveOffer>,
    pub etag: String,
}

#[allow(clippy::too_many_arguments)]
fn validate_offer_invariants(
    offer_type: OfferType,
    name: &str,
    discount_type: DiscountType,
    discount_value: i64,
    max_discount_amount: Option<i64>,
    currency: &str,
    starts_at: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
    min_subtotal_amount: i64,
    max_redemptions: Option<i32>,
    max_redemptions_per_client: Option<i32>,
    conditions_version: i16,
    conditions: &OfferConditionsV1,
    is_public: bool,
    metadata: &serde_json::Value,
) -> Result<String, AppError> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() || trimmed_name.len() > 160 {
        return Err(AppError::validation(
            "Invalid offer name",
            [ValidationErrorDetail::new(
                "name",
                "name must be between 1 and 160 characters",
            )],
        ));
    }

    let parsed_currency = CurrencyCode::parse(currency)?;

    if discount_value <= 0 {
        return Err(AppError::validation(
            "Invalid discount_value",
            [ValidationErrorDetail::new(
                "discount_value",
                "discount_value must be > 0",
            )],
        ));
    }

    match discount_type {
        DiscountType::PercentageBps => {
            if discount_value > i64::from(MAX_TAX_RATE_BPS) {
                return Err(AppError::validation(
                    "Invalid percentage discount",
                    [ValidationErrorDetail::new(
                        "discount_value",
                        format!(
                            "PERCENTAGE_BPS discount_value must be between 1 and {MAX_TAX_RATE_BPS}"
                        ),
                    )],
                ));
            }
            if let Some(cap) = max_discount_amount {
                if cap <= 0 {
                    return Err(AppError::validation(
                        "Invalid max_discount_amount",
                        [ValidationErrorDetail::new(
                            "max_discount_amount",
                            "max_discount_amount must be > 0 when specified",
                        )],
                    ));
                }
            }
        }
        DiscountType::FixedAmount => {
            if max_discount_amount.is_some() {
                return Err(AppError::validation(
                    "Invalid max_discount_amount",
                    [ValidationErrorDetail::new(
                        "max_discount_amount",
                        "max_discount_amount is only valid for PERCENTAGE_BPS discounts",
                    )],
                ));
            }
        }
    }

    if let Some(end) = ends_at {
        if end <= starts_at {
            return Err(AppError::validation(
                "Invalid validity window",
                [ValidationErrorDetail::new(
                    "ends_at",
                    "ends_at must be strictly later than starts_at",
                )],
            ));
        }
    }

    if min_subtotal_amount < 0 {
        return Err(AppError::validation(
            "Invalid min_subtotal_amount",
            [ValidationErrorDetail::new(
                "min_subtotal_amount",
                "min_subtotal_amount must be >= 0",
            )],
        ));
    }

    if let Some(max_r) = max_redemptions {
        if max_r <= 0 {
            return Err(AppError::validation(
                "Invalid max_redemptions",
                [ValidationErrorDetail::new(
                    "max_redemptions",
                    "max_redemptions must be > 0 when specified",
                )],
            ));
        }
    }

    if let Some(max_c) = max_redemptions_per_client {
        if max_c <= 0 {
            return Err(AppError::validation(
                "Invalid max_redemptions_per_client",
                [ValidationErrorDetail::new(
                    "max_redemptions_per_client",
                    "max_redemptions_per_client must be > 0 when specified",
                )],
            ));
        }
    }

    if conditions_version != CURRENT_CONDITIONS_VERSION {
        return Err(AppError::validation(
            "Unsupported conditions_version",
            [ValidationErrorDetail::new(
                "conditions_version",
                format!("Only conditions_version = {CURRENT_CONDITIONS_VERSION} is supported"),
            )],
        ));
    }

    validate_offer_conditions(conditions)?;

    if offer_type == OfferType::Coupon && is_public {
        return Err(AppError::validation(
            "Coupons cannot be public",
            [ValidationErrorDetail::new(
                "is_public",
                "COUPON offers must have is_public = false (only PROMOTION offers can be public)",
            )],
        ));
    }

    if !metadata.is_object() {
        return Err(AppError::validation(
            "Invalid metadata",
            [ValidationErrorDetail::new(
                "metadata",
                "metadata must be a JSON object",
            )],
        ));
    }

    Ok(parsed_currency.into_inner())
}

pub async fn create_offer(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    cmd: CreateOfferCommand,
) -> Result<Offer, AppError> {
    require_offers_write(ctx)?;

    let normalized_code = match cmd.offer_type {
        OfferType::Coupon => {
            let raw = cmd.code.as_deref().ok_or_else(|| {
                AppError::validation(
                    "Missing coupon code",
                    [ValidationErrorDetail::new(
                        "code",
                        "code is required when offer_type is COUPON",
                    )],
                )
            })?;
            Some(normalize_and_validate_coupon_code(raw)?)
        }
        OfferType::Promotion => {
            if cmd.code.is_some() {
                return Err(AppError::validation(
                    "Unexpected coupon code",
                    [ValidationErrorDetail::new(
                        "code",
                        "code must be null when offer_type is PROMOTION",
                    )],
                ));
            }
            None
        }
    };

    validate_offer_targets(&cmd.targets)?;

    let currency = validate_offer_invariants(
        cmd.offer_type,
        &cmd.name,
        cmd.discount_type,
        cmd.discount_value,
        cmd.max_discount_amount,
        &cmd.currency,
        cmd.starts_at,
        cmd.ends_at,
        cmd.min_subtotal_amount,
        cmd.max_redemptions,
        cmd.max_redemptions_per_client,
        cmd.conditions_version,
        &cmd.conditions,
        cmd.is_public,
        &cmd.metadata,
    )?;

    let data = CreateOfferData {
        offer_type: cmd.offer_type,
        code: normalized_code,
        name: cmd.name.trim().to_string(),
        description: cmd
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty()),
        discount_type: cmd.discount_type,
        discount_value: cmd.discount_value,
        max_discount_amount: cmd.max_discount_amount,
        currency,
        starts_at: cmd.starts_at,
        ends_at: cmd.ends_at,
        min_subtotal_amount: cmd.min_subtotal_amount,
        max_redemptions: cmd.max_redemptions,
        max_redemptions_per_client: cmd.max_redemptions_per_client,
        conditions_version: cmd.conditions_version,
        conditions: cmd.conditions,
        priority: cmd.priority,
        is_stackable: cmd.is_stackable,
        is_public: cmd.is_public,
        is_active: cmd.is_active,
        metadata: cmd.metadata,
        targets: cmd.targets,
    };

    repo.create(ctx.tenant_id, data).await
}

pub async fn get_offer(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<Offer, AppError> {
    require_offers_read(ctx)?;
    repo.find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Offer {id} not found")))
}

pub async fn update_offer(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateOfferCommand,
) -> Result<Offer, AppError> {
    let (updated, _) = update_offer_with_previous(repo, ctx, id, cmd).await?;
    Ok(updated)
}

/// Updates an existing offer and returns `(updated_offer, previous_offer)` so handlers can
/// decide selectively whether public-promotion Deploy Hooks should be dispatched.
pub async fn update_offer_with_previous(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    id: Uuid,
    cmd: UpdateOfferCommand,
) -> Result<(Offer, Offer), AppError> {
    require_offers_write(ctx)?;

    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Offer {id} not found")))?;
    let previous = existing.clone();

    if let Some(ref targets) = cmd.targets {
        validate_offer_targets(targets)?;
    }

    let name = cmd.name.unwrap_or(existing.name);
    let description = match cmd.description {
        Some(opt) => opt.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()),
        None => existing.description,
    };
    let discount_type = cmd.discount_type.unwrap_or(existing.discount_type);
    let discount_value = cmd.discount_value.unwrap_or(existing.discount_value);
    let max_discount_amount = match cmd.max_discount_amount {
        Some(opt) => opt,
        None => existing.max_discount_amount,
    };
    let currency_raw = cmd.currency.unwrap_or(existing.currency);
    let starts_at = cmd.starts_at.unwrap_or(existing.starts_at);
    let ends_at = match cmd.ends_at {
        Some(opt) => opt,
        None => existing.ends_at,
    };
    let min_subtotal_amount = cmd
        .min_subtotal_amount
        .unwrap_or(existing.min_subtotal_amount);
    let max_redemptions = match cmd.max_redemptions {
        Some(opt) => opt,
        None => existing.max_redemptions,
    };
    let max_redemptions_per_client = match cmd.max_redemptions_per_client {
        Some(opt) => opt,
        None => existing.max_redemptions_per_client,
    };
    let conditions_version = cmd
        .conditions_version
        .unwrap_or(existing.conditions_version);
    let conditions = cmd.conditions.unwrap_or(existing.conditions);
    let priority = cmd.priority.unwrap_or(existing.priority);
    let is_stackable = cmd.is_stackable.unwrap_or(existing.is_stackable);
    let is_public = cmd.is_public.unwrap_or(existing.is_public);
    let is_active = cmd.is_active.unwrap_or(existing.is_active);
    let metadata = cmd.metadata.unwrap_or(existing.metadata);

    let currency = validate_offer_invariants(
        existing.offer_type,
        &name,
        discount_type,
        discount_value,
        max_discount_amount,
        &currency_raw,
        starts_at,
        ends_at,
        min_subtotal_amount,
        max_redemptions,
        max_redemptions_per_client,
        conditions_version,
        &conditions,
        is_public,
        &metadata,
    )?;

    let data = UpdateOfferData {
        name: name.trim().to_string(),
        description,
        discount_type,
        discount_value,
        max_discount_amount,
        currency,
        starts_at,
        ends_at,
        min_subtotal_amount,
        max_redemptions,
        max_redemptions_per_client,
        conditions_version,
        conditions,
        priority,
        is_stackable,
        is_public,
        is_active,
        metadata,
        targets: cmd.targets,
    };

    let updated = repo.update(ctx.tenant_id, id, data).await?;
    Ok((updated, previous))
}

pub async fn delete_offer(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<(), AppError> {
    let _ = delete_offer_with_previous(repo, ctx, id).await?;
    Ok(())
}

/// Soft-deletes an offer and returns the previously stored offer so handlers can
/// dispatch Deploy Hooks only when a public automatic promotion was removed.
pub async fn delete_offer_with_previous(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    id: Uuid,
) -> Result<Offer, AppError> {
    require_offers_write(ctx)?;
    let existing = repo
        .find_by_id(ctx.tenant_id, id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Offer {id} not found")))?;
    let deleted = repo.soft_delete(ctx.tenant_id, id).await?;
    if !deleted {
        return Err(AppError::NotFound(format!("Offer {id} not found")));
    }
    Ok(existing)
}

pub async fn search_offers(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
    criteria: &Criteria,
) -> Result<(Vec<Offer>, u64), AppError> {
    require_offers_read(ctx)?;
    repo.search(ctx.tenant_id, criteria).await
}

pub async fn list_public_active_offers(
    repo: &dyn OfferRepository,
    ctx: &TenantContext,
) -> Result<PublicActiveOffersBundle, AppError> {
    require_offers_read(ctx)?;
    let offers = repo.list_public_active(ctx.tenant_id, Utc::now()).await?;
    let etag = compute_public_offers_etag(&offers)?;
    Ok(PublicActiveOffersBundle { offers, etag })
}

/// Computes a deterministic strong ETag (quoted SHA-256 hex) for the public active offers list.
pub fn compute_public_offers_etag(offers: &[PublicActiveOffer]) -> Result<String, AppError> {
    let bytes = serde_json::to_vec(offers).map_err(|e| {
        AppError::InternalServerError(format!("Failed to serialize offers for ETag: {e}"))
    })?;
    let digest = Sha256::digest(&bytes);
    Ok(format!("\"{}\"", hex::encode(digest)))
}
