pub mod conditions_evaluator;
pub mod discount_strategy;
pub mod offer_evaluator;
pub mod schedule;

pub use conditions_evaluator::{
    evaluate_conditions, ConditionRejection, ConditionRule, EvaluationContext,
};
pub use discount_strategy::{calculate_offer_discount, DiscountAllocation};
pub use offer_evaluator::{
    evaluate_offers, AppliedOfferLineBreakdown, AppliedOfferSummary, CouponStatus, EvaluatedLine,
    EvaluationInput, EvaluationLineInput, OfferEvaluationResult, MAX_EVALUATION_LINES,
};
pub use schedule::{
    is_within_schedule, parse_hhmm, validate_offer_conditions, validate_redeem_schedule_at,
    REDEEM_SCHEDULE_MAX_FUTURE_DAYS, REDEEM_SCHEDULE_MAX_PAST_MINUTES,
};
