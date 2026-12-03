use crate::domain::models::TimeRange;
use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;
use ikeda_core::error::AppError;
use serde_json::Value;
use std::collections::HashMap;

const VALID_DAY_KEYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MinutesWindow {
    start_min: u16,
    end_min: u16,
}

#[derive(Debug, Clone)]
struct ParsedWorkingHours {
    days: HashMap<Weekday, Vec<MinutesWindow>>,
}

fn day_key_to_weekday(key: &str) -> Option<Weekday> {
    match key {
        "mon" | "monday" => Some(Weekday::Mon),
        "tue" | "tuesday" => Some(Weekday::Tue),
        "wed" | "wednesday" => Some(Weekday::Wed),
        "thu" | "thursday" => Some(Weekday::Thu),
        "fri" | "friday" => Some(Weekday::Fri),
        "sat" | "saturday" => Some(Weekday::Sat),
        "sun" | "sunday" => Some(Weekday::Sun),
        _ => None,
    }
}

/// Parses a strict `HH:MM` string into minutes since midnight (`0..=1440`).
/// `24:00` is accepted only when `allow_end_of_day` is true.
fn parse_hhmm(raw: &str, allow_end_of_day: bool) -> Result<u16, AppError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return Err(AppError::BadRequest(format!(
            "Invalid time format '{raw}': expected HH:MM"
        )));
    }
    let hh: u16 = raw[0..2].parse().map_err(|_| {
        AppError::BadRequest(format!("Invalid hour in time '{raw}': expected HH:MM"))
    })?;
    let mm: u16 = raw[3..5].parse().map_err(|_| {
        AppError::BadRequest(format!("Invalid minute in time '{raw}': expected HH:MM"))
    })?;

    if hh == 24 && mm == 0 && allow_end_of_day {
        return Ok(24 * 60);
    }
    if hh > 23 || mm > 59 {
        return Err(AppError::BadRequest(format!(
            "Time out of range '{raw}': expected 00:00..=23:59"
        )));
    }
    Ok(hh * 60 + mm)
}

/// Parses and validates a `working_hours` JSONB payload.
/// Returns `Ok(None)` if the value is `null` or `{}` (empty object = unrestricted / backward-compatible).
fn parse_working_hours(value: &Value) -> Result<Option<ParsedWorkingHours>, AppError> {
    if value.is_null() {
        return Ok(None);
    }

    let obj = value.as_object().ok_or_else(|| {
        AppError::BadRequest("working_hours must be a JSON object keyed by day (mon..sun)".into())
    })?;

    if obj.is_empty() {
        return Ok(None);
    }

    let mut days: HashMap<Weekday, Vec<MinutesWindow>> = HashMap::with_capacity(7);

    for (key, day_val) in obj {
        let Some(weekday) = day_key_to_weekday(key.as_str()) else {
            return Err(AppError::BadRequest(format!(
                "Invalid day key '{key}' in working_hours; allowed keys: {}",
                VALID_DAY_KEYS.join(", ")
            )));
        };

        let items: Vec<&Value> = match day_val {
            Value::Array(arr) => arr.iter().collect(),
            Value::Object(_) => vec![day_val],
            _ => {
                return Err(AppError::BadRequest(format!(
                    "working_hours.{key} must be an array of {{ start, end }} intervals"
                )));
            }
        };

        let mut windows = Vec::with_capacity(items.len());
        for (idx, item) in items.iter().enumerate() {
            let item_obj = item.as_object().ok_or_else(|| {
                AppError::BadRequest(format!(
                    "working_hours.{key}[{idx}] must be an object with 'start' and 'end'"
                ))
            })?;

            let start_raw = item_obj
                .get("start")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    AppError::BadRequest(format!(
                        "working_hours.{key}[{idx}].start must be a string in HH:MM format"
                    ))
                })?;

            let end_raw = item_obj
                .get("end")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    AppError::BadRequest(format!(
                        "working_hours.{key}[{idx}].end must be a string in HH:MM format"
                    ))
                })?;

            let start_min = parse_hhmm(start_raw, false)?;
            let end_min = parse_hhmm(end_raw, true)?;

            if start_min >= end_min {
                return Err(AppError::BadRequest(format!(
                    "working_hours.{key}[{idx}]: start ({start_raw}) must be earlier than end ({end_raw})"
                )));
            }

            windows.push(MinutesWindow { start_min, end_min });
        }

        windows.sort_by_key(|w| w.start_min);
        for pair in windows.windows(2) {
            if pair[0].end_min > pair[1].start_min {
                return Err(AppError::BadRequest(format!(
                    "working_hours.{key} contains overlapping intervals"
                )));
            }
        }

        days.insert(weekday, windows);
    }

    Ok(Some(ParsedWorkingHours { days }))
}

/// Validates a `working_hours` JSON value on calendar create/update.
pub fn validate_working_hours(value: &Value) -> Result<(), AppError> {
    let _ = parse_working_hours(value)?;
    Ok(())
}

fn local_date_minutes_to_utc(tz: Tz, date: NaiveDate, minutes: u16) -> Option<DateTime<Utc>> {
    let (target_date, rem_minutes) = if minutes >= 24 * 60 {
        (date.succ_opt()?, 0u16)
    } else {
        (date, minutes)
    };
    let hour = u32::from(rem_minutes / 60);
    let min = u32::from(rem_minutes % 60);
    let time = NaiveTime::from_hms_opt(hour, min, 0)?;
    let ndt = target_date.and_time(time);

    match tz.from_local_datetime(&ndt) {
        LocalResult::Single(dt) => Some(dt.with_timezone(&Utc)),
        LocalResult::Ambiguous(earliest, _) => Some(earliest.with_timezone(&Utc)),
        LocalResult::None => {
            // DST spring-forward gap: advance by 1 hour to the next valid local instant
            let shifted = ndt + Duration::hours(1);
            tz.from_local_datetime(&shifted)
                .earliest()
                .map(|dt| dt.with_timezone(&Utc))
        }
    }
}

/// Computes the non-working (closed / break) UTC intervals inside `query_range`
/// based on `calendar.working_hours` evaluated in `calendar_timezone`.
///
/// Returns an empty vector when `working_hours` is `None`, `null`, or `{}` (backward compatible).
pub fn non_working_intervals_for_range(
    working_hours: Option<&Value>,
    calendar_timezone: &str,
    query_range: &TimeRange,
) -> Result<Vec<TimeRange>, AppError> {
    let Some(raw) = working_hours else {
        return Ok(Vec::new());
    };
    let Some(parsed) = parse_working_hours(raw)? else {
        return Ok(Vec::new());
    };

    let tz: Tz = calendar_timezone.parse().unwrap_or(chrono_tz::UTC);
    let local_start_date = query_range.starts_at.with_timezone(&tz).date_naive();
    let local_end_date = query_range.ends_at.with_timezone(&tz).date_naive();

    let scan_start = local_start_date
        .pred_opt()
        .unwrap_or(local_start_date);
    let scan_end = local_end_date
        .succ_opt()
        .unwrap_or(local_end_date);

    let mut working_windows: Vec<TimeRange> = Vec::new();
    let mut cursor = scan_start;
    while cursor <= scan_end {
        if let Some(day_windows) = parsed.days.get(&cursor.weekday()) {
            for win in day_windows {
                if let (Some(s_utc), Some(e_utc)) = (
                    local_date_minutes_to_utc(tz, cursor, win.start_min),
                    local_date_minutes_to_utc(tz, cursor, win.end_min),
                ) {
                    let clamped_start = s_utc.max(query_range.starts_at);
                    let clamped_end = e_utc.min(query_range.ends_at);
                    if clamped_start < clamped_end {
                        working_windows.push(TimeRange::new(clamped_start, clamped_end)?);
                    }
                }
            }
        }
        match cursor.succ_opt() {
            Some(next) => cursor = next,
            None => break,
        }
    }

    working_windows.sort_by_key(|r| r.starts_at);

    // Complement working_windows inside query_range -> non-working intervals
    let mut blocked = Vec::new();
    let mut pos = query_range.starts_at;

    for win in working_windows {
        if win.starts_at > pos {
            blocked.push(TimeRange::new(pos, win.starts_at)?);
        }
        if win.ends_at > pos {
            pos = win.ends_at;
        }
    }

    if pos < query_range.ends_at {
        blocked.push(TimeRange::new(pos, query_range.ends_at)?);
    }

    Ok(blocked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::services::calculate_free_slots;
    use chrono::Timelike;
    use serde_json::json;

    #[test]
    fn test_validate_working_hours_accepts_valid_and_empty() {
        assert!(validate_working_hours(&json!({})).is_ok());
        assert!(validate_working_hours(&Value::Null).is_ok());
        assert!(validate_working_hours(&json!({
            "mon": [
                { "start": "09:00", "end": "13:00" },
                { "start": "14:00", "end": "19:00" }
            ],
            "sun": []
        }))
        .is_ok());
    }

    #[test]
    fn test_validate_working_hours_rejects_invalid_format_order_and_overlaps() {
        assert!(validate_working_hours(&json!({ "funday": [] })).is_err());
        assert!(validate_working_hours(&json!({
            "mon": [{ "start": "9:00", "end": "12:00" }]
        }))
        .is_err());
        assert!(validate_working_hours(&json!({
            "mon": [{ "start": "14:00", "end": "13:00" }]
        }))
        .is_err());
        assert!(validate_working_hours(&json!({
            "mon": [
                { "start": "09:00", "end": "13:30" },
                { "start": "13:00", "end": "18:00" }
            ]
        }))
        .is_err());
    }

    #[test]
    fn test_non_working_intervals_respects_timezone_and_lunch_break() {
        // 2026-06-08 is a Monday in America/Santiago (UTC-4 in winter)
        let tz: Tz = "America/Santiago".parse().unwrap();
        let day_start = tz
            .with_ymd_and_hms(2026, 6, 8, 0, 0, 0)
            .single()
            .unwrap()
            .with_timezone(&Utc);
        let day_end = tz
            .with_ymd_and_hms(2026, 6, 8, 23, 59, 0)
            .single()
            .unwrap()
            .with_timezone(&Utc);
        let range = TimeRange::new(day_start, day_end).unwrap();

        let wh = json!({
            "mon": [
                { "start": "09:00", "end": "13:00" },
                { "start": "14:00", "end": "18:00" }
            ],
            "sun": []
        });

        let non_working =
            non_working_intervals_for_range(Some(&wh), "America/Santiago", &range).unwrap();
        let slots = calculate_free_slots(&range, &non_working, Duration::hours(1)).unwrap();

        // Expect 4 morning slots (09..13) + 4 afternoon slots (14..18) = 8 slots, skipping 13:00 lunch
        assert_eq!(slots.len(), 8);
        let local_hours: Vec<u32> = slots
            .iter()
            .map(|s| s.starts_at.with_timezone(&tz).hour())
            .collect();
        assert_eq!(local_hours, vec![9, 10, 11, 12, 14, 15, 16, 17]);
    }

    #[test]
    fn test_null_or_empty_working_hours_is_unrestricted() {
        let now = Utc::now();
        let range = TimeRange::new(now, now + Duration::hours(2)).unwrap();
        assert!(non_working_intervals_for_range(None, "UTC", &range)
            .unwrap()
            .is_empty());
        assert!(non_working_intervals_for_range(Some(&json!({})), "UTC", &range)
            .unwrap()
            .is_empty());
    }
}
