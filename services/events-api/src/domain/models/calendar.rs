use chrono::{DateTime, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Default slot interval in minutes exposed by `PublicWebCalendar`.
pub const DEFAULT_PUBLIC_SLOT_INTERVAL_MINUTES: i32 = 30;
/// Maximum length for `public_label`.
pub const MAX_PUBLIC_LABEL_LEN: usize = 120;
/// Maximum length for `contact_phone`.
pub const MAX_CONTACT_PHONE_LEN: usize = 32;

/// Validates and normalizes an optional calendar `public_label`.
/// Empty/whitespace-only strings normalize to `None`.
pub fn validate_and_normalize_public_label(raw: &str) -> Result<Option<String>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_PUBLIC_LABEL_LEN {
        return Err(AppError::UnprocessableEntity {
            message: format!(
                "Invalid public_label: maximum length is {MAX_PUBLIC_LABEL_LEN} characters"
            ),
            errors: vec![ValidationErrorDetail::new(
                "public_label",
                format!("Must be at most {MAX_PUBLIC_LABEL_LEN} characters"),
            )
            .with_code("max_length")],
        });
    }
    Ok(Some(trimmed.to_string()))
}

/// Validates and normalizes an optional `contact_phone` (WhatsApp/phone number).
///
/// Rules:
/// - Empty or whitespace-only normalizes to `None`.
/// - Only optional leading `+`, ASCII digits, single spaces, or hyphens `-` are allowed.
/// - Normalized length must be `<= 32` characters and contain between 7 and 15 digits.
pub fn validate_and_normalize_contact_phone(raw: &str) -> Result<Option<String>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    // Collapse consecutive spaces into a single space while trimming.
    let mut normalized = String::with_capacity(trimmed.len());
    let mut prev_space = false;
    for ch in trimmed.chars() {
        if ch == ' ' {
            if !prev_space {
                normalized.push(' ');
                prev_space = true;
            }
        } else {
            normalized.push(ch);
            prev_space = false;
        }
    }

    if normalized.len() > MAX_CONTACT_PHONE_LEN {
        return Err(AppError::UnprocessableEntity {
            message: format!(
                "Invalid contact_phone: maximum length is {MAX_CONTACT_PHONE_LEN} characters"
            ),
            errors: vec![ValidationErrorDetail::new(
                "contact_phone",
                format!("Must be at most {MAX_CONTACT_PHONE_LEN} characters"),
            )
            .with_code("invalid_phone")],
        });
    }

    let mut digit_count: usize = 0;
    for (idx, ch) in normalized.chars().enumerate() {
        if ch.is_ascii_digit() {
            digit_count += 1;
        } else if ch == '+' {
            if idx != 0 {
                return Err(AppError::UnprocessableEntity {
                    message: "Invalid contact_phone: '+' is only allowed at the beginning"
                        .to_string(),
                    errors: vec![ValidationErrorDetail::new(
                        "contact_phone",
                        "Only digits, spaces, hyphens, and an optional leading '+' are allowed",
                    )
                    .with_code("invalid_phone")],
                });
            }
        } else if ch == ' ' || ch == '-' {
            // Allowed formatting separators
        } else {
            return Err(AppError::UnprocessableEntity {
                message: "Invalid contact_phone: contains disallowed characters".to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "contact_phone",
                    "Only digits, spaces, hyphens, and an optional leading '+' are allowed",
                )
                .with_code("invalid_phone")],
            });
        }
    }

    if !(7..=15).contains(&digit_count) {
        return Err(AppError::UnprocessableEntity {
            message: "Invalid contact_phone: must contain between 7 and 15 digits".to_string(),
            errors: vec![ValidationErrorDetail::new(
                "contact_phone",
                "Must contain between 7 and 15 digits",
            )
            .with_code("invalid_phone")],
        });
    }

    Ok(Some(normalized))
}

/// Calendar entity representing a schedule or bookable resource within a tenant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Calendar {
    /// Unique calendar ID.
    pub id: Uuid,
    /// Tenant that owns this calendar.
    pub tenant_id: Uuid,
    /// Human-readable calendar title.
    pub name: String,
    /// Primary IANA timezone (e.g. "America/New_York", "UTC").
    pub timezone: String,
    /// Whether concurrent events are allowed on this calendar.
    pub allow_overlaps: bool,
    /// Whether this calendar exposes opt-in public availability without authentication (default false).
    #[serde(default)]
    pub is_public: bool,
    /// Optional opaque user ID of the collaborator who owns this calendar within the tenant.
    #[serde(default)]
    pub owner_user_id: Option<Uuid>,
    /// Whether this calendar is the collaborator's default calendar shown on the public website.
    #[serde(default)]
    pub is_web_default: bool,
    /// Optional public display label shown on the tenant website (e.g. "Camila · Masoterapia").
    #[serde(default)]
    pub public_label: Option<String>,
    /// Optional WhatsApp/contact phone number specific to this calendar.
    #[serde(default)]
    pub contact_phone: Option<String>,
    /// Ordering priority on the public website (ascending).
    #[serde(default)]
    pub display_order: i32,
    /// Optional structured working hours specification (JSONB).
    pub working_hours: Option<serde_json::Value>,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last update timestamp in UTC.
    pub updated_at: DateTime<Utc>,
    /// Soft deletion timestamp.
    pub deleted_at: Option<DateTime<Utc>>,
}

/// WhatsApp routing strategy for public web bookings within a tenant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CalendarWhatsappMode {
    /// All web bookings use the business's general WhatsApp number (default).
    #[default]
    General,
    /// Each public calendar uses its own `contact_phone` (with frontend fallback to general).
    PerCalendar,
}

impl CalendarWhatsappMode {
    /// Returns the canonical database/API string representation.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::General => "GENERAL",
            Self::PerCalendar => "PER_CALENDAR",
        }
    }

    /// Parses from a persisted database string, defaulting safely to `General`.
    #[must_use]
    pub fn from_db_str(raw: &str) -> Self {
        if raw.trim().eq_ignore_ascii_case("PER_CALENDAR") {
            Self::PerCalendar
        } else {
            Self::General
        }
    }
}

/// Per-tenant calendar settings persisted in `calendar_settings` (RLS-isolated).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct CalendarSettings {
    /// WhatsApp routing strategy for web bookings (`GENERAL` or `PER_CALENDAR`).
    #[serde(default)]
    pub whatsapp_mode: CalendarWhatsappMode,
}

/// Zero-PII public response payload for `GET /v1/public/calendars`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PublicCalendarsResponse {
    /// Active WhatsApp routing mode for this tenant's public web bookings.
    pub whatsapp_mode: CalendarWhatsappMode,
    /// Ordered list of active public web-default calendars (zero PII, no `owner_user_id`).
    pub calendars: Vec<PublicWebCalendar>,
}

/// Minimal zero-PII public DTO returned by `GET /v1/public/calendars`.
/// Never exposes `owner_user_id`, `tenant_id`, emails, or internal user metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PublicWebCalendar {
    /// Unique calendar ID.
    pub id: Uuid,
    /// Calendar internal/display name.
    pub name: String,
    /// Optional public-facing label (e.g. "Camila · Masoterapia").
    pub public_label: Option<String>,
    /// Primary IANA timezone.
    pub timezone: String,
    /// Default bookable slot interval in minutes (defaults to 30).
    pub slot_interval_minutes: i32,
    /// Optional WhatsApp/contact phone for per-calendar booking routing.
    pub contact_phone: Option<String>,
    /// Ascending display order on the public website.
    pub display_order: i32,
}

impl From<&Calendar> for PublicWebCalendar {
    fn from(cal: &Calendar) -> Self {
        Self {
            id: cal.id,
            name: cal.name.clone(),
            public_label: cal.public_label.clone(),
            timezone: cal.timezone.clone(),
            slot_interval_minutes: DEFAULT_PUBLIC_SLOT_INTERVAL_MINUTES,
            contact_phone: cal.contact_phone.clone(),
            display_order: cal.display_order,
        }
    }
}

/// Minimal internal projection resolved for an opt-in public calendar.
/// Never serialized directly to HTTP responses (`tenant_id` is strictly internal for RLS queries).
#[derive(Debug, Clone, PartialEq)]
pub struct PublicCalendarInfo {
    /// Calendar ID.
    pub id: Uuid,
    /// Internal tenant ID used only to scope subsequent RLS transactions.
    pub tenant_id: Uuid,
    /// Primary IANA timezone.
    pub timezone: String,
    /// Optional working hours configuration.
    pub working_hours: Option<serde_json::Value>,
}

impl Calendar {
    /// Creates a new calendar instance (private by default: `is_public = false`, `is_web_default = false`).
    pub fn new(
        tenant_id: Uuid,
        name: impl Into<String>,
        timezone: impl Into<String>,
        allow_overlaps: bool,
        working_hours: Option<serde_json::Value>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4(),
            tenant_id,
            name: name.into(),
            timezone: timezone.into(),
            allow_overlaps,
            is_public: false,
            owner_user_id: None,
            is_web_default: false,
            public_label: None,
            contact_phone: None,
            display_order: 0,
            working_hours,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }
    }

    /// Whether this calendar has been soft-deleted.
    #[must_use]
    pub fn is_deleted(&self) -> bool {
        self.deleted_at.is_some()
    }

    /// Marks the calendar as soft-deleted.
    pub fn mark_deleted(&mut self) {
        let now = Utc::now();
        self.deleted_at = Some(now);
        self.updated_at = now;
    }
}
