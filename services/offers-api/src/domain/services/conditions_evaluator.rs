use crate::domain::models::OfferConditionsV1;
use crate::domain::services::schedule::is_within_schedule;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Structured rejection reason returned by a composable condition rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConditionRejection {
    ScheduleMismatch,
}

/// Evaluation context passed through the composable condition pipeline.
#[derive(Debug, Clone)]
pub struct EvaluationContext<'a> {
    pub now: DateTime<Utc>,
    pub schedule_at: DateTime<Utc>,
    pub client_id: Option<Uuid>,
    pub eligible_subtotal: i64,
    pub total_subtotal: i64,
    pub eligible_quantity: i64,
    pub conditions: &'a OfferConditionsV1,
}

/// Extensible condition rule strategy.
///
/// New rules (`min_quantity`, `first_purchase_only`, `customer_segments`, etc.) can be added
/// to the pipeline in future versions without breaking existing schema or evaluator contracts.
pub trait ConditionRule: Send + Sync {
    fn name(&self) -> &'static str;
    fn evaluate(
        &self,
        ctx: &EvaluationContext<'_>,
    ) -> Result<Result<(), ConditionRejection>, AppError>;
}

/// V1 built-in rule: evaluates `conditions.schedule` (Happy Hour / day-of-week windows).
pub struct ScheduleConditionRule;

impl ConditionRule for ScheduleConditionRule {
    fn name(&self) -> &'static str {
        "schedule"
    }

    fn evaluate(
        &self,
        ctx: &EvaluationContext<'_>,
    ) -> Result<Result<(), ConditionRejection>, AppError> {
        let Some(schedule) = &ctx.conditions.schedule else {
            return Ok(Ok(()));
        };

        if is_within_schedule(schedule, ctx.schedule_at)? {
            Ok(Ok(()))
        } else {
            Ok(Err(ConditionRejection::ScheduleMismatch))
        }
    }
}

/// Runs the v1 composable condition pipeline.
///
/// Returns `Ok(Ok(()))` when all conditions pass, or `Ok(Err(reason))` on the first failing rule.
pub fn evaluate_conditions(
    ctx: &EvaluationContext<'_>,
) -> Result<Result<(), ConditionRejection>, AppError> {
    let rules: [&dyn ConditionRule; 1] = [&ScheduleConditionRule];
    for rule in rules {
        if let Err(rejection) = rule.evaluate(ctx)? {
            return Ok(Err(rejection));
        }
    }
    Ok(Ok(()))
}
