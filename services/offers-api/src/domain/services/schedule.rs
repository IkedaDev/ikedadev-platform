use crate::domain::models::{
    OfferConditionsV1, OfferSchedule, MAX_CONDITIONS_JSON_BYTES, MAX_SCHEDULE_WINDOWS,
};
use chrono::{DateTime, Datelike, Duration, Timelike, Utc};
use chrono_tz::Tz;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use std::collections::{HashMap, HashSet};

/// Maximum allowed clock-skew tolerance into the past for `schedule_at` on `/redeem` (5 minutes).
pub const REDEEM_SCHEDULE_MAX_PAST_MINUTES: i64 = 5;

/// Maximum allowed future horizon for `schedule_at` on `/redeem` (365 days).
pub const REDEEM_SCHEDULE_MAX_FUTURE_DAYS: i64 = 365;

/// Parses a strict `HH:MM` string into minutes since midnight (`0..=1440`).
/// `"24:00"` is accepted only when `allow_end_of_day` is `true`.
pub fn parse_hhmm(raw: &str, allow_end_of_day: bool) -> Result<u16, AppError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return Err(AppError::validation(
            "Invalid schedule time format",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                format!("Invalid time '{raw}': expected strict HH:MM format"),
            )],
        ));
    }

    let hh: u16 = raw[0..2].parse().map_err(|_| {
        AppError::validation(
            "Invalid schedule hour",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                format!("Invalid hour in '{raw}': expected HH:MM"),
            )],
        )
    })?;
    let mm: u16 = raw[3..5].parse().map_err(|_| {
        AppError::validation(
            "Invalid schedule minute",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                format!("Invalid minute in '{raw}': expected HH:MM"),
            )],
        )
    })?;

    if hh == 24 && mm == 0 && allow_end_of_day {
        return Ok(24 * 60);
    }
    if hh > 23 || mm > 59 {
        return Err(AppError::validation(
            "Schedule time out of range",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                format!(
                    "Time '{raw}' is out of range (expected 00:00..=23:59{})",
                    if allow_end_of_day { " or 24:00" } else { "" }
                ),
            )],
        ));
    }

    Ok(hh * 60 + mm)
}

/// Validates `OfferConditionsV1` strictly:
/// - Serialized JSON payload `<= 8 KiB`
/// - Valid IANA timezone via `chrono-tz`
/// - `1..=28` windows, ISO weekdays `1..=7` without duplicates
/// - Semi-open intervals `[start, end)` with `start < end` (`"24:00"` allowed only as `end`)
/// - Non-overlapping intervals per weekday
pub fn validate_offer_conditions(conditions: &OfferConditionsV1) -> Result<(), AppError> {
    let serialized = serde_json::to_vec(conditions)
        .map_err(|e| AppError::BadRequest(format!("Failed to serialize offer conditions: {e}")))?;
    if serialized.len() > MAX_CONDITIONS_JSON_BYTES {
        return Err(AppError::validation(
            "Conditions payload too large",
            [ValidationErrorDetail::new(
                "conditions",
                format!(
                    "conditions JSON exceeds maximum size of {MAX_CONDITIONS_JSON_BYTES} bytes"
                ),
            )],
        ));
    }

    if let Some(schedule) = &conditions.schedule {
        validate_offer_schedule(schedule)?;
    }

    Ok(())
}

/// Validates an `OfferSchedule` block.
pub fn validate_offer_schedule(schedule: &OfferSchedule) -> Result<(), AppError> {
    let tz_trimmed = schedule.timezone.trim();
    if tz_trimmed.is_empty() || tz_trimmed.parse::<Tz>().is_err() {
        return Err(AppError::validation(
            "Invalid IANA timezone",
            [ValidationErrorDetail::new(
                "conditions.schedule.timezone",
                format!(
                    "Invalid IANA timezone '{}' (expected e.g. 'America/Santiago' or 'UTC')",
                    schedule.timezone
                ),
            )],
        ));
    }

    if schedule.windows.is_empty() {
        return Err(AppError::validation(
            "Empty schedule windows",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                "schedule.windows must contain at least one time window",
            )],
        ));
    }
    if schedule.windows.len() > MAX_SCHEDULE_WINDOWS {
        return Err(AppError::validation(
            "Too many schedule windows",
            [ValidationErrorDetail::new(
                "conditions.schedule.windows",
                format!("schedule.windows cannot exceed {MAX_SCHEDULE_WINDOWS} entries"),
            )],
        ));
    }

    let mut by_day: HashMap<u8, Vec<(u16, u16)>> = HashMap::with_capacity(7);

    for (idx, win) in schedule.windows.iter().enumerate() {
        if win.days.is_empty() {
            return Err(AppError::validation(
                "Empty days in schedule window",
                [ValidationErrorDetail::new(
                    format!("conditions.schedule.windows[{idx}].days"),
                    "Each schedule window must include at least one ISO weekday (1=Mon..7=Sun)",
                )],
            ));
        }

        let start_min = parse_hhmm(&win.start, false)?;
        let end_min = parse_hhmm(&win.end, true)?;

        if start_min >= end_min {
            return Err(AppError::validation(
                "Invalid schedule time interval",
                [ValidationErrorDetail::new(
                    format!("conditions.schedule.windows[{idx}]"),
                    format!(
                        "start ({}) must be strictly earlier than end ({})",
                        win.start, win.end
                    ),
                )],
            ));
        }

        let mut seen_days = HashSet::with_capacity(win.days.len());
        for &day in &win.days {
            if !(1..=7).contains(&day) {
                return Err(AppError::validation(
                    "Invalid ISO weekday",
                    [ValidationErrorDetail::new(
                        format!("conditions.schedule.windows[{idx}].days"),
                        format!("Day '{day}' is out of range; expected 1 (Mon) through 7 (Sun)"),
                    )],
                ));
            }
            if !seen_days.insert(day) {
                return Err(AppError::validation(
                    "Duplicate day in schedule window",
                    [ValidationErrorDetail::new(
                        format!("conditions.schedule.windows[{idx}].days"),
                        format!("Duplicate weekday '{day}' within the same schedule window"),
                    )],
                ));
            }
            by_day.entry(day).or_default().push((start_min, end_min));
        }
    }

    for (day, mut intervals) in by_day {
        intervals.sort_by_key(|&(start, _)| start);
        for pair in intervals.windows(2) {
            if pair[0].1 > pair[1].0 {
                return Err(AppError::validation(
                    "Overlapping schedule windows",
                    [ValidationErrorDetail::new(
                        "conditions.schedule.windows",
                        format!("Overlapping schedule intervals detected on ISO weekday {day}"),
                    )],
                ));
            }
        }
    }

    Ok(())
}

/// Evaluates whether a UTC instant falls within any `[start, end)` local window of `schedule`.
///
/// Conversion is strictly `DateTime<Utc> -> chrono_tz::Tz`, which is always unique and panic-free
/// even across DST transitions (e.g. `America/Santiago` spring-forward or fall-back).
pub fn is_within_schedule(
    schedule: &OfferSchedule,
    ts_utc: DateTime<Utc>,
) -> Result<bool, AppError> {
    let tz: Tz = schedule.timezone.trim().parse().map_err(|_| {
        AppError::InternalServerError(format!(
            "Stored offer has invalid IANA timezone '{}'",
            schedule.timezone
        ))
    })?;

    let local = ts_utc.with_timezone(&tz);
    let iso_day = local.weekday().number_from_monday() as u8;
    let local_minutes = (local.hour() * 60 + local.minute()) as u16;

    for win in &schedule.windows {
        if !win.days.contains(&iso_day) {
            continue;
        }
        let start_min = parse_hhmm(&win.start, false)?;
        let end_min = parse_hhmm(&win.end, true)?;
        if local_minutes >= start_min && local_minutes < end_min {
            return Ok(true);
        }
    }

    Ok(false)
}

/// Enforces the anti-backdating security window for `schedule_at` in `POST /v1/offers/redeem`:
/// `schedule_at` must fall within `[server_now - 5m, server_now + 365d]`.
pub fn validate_redeem_schedule_at(
    schedule_at: DateTime<Utc>,
    server_now: DateTime<Utc>,
) -> Result<(), AppError> {
    let earliest = server_now - Duration::minutes(REDEEM_SCHEDULE_MAX_PAST_MINUTES);
    let latest = server_now + Duration::days(REDEEM_SCHEDULE_MAX_FUTURE_DAYS);

    if schedule_at < earliest {
        return Err(AppError::validation(
            "Invalid schedule_at timestamp",
            [ValidationErrorDetail::new(
                "schedule_at",
                format!(
                    "schedule_at cannot be more than {REDEEM_SCHEDULE_MAX_PAST_MINUTES} minutes in the past"
                ),
            )],
        ));
    }
    if schedule_at > latest {
        return Err(AppError::validation(
            "Invalid schedule_at timestamp",
            [ValidationErrorDetail::new(
                "schedule_at",
                format!(
                    "schedule_at cannot be more than {REDEEM_SCHEDULE_MAX_FUTURE_DAYS} days in the future"
                ),
            )],
        ));
    }
    Ok(())
}
