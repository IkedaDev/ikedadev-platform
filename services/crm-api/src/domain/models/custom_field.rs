use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of custom field definitions allowed per tenant.
pub const MAX_CUSTOM_FIELDS_PER_TENANT: usize = 50;

/// Maximum length of a custom field key.
pub const MAX_CUSTOM_FIELD_KEY_LEN: usize = 64;

/// Maximum length of a custom field label.
pub const MAX_CUSTOM_FIELD_LABEL_LEN: usize = 120;

/// Maximum number of options for a `select` custom field.
pub const MAX_CUSTOM_FIELD_OPTIONS: usize = 50;

/// Supported input types for tenant-defined client custom fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CustomFieldType {
    Text,
    Number,
    Date,
    Boolean,
    Select,
}

impl CustomFieldType {
    /// Database string representation.
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Number => "number",
            Self::Date => "date",
            Self::Boolean => "boolean",
            Self::Select => "select",
        }
    }

    /// Parses from database string representation.
    #[must_use]
    pub fn parse_str(value: &str) -> Option<Self> {
        match value.trim() {
            "text" => Some(Self::Text),
            "number" => Some(Self::Number),
            "date" => Some(Self::Date),
            "boolean" => Some(Self::Boolean),
            "select" => Some(Self::Select),
            _ => None,
        }
    }
}

/// Tenant-level custom field definition shared across all clients of that tenant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ClientCustomField {
    /// Unique identifier.
    pub id: Uuid,
    /// Owning tenant identifier (enforced via PostgreSQL RLS).
    pub tenant_id: Uuid,
    /// Immutable `snake_case` key stored inside `clients.metadata`.
    pub key: String,
    /// Human-readable label displayed in the UI (e.g. `"Peso (kg)"`).
    pub label: String,
    /// Input type (`text`, `number`, `date`, `boolean`, `select`).
    pub field_type: CustomFieldType,
    /// Allowed options when `field_type == "select"`.
    #[serde(default)]
    pub options: Vec<String>,
    /// Optional placeholder hint shown in forms.
    pub placeholder: Option<String>,
    /// Whether this field is required when creating or updating client metadata.
    pub is_required: bool,
    /// Explicit display ordering (`sort_order ASC, created_at ASC`).
    pub sort_order: i32,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last modification timestamp in UTC.
    pub updated_at: DateTime<Utc>,
}

/// Parameters for instantiating a new `ClientCustomField`.
#[derive(Debug, Clone)]
pub struct NewCustomFieldParams {
    pub tenant_id: Uuid,
    pub key: String,
    pub label: String,
    pub field_type: CustomFieldType,
    pub options: Vec<String>,
    pub placeholder: Option<String>,
    pub is_required: bool,
    pub sort_order: i32,
}

impl ClientCustomField {
    /// Creates a new custom field definition with generated UUID and UTC timestamps.
    #[must_use]
    pub fn new(params: NewCustomFieldParams) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4(),
            tenant_id: params.tenant_id,
            key: params.key,
            label: params.label,
            field_type: params.field_type,
            options: params.options,
            placeholder: params.placeholder,
            is_required: params.is_required,
            sort_order: params.sort_order,
            created_at: now,
            updated_at: now,
        }
    }
}

/// Generates a `snake_case` ASCII key matching `^[a-z][a-z0-9_]{0,63}$` from a human label.
#[must_use]
pub fn slugify_custom_field_key(label: &str) -> String {
    let mut raw = String::with_capacity(label.len());
    let mut prev_underscore = false;

    for ch in label.trim().chars() {
        let mapped = match ch.to_lowercase().next().unwrap_or(ch) {
            'á' | 'à' | 'ä' | 'â' | 'ã' => Some('a'),
            'é' | 'è' | 'ë' | 'ê' => Some('e'),
            'í' | 'ì' | 'ï' | 'î' => Some('i'),
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' => Some('o'),
            'ú' | 'ù' | 'ü' | 'û' => Some('u'),
            'ñ' => Some('n'),
            'ç' => Some('c'),
            c if c.is_ascii_lowercase() || c.is_ascii_digit() => Some(c),
            _ => None,
        };

        match mapped {
            Some(c) => {
                raw.push(c);
                prev_underscore = false;
            }
            None => {
                if !raw.is_empty() && !prev_underscore {
                    raw.push('_');
                    prev_underscore = true;
                }
            }
        }
    }

    let trimmed = raw.trim_matches('_');
    let mut candidate = if trimmed.is_empty() {
        String::new()
    } else if trimmed
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_digit())
    {
        format!("f_{trimmed}")
    } else {
        trimmed.to_string()
    };

    if candidate.len() > MAX_CUSTOM_FIELD_KEY_LEN {
        candidate.truncate(MAX_CUSTOM_FIELD_KEY_LEN);
        candidate = candidate.trim_end_matches('_').to_string();
    }

    candidate
}

/// Validates that `key` matches `^[a-z][a-z0-9_]{0,63}$`.
#[must_use]
pub fn is_valid_custom_field_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_CUSTOM_FIELD_KEY_LEN {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_')
}

/// Normalizes and deduplicates select options (preserving order).
#[must_use]
pub fn normalize_options(options: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for opt in options {
        let trimmed = opt.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        if seen.insert(lower) {
            out.push(trimmed.to_string());
        }
    }
    out
}
