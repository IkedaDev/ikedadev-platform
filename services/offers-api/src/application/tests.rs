use crate::application::rbac::{require_offers_read, require_offers_redeem, require_offers_write};
use crate::application::use_cases::offer_use_cases::compute_public_offers_etag;
use crate::domain::models::{
    DiscountType, Offer, OfferConditionsV1, OfferSchedule, OfferTarget, OfferType,
    PublicActiveOffer, ScheduleWindow, TargetScopeType,
};
use crate::domain::repositories::OfferRedemptionCounts;
use crate::domain::services::{
    calculate_offer_discount, evaluate_offers, is_within_schedule, validate_offer_conditions,
    validate_redeem_schedule_at, CouponStatus, EvaluationInput, EvaluationLineInput,
};
use chrono::{DateTime, Duration, TimeZone, Utc};
use ikeda_core::tenant::TenantContext;
use std::collections::HashMap;
use uuid::Uuid;

fn make_offer(
    offer_type: OfferType,
    code: Option<&str>,
    discount_type: DiscountType,
    discount_value: i64,
    priority: i32,
    is_stackable: bool,
) -> Offer {
    let now = Utc::now();
    Offer {
        id: Uuid::new_v4(),
        tenant_id: Uuid::new_v4(),
        offer_type,
        code: code.map(ToString::to_string),
        name: "Test Offer".to_string(),
        description: None,
        discount_type,
        discount_value,
        max_discount_amount: None,
        currency: "CLP".to_string(),
        starts_at: now - Duration::days(1),
        ends_at: Some(now + Duration::days(30)),
        min_subtotal_amount: 0,
        max_redemptions: None,
        max_redemptions_per_client: None,
        conditions_version: 1,
        conditions: OfferConditionsV1::default(),
        priority,
        is_stackable,
        is_public: offer_type == OfferType::Promotion,
        is_active: true,
        metadata: serde_json::json!({}),
        targets: vec![OfferTarget {
            id: Uuid::new_v4(),
            scope_type: TargetScopeType::All,
            target_id: None,
        }],
        created_at: now,
        updated_at: now,
        deleted_at: None,
    }
}

#[test]
fn test_schedule_validation_accepts_valid_and_24_00_split_night() {
    let cond = OfferConditionsV1 {
        schedule: Some(OfferSchedule {
            timezone: "America/Santiago".to_string(),
            windows: vec![
                ScheduleWindow {
                    days: vec![2, 3, 4], // Tue-Thu
                    start: "10:00".to_string(),
                    end: "14:00".to_string(),
                },
                ScheduleWindow {
                    days: vec![5], // Fri night split
                    start: "22:00".to_string(),
                    end: "24:00".to_string(),
                },
                ScheduleWindow {
                    days: vec![6], // Sat early morning
                    start: "00:00".to_string(),
                    end: "02:00".to_string(),
                },
            ],
        }),
    };
    assert!(validate_offer_conditions(&cond).is_ok());
}

#[test]
fn test_schedule_validation_rejects_overlap_bad_tz_and_unknown_fields() {
    // Unknown field rejected by serde(deny_unknown_fields)
    let raw = serde_json::json!({
        "schedule": {
            "timezone": "UTC",
            "windows": [{ "days": [1], "start": "10:00", "end": "12:00" }]
        },
        "rogue_field": true
    });
    assert!(serde_json::from_value::<OfferConditionsV1>(raw).is_err());

    // Invalid timezone
    let bad_tz = OfferConditionsV1 {
        schedule: Some(OfferSchedule {
            timezone: "Mars/Olympus".to_string(),
            windows: vec![ScheduleWindow {
                days: vec![1],
                start: "10:00".to_string(),
                end: "12:00".to_string(),
            }],
        }),
    };
    assert!(validate_offer_conditions(&bad_tz).is_err());

    // Overlapping windows on Tuesday (day 2)
    let overlap = OfferConditionsV1 {
        schedule: Some(OfferSchedule {
            timezone: "America/Santiago".to_string(),
            windows: vec![
                ScheduleWindow {
                    days: vec![1, 2],
                    start: "10:00".to_string(),
                    end: "14:00".to_string(),
                },
                ScheduleWindow {
                    days: vec![2, 3],
                    start: "13:30".to_string(),
                    end: "16:00".to_string(),
                },
            ],
        }),
    };
    assert!(validate_offer_conditions(&overlap).is_err());

    // 24:00 as start is forbidden
    let bad_start = OfferConditionsV1 {
        schedule: Some(OfferSchedule {
            timezone: "UTC".to_string(),
            windows: vec![ScheduleWindow {
                days: vec![1],
                start: "24:00".to_string(),
                end: "24:00".to_string(),
            }],
        }),
    };
    assert!(validate_offer_conditions(&bad_start).is_err());

    // More than 28 windows rejected
    let too_many = OfferConditionsV1 {
        schedule: Some(OfferSchedule {
            timezone: "UTC".to_string(),
            windows: (0..29)
                .map(|_| ScheduleWindow {
                    days: vec![1],
                    start: "00:00".to_string(),
                    end: "00:10".to_string(),
                })
                .collect(),
        }),
    };
    assert!(validate_offer_conditions(&too_many).is_err());
}

#[test]
fn test_schedule_dst_america_santiago_winter_and_summer() {
    // Happy Hour: Tue-Thu 10:00..14:00 in America/Santiago
    let sched = OfferSchedule {
        timezone: "America/Santiago".to_string(),
        windows: vec![ScheduleWindow {
            days: vec![2, 3, 4],
            start: "10:00".to_string(),
            end: "14:00".to_string(),
        }],
    };

    // Winter in Chile (June = UTC-4): Tue 2026-06-09 10:00 local == 14:00 UTC
    let winter_in = Utc.with_ymd_and_hms(2026, 6, 9, 14, 0, 0).unwrap();
    let winter_end_exclusive = Utc.with_ymd_and_hms(2026, 6, 9, 18, 0, 0).unwrap(); // 14:00 local (exclusive!)
    assert!(is_within_schedule(&sched, winter_in).unwrap());
    assert!(!is_within_schedule(&sched, winter_end_exclusive).unwrap());

    // Summer in Chile (December = UTC-3): Tue 2026-12-22 10:00 local == 13:00 UTC
    let summer_in = Utc.with_ymd_and_hms(2026, 12, 22, 13, 0, 0).unwrap();
    let summer_before = Utc.with_ymd_and_hms(2026, 12, 22, 12, 59, 59).unwrap(); // 09:59:59 local
    assert!(is_within_schedule(&sched, summer_in).unwrap());
    assert!(!is_within_schedule(&sched, summer_before).unwrap());

    // Chile DST fall-back (first Saturday of April 2026: 2026-04-04 23:59 -> 2026-04-05 00:00 repeats 23:00..23:59)
    let night_sched = OfferSchedule {
        timezone: "America/Santiago".to_string(),
        windows: vec![ScheduleWindow {
            days: vec![6], // Saturday
            start: "23:00".to_string(),
            end: "24:00".to_string(),
        }],
    };
    // Both UTC instants around the repeated 23:30 local hour resolve cleanly without panic
    let dst_first = Utc.with_ymd_and_hms(2026, 4, 5, 2, 30, 0).unwrap(); // 23:30 UTC-3 Sat
    let dst_second = Utc.with_ymd_and_hms(2026, 4, 5, 3, 30, 0).unwrap(); // 23:30 UTC-4 Sat
    assert!(is_within_schedule(&night_sched, dst_first).unwrap());
    assert!(is_within_schedule(&night_sched, dst_second).unwrap());
}

#[test]
fn test_redeem_schedule_at_anti_backdating_window() {
    let now = Utc::now();
    assert!(validate_redeem_schedule_at(now, now).is_ok());
    assert!(validate_redeem_schedule_at(now - Duration::minutes(4), now).is_ok());
    assert!(validate_redeem_schedule_at(now + Duration::days(30), now).is_ok());
    // Backdating > 5m rejected
    assert!(validate_redeem_schedule_at(now - Duration::minutes(10), now).is_err());
    // Too far in future (> 365d) rejected
    assert!(validate_redeem_schedule_at(now + Duration::days(366), now).is_err());
}

#[test]
fn test_hamilton_distribution_conserves_exact_integer_units() {
    // Fixed 100 CLP discount across 3 equal lines of 1000 CLP each -> 34, 33, 33 (sum = 100)
    let offer = make_offer(
        OfferType::Promotion,
        None,
        DiscountType::FixedAmount,
        100,
        10,
        false,
    );
    let alloc = calculate_offer_discount(&offer, &[(0, 1000), (1, 1000), (2, 1000)]).unwrap();
    assert_eq!(alloc.total_discount, 100);
    assert_eq!(alloc.per_line, vec![(0, 34), (1, 33), (2, 33)]);
    let sum: i64 = alloc.per_line.iter().map(|(_, a)| *a).sum();
    assert_eq!(sum, alloc.total_discount);

    // Fixed discount exceeding subtotal is capped at subtotal (never negative)
    let huge = make_offer(
        OfferType::Promotion,
        None,
        DiscountType::FixedAmount,
        50_000,
        10,
        false,
    );
    let capped = calculate_offer_discount(&huge, &[(0, 1_500), (1, 2_500)]).unwrap();
    assert_eq!(capped.total_discount, 4_000);
    assert_eq!(capped.per_line, vec![(0, 1_500), (1, 2_500)]);

    // Percentage 15% (1500 bps) with max_discount_amount cap of 2000
    let mut pct = make_offer(
        OfferType::Promotion,
        None,
        DiscountType::PercentageBps,
        1500,
        10,
        false,
    );
    pct.max_discount_amount = Some(2_000);
    let pct_alloc = calculate_offer_discount(&pct, &[(0, 20_000), (1, 10_000)]).unwrap();
    assert_eq!(pct_alloc.total_discount, 2_000);
    let pct_sum: i64 = pct_alloc.per_line.iter().map(|(_, a)| *a).sum();
    assert_eq!(pct_sum, 2_000);
}

#[test]
fn test_per_client_limit_requires_client_id() {
    let mut coupon = make_offer(
        OfferType::Coupon,
        Some("WELCOME10"),
        DiscountType::PercentageBps,
        1000,
        10,
        false,
    );
    coupon.max_redemptions_per_client = Some(1);

    let now = Utc::now();
    let input_anon = EvaluationInput {
        lines: vec![EvaluationLineInput {
            item_id: Uuid::new_v4(),
            variant_id: None,
            category_id: None,
            unit_price: 10_000,
            quantity: 1,
            currency: "CLP".to_string(),
        }],
        coupon_code: Some("WELCOME10".to_string()),
        client_id: None,
        at: now,
        schedule_at: now,
    };

    let res = evaluate_offers(&input_anon, &[], Some(&coupon), &HashMap::new()).unwrap();
    assert_eq!(res.discount_total, 0);
    assert_eq!(res.coupon_status, Some(CouponStatus::ClientRequired));

    // With client_id present and 0 prior redemptions -> Applied
    let mut input_with_client = input_anon;
    input_with_client.client_id = Some(Uuid::new_v4());
    let res_ok = evaluate_offers(&input_with_client, &[], Some(&coupon), &HashMap::new()).unwrap();
    assert_eq!(res_ok.discount_total, 1_000);
    assert_eq!(res_ok.coupon_status, Some(CouponStatus::Applied));

    // With client_id having 1 prior redemption -> LimitReached
    let mut counts = HashMap::new();
    counts.insert(
        coupon.id,
        OfferRedemptionCounts {
            total_applied: 1,
            client_applied: 1,
        },
    );
    let res_limit = evaluate_offers(&input_with_client, &[], Some(&coupon), &counts).unwrap();
    assert_eq!(res_limit.discount_total, 0);
    assert_eq!(res_limit.coupon_status, Some(CouponStatus::LimitReached));
}

#[test]
fn test_stacking_promo_plus_coupon_sequential_and_non_stackable_fallback() {
    let promo = make_offer(
        OfferType::Promotion,
        None,
        DiscountType::PercentageBps,
        2000, // 20% off 10_000 = 2_000 -> remaining 8_000
        10,
        true,
    );
    let coupon = make_offer(
        OfferType::Coupon,
        Some("EXTRA10"),
        DiscountType::PercentageBps,
        1000, // 10% off remaining 8_000 = 800 -> total 2_800
        5,
        true,
    );

    let now = Utc::now();
    let input = EvaluationInput {
        lines: vec![EvaluationLineInput {
            item_id: Uuid::new_v4(),
            variant_id: None,
            category_id: None,
            unit_price: 10_000,
            quantity: 1,
            currency: "CLP".to_string(),
        }],
        coupon_code: Some("EXTRA10".to_string()),
        client_id: None,
        at: now,
        schedule_at: now,
    };

    let stacked = evaluate_offers(
        &input,
        std::slice::from_ref(&promo),
        Some(&coupon),
        &HashMap::new(),
    )
    .unwrap();
    assert_eq!(stacked.discount_total, 2_800);
    assert_eq!(stacked.final_total, 7_200);
    assert_eq!(stacked.applied_offers.len(), 2);
    assert_eq!(stacked.coupon_status, Some(CouponStatus::Applied));
    assert_eq!(stacked.lines[0].discount_amount, 2_800);
    assert_eq!(stacked.lines[0].applied_offer_id, Some(promo.id));

    // When coupon is NOT stackable, only higher-priority promo wins
    let mut non_stack_coupon = coupon;
    non_stack_coupon.is_stackable = false;
    let single =
        evaluate_offers(&input, &[promo], Some(&non_stack_coupon), &HashMap::new()).unwrap();
    assert_eq!(single.discount_total, 2_000);
    assert_eq!(single.applied_offers.len(), 1);
    assert_eq!(single.coupon_status, Some(CouponStatus::NotSelected));
}

#[test]
fn test_rbac_hierarchy_and_etag_determinism() {
    let tid = Uuid::new_v4();
    let reader = TenantContext::new(tid).with_scopes(vec!["offers:read".to_string()]);
    let redeemer = TenantContext::new(tid).with_scopes(vec!["offers:redeem".to_string()]);
    let writer = TenantContext::new(tid).with_scopes(vec!["offers:write".to_string()]);
    let nobody = TenantContext::new(tid);

    assert!(require_offers_read(&reader).is_ok());
    assert!(require_offers_redeem(&reader).is_err());
    assert!(require_offers_write(&reader).is_err());

    assert!(require_offers_read(&redeemer).is_ok());
    assert!(require_offers_redeem(&redeemer).is_ok());
    assert!(require_offers_write(&redeemer).is_err());

    assert!(require_offers_read(&writer).is_ok());
    assert!(require_offers_redeem(&writer).is_ok());
    assert!(require_offers_write(&writer).is_ok());

    assert!(require_offers_read(&nobody).is_err());

    let offer = make_offer(
        OfferType::Promotion,
        None,
        DiscountType::PercentageBps,
        1500,
        1,
        false,
    );
    let pub_offer: PublicActiveOffer = offer.into();
    let etag1 = compute_public_offers_etag(std::slice::from_ref(&pub_offer)).unwrap();
    let etag2 = compute_public_offers_etag(&[pub_offer]).unwrap();
    assert_eq!(etag1, etag2);
    assert!(etag1.starts_with('"') && etag1.ends_with('"'));
    let _: DateTime<Utc> = Utc::now();
}

#[test]
fn test_redeem_request_hash_backwards_compatible_with_optional_expected_totals() {
    use crate::application::rbac::{require_offers_webhooks_read, require_offers_webhooks_write};
    use crate::application::use_cases::redemption_use_cases::compute_redeem_request_hash;
    use crate::domain::models::RedemptionReferenceType;

    let item_id = Uuid::new_v4();
    let lines = vec![EvaluationLineInput {
        item_id,
        variant_id: None,
        category_id: None,
        unit_price: 15_000,
        quantity: 2,
        currency: "CLP".to_string(),
    }];

    let hash_none = compute_redeem_request_hash(
        &lines,
        Some("SAVE10"),
        None,
        RedemptionReferenceType::Order,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let hash_with_expected = compute_redeem_request_hash(
        &lines,
        Some("SAVE10"),
        None,
        RedemptionReferenceType::Order,
        None,
        None,
        Some(3_000),
        Some(27_000),
    )
    .unwrap();
    let hash_with_expected_same = compute_redeem_request_hash(
        &lines,
        Some("SAVE10"),
        None,
        RedemptionReferenceType::Order,
        None,
        None,
        Some(3_000),
        Some(27_000),
    )
    .unwrap();

    assert_ne!(hash_none, hash_with_expected);
    assert_eq!(hash_with_expected, hash_with_expected_same);

    // Webhook RBAC strictly requires offers:webhooks:* or admin (never plain offers:write)
    let tid = Uuid::new_v4();
    let writer = TenantContext::new(tid).with_scopes(vec!["offers:write".to_string()]);
    let hook_reader = TenantContext::new(tid).with_scopes(vec!["offers:webhooks:read".to_string()]);
    let hook_writer =
        TenantContext::new(tid).with_scopes(vec!["offers:webhooks:write".to_string()]);
    let admin = TenantContext::new(tid).with_scopes(vec!["tenant:admin".to_string()]);

    assert!(require_offers_webhooks_read(&writer).is_err());
    assert!(require_offers_webhooks_write(&writer).is_err());
    assert!(require_offers_webhooks_read(&hook_reader).is_ok());
    assert!(require_offers_webhooks_write(&hook_reader).is_err());
    assert!(require_offers_webhooks_read(&hook_writer).is_ok());
    assert!(require_offers_webhooks_write(&hook_writer).is_ok());
    assert!(require_offers_webhooks_write(&admin).is_ok());
}
