use crate::domain::models::{SiteSettingFieldDefinition, SiteSettingFieldType, SiteSettingOption};
use crate::domain::services::{validate_json_size, validate_public_url};
use ikeda_core::error::AppError;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// Maximum number of setting fields allowed in `settings_schema`.
pub const MAX_SITE_SETTING_FIELDS: usize = 100;
/// Maximum number of options allowed in a `select` setting field.
pub const MAX_SELECT_OPTIONS: usize = 100;
/// Maximum serialized byte size for `settings_schema` JSONB (64 KiB).
pub const MAX_SETTINGS_SCHEMA_BYTES: usize = 64 * 1024;
/// Maximum serialized byte size for `values` JSONB (64 KiB).
pub const MAX_SETTINGS_VALUES_BYTES: usize = 64 * 1024;
/// Default maximum character length for `text` setting fields when `max_length` is omitted.
pub const DEFAULT_TEXT_MAX_LENGTH: usize = 500;
/// Default maximum character length for `textarea` setting fields when `max_length` is omitted.
pub const DEFAULT_TEXTAREA_MAX_LENGTH: usize = 2_000;
/// Hard ceiling for `max_length` on `text` and `textarea` setting fields.
pub const MAX_TEXT_MAX_LENGTH: usize = 5_000;
/// Allowed `media_context` values for `image` setting fields.
pub const ALLOWED_MEDIA_CONTEXTS: &[&str] = &["branding", "content", "general"];
/// Maximum length for `template_id`.
pub const MAX_TEMPLATE_ID_LEN: usize = 100;
/// Maximum length for a setting field `key`.
pub const MAX_SETTING_KEY_LEN: usize = 64;

fn unprocessable(message: impl Into<String>) -> AppError {
    AppError::UnprocessableEntity {
        message: message.into(),
        errors: Vec::new(),
    }
}

/// Validates and normalizes `template_id` (1..=100 chars, ASCII alphanumeric, `_`, `-`, or single `/` namespace separator).
/// Rejects leading/trailing `/`, consecutive `//`, and `..` path traversal patterns.
pub fn validate_template_id(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_TEMPLATE_ID_LEN {
        return Err(unprocessable(format!(
            "template_id must be between 1 and {MAX_TEMPLATE_ID_LEN} characters"
        )));
    }
    if trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.contains("//")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '/')
    {
        return Err(unprocessable(format!(
            "template_id '{trimmed}' may only contain ASCII letters, digits, '_', '-' or '/' namespace segments"
        )));
    }
    Ok(trimmed.to_string())
}

/// Validates a setting field `key` (lowercase ASCII letters, digits, `_` or `-`, starting with alphanumeric).
fn validate_setting_key(raw: &str, context: &str) -> Result<String, AppError> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > MAX_SETTING_KEY_LEN {
        return Err(unprocessable(format!(
            "{context}: key must be between 1 and {MAX_SETTING_KEY_LEN} characters"
        )));
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return Err(unprocessable(format!("{context}: key cannot be empty")));
    };
    if !first.is_ascii_alphanumeric() {
        return Err(unprocessable(format!(
            "{context}: key '{trimmed}' must start with an ASCII letter or digit"
        )));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err(unprocessable(format!(
            "{context}: key '{trimmed}' may only contain ASCII letters, digits, '_' or '-'"
        )));
    }
    Ok(trimmed)
}

/// Validates a hex color string (`#RGB` or `#RRGGBB`).
#[must_use]
pub fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.first() != Some(&b'#') {
        return false;
    }
    let hex_part = &bytes[1..];
    (hex_part.len() == 3 || hex_part.len() == 6) && hex_part.iter().all(u8::is_ascii_hexdigit)
}

/// Validates a single setting value against its `SiteSettingFieldDefinition`.
///
/// - Optional fields (`image`, `url`, `text`) may be cleared by sending `null` or `""` (normalized to `null`).
/// - Strict type, range, option membership, hex color and `https://` URL checks return `422 Unprocessable Entity`.
pub fn validate_setting_value(
    def: &SiteSettingFieldDefinition,
    raw: &Value,
    allow_http_urls: bool,
) -> Result<Value, AppError> {
    let key = &def.key;

    if raw.is_null() {
        return match def.field_type {
            SiteSettingFieldType::Image
            | SiteSettingFieldType::Url
            | SiteSettingFieldType::Text
            | SiteSettingFieldType::Textarea => Ok(Value::Null),
            _ => Err(unprocessable(format!(
                "Setting '{key}' cannot be null for type '{:?}'",
                def.field_type
            ))),
        };
    }

    match def.field_type {
        SiteSettingFieldType::Color => {
            let s = raw.as_str().ok_or_else(|| {
                unprocessable(format!("Setting '{key}' must be a hex color string"))
            })?;
            let trimmed = s.trim();
            if !is_valid_hex_color(trimmed) {
                return Err(unprocessable(format!(
                    "Setting '{key}' must be a valid hex color (#RRGGBB or #RGB)"
                )));
            }
            Ok(Value::String(trimmed.to_string()))
        }
        SiteSettingFieldType::Select => {
            let s = raw
                .as_str()
                .ok_or_else(|| unprocessable(format!("Setting '{key}' must be a string option")))?;
            let options = def.options.as_deref().unwrap_or(&[]);
            if !options.iter().any(|opt| opt.value == s) {
                return Err(unprocessable(format!(
                    "Setting '{key}' value '{s}' is not among the allowed options"
                )));
            }
            Ok(Value::String(s.to_string()))
        }
        SiteSettingFieldType::Boolean => {
            let b = raw
                .as_bool()
                .ok_or_else(|| unprocessable(format!("Setting '{key}' must be a boolean")))?;
            Ok(Value::Bool(b))
        }
        SiteSettingFieldType::Number => {
            let num = raw
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or_else(|| unprocessable(format!("Setting '{key}' must be a valid number")))?;
            if let Some(min) = def.min {
                if num < min {
                    return Err(unprocessable(format!(
                        "Setting '{key}' must be greater than or equal to {min}"
                    )));
                }
            }
            if let Some(max) = def.max {
                if num > max {
                    return Err(unprocessable(format!(
                        "Setting '{key}' must be less than or equal to {max}"
                    )));
                }
            }
            Ok(raw.clone())
        }
        SiteSettingFieldType::Text | SiteSettingFieldType::Textarea => {
            let s = raw
                .as_str()
                .ok_or_else(|| unprocessable(format!("Setting '{key}' must be a string")))?;
            if s.is_empty() {
                return Ok(Value::Null);
            }
            let default_max = match def.field_type {
                SiteSettingFieldType::Textarea => DEFAULT_TEXTAREA_MAX_LENGTH,
                _ => DEFAULT_TEXT_MAX_LENGTH,
            };
            let max_len = def.max_length.unwrap_or(default_max);
            if s.chars().count() > max_len {
                return Err(unprocessable(format!(
                    "Setting '{key}' exceeds maximum length of {max_len} characters"
                )));
            }
            Ok(Value::String(s.to_string()))
        }
        SiteSettingFieldType::Image | SiteSettingFieldType::Url => {
            let s = raw
                .as_str()
                .ok_or_else(|| unprocessable(format!("Setting '{key}' must be a URL string")))?;
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Ok(Value::Null);
            }
            if trimmed.starts_with("//") {
                return Err(unprocessable(format!(
                    "Setting '{key}' protocol-relative URLs are not allowed; use https://"
                )));
            }
            let validated = validate_public_url(trimmed, key, allow_http_urls)
                .map_err(|e| unprocessable(e.to_string()))?;
            Ok(Value::String(validated))
        }
    }
}

/// Validates and normalizes `settings_schema` definitions.
pub fn validate_settings_schema(
    fields: &[SiteSettingFieldDefinition],
    allow_http_urls: bool,
) -> Result<Vec<SiteSettingFieldDefinition>, AppError> {
    if fields.len() > MAX_SITE_SETTING_FIELDS {
        return Err(unprocessable(format!(
            "settings_schema cannot exceed {MAX_SITE_SETTING_FIELDS} fields"
        )));
    }

    let mut seen_keys = HashSet::with_capacity(fields.len());
    let mut normalized = Vec::with_capacity(fields.len());

    for (idx, field) in fields.iter().enumerate() {
        let ctx = format!("settings_schema[{idx}]");
        let key = validate_setting_key(&field.key, &ctx)?;
        if !seen_keys.insert(key.clone()) {
            return Err(unprocessable(format!(
                "Duplicate setting key '{key}' in settings_schema"
            )));
        }

        let label = field.label.trim().to_string();
        if label.is_empty() || label.chars().count() > 150 {
            return Err(unprocessable(format!(
                "{ctx} ('{key}'): label must be between 1 and 150 characters"
            )));
        }

        let group = field
            .group
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.chars().count() > 100 {
                    Err(unprocessable(format!(
                        "{ctx} ('{key}'): group exceeds 100 characters"
                    )))
                } else {
                    Ok(s.to_string())
                }
            })
            .transpose()?;

        let placeholder = field
            .placeholder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.chars().count() > 255 {
                    Err(unprocessable(format!(
                        "{ctx} ('{key}'): placeholder exceeds 255 characters"
                    )))
                } else {
                    Ok(s.to_string())
                }
            })
            .transpose()?;

        let help_text = field
            .help_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.chars().count() > 500 {
                    Err(unprocessable(format!(
                        "{ctx} ('{key}'): help_text exceeds 500 characters"
                    )))
                } else {
                    Ok(s.to_string())
                }
            })
            .transpose()?;

        let options = match field.field_type {
            SiteSettingFieldType::Select => {
                let raw_opts = field.options.as_deref().unwrap_or(&[]);
                if raw_opts.is_empty() {
                    return Err(unprocessable(format!(
                        "{ctx} ('{key}'): select field must define at least one option"
                    )));
                }
                if raw_opts.len() > MAX_SELECT_OPTIONS {
                    return Err(unprocessable(format!(
                        "{ctx} ('{key}'): select field cannot exceed {MAX_SELECT_OPTIONS} options"
                    )));
                }
                let mut seen_vals = HashSet::with_capacity(raw_opts.len());
                let mut norm_opts = Vec::with_capacity(raw_opts.len());
                for (o_idx, opt) in raw_opts.iter().enumerate() {
                    let val = opt.value.trim().to_string();
                    let opt_label = opt.label.trim().to_string();
                    if val.is_empty() || val.chars().count() > 120 {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}').options[{o_idx}]: value must be between 1 and 120 characters"
                        )));
                    }
                    if opt_label.is_empty() || opt_label.chars().count() > 150 {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}').options[{o_idx}]: label must be between 1 and 150 characters"
                        )));
                    }
                    if !seen_vals.insert(val.clone()) {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}'): duplicate option value '{val}'"
                        )));
                    }
                    norm_opts.push(SiteSettingOption {
                        value: val,
                        label: opt_label,
                    });
                }
                Some(norm_opts)
            }
            _ => None,
        };

        let (min, max) = match field.field_type {
            SiteSettingFieldType::Number => {
                if let Some(m) = field.min {
                    if !m.is_finite() {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}'): min must be a finite number"
                        )));
                    }
                }
                if let Some(m) = field.max {
                    if !m.is_finite() {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}'): max must be a finite number"
                        )));
                    }
                }
                if let (Some(lo), Some(hi)) = (field.min, field.max) {
                    if lo > hi {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}'): min ({lo}) cannot exceed max ({hi})"
                        )));
                    }
                }
                (field.min, field.max)
            }
            _ => (None, None),
        };

        let max_length = match field.field_type {
            SiteSettingFieldType::Text | SiteSettingFieldType::Textarea => {
                if let Some(len) = field.max_length {
                    if len == 0 || len > MAX_TEXT_MAX_LENGTH {
                        return Err(unprocessable(format!(
                            "{ctx} ('{key}'): max_length must be between 1 and {MAX_TEXT_MAX_LENGTH}"
                        )));
                    }
                }
                field.max_length
            }
            _ => None,
        };

        let media_context = field
            .media_context
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if !ALLOWED_MEDIA_CONTEXTS.contains(&s) {
                    Err(unprocessable(format!(
                        "{ctx} ('{key}'): media_context '{s}' must be one of: branding, content, general"
                    )))
                } else {
                    Ok(s.to_string())
                }
            })
            .transpose()?
            .filter(|_| field.field_type == SiteSettingFieldType::Image);

        let mut def = SiteSettingFieldDefinition {
            key,
            label,
            field_type: field.field_type,
            group,
            default: None,
            placeholder,
            help_text,
            options,
            min,
            max,
            max_length,
            media_context,
        };

        if let Some(ref raw_default) = field.default {
            if !raw_default.is_null() {
                let validated_default = validate_setting_value(&def, raw_default, allow_http_urls)?;
                def.default = Some(validated_default);
            }
        }

        normalized.push(def);
    }

    let serialized = serde_json::to_value(&normalized)
        .map_err(|e| unprocessable(format!("Invalid settings_schema: {e}")))?;
    validate_json_size(&serialized, "settings_schema", MAX_SETTINGS_SCHEMA_BYTES)
        .map_err(|e| unprocessable(e.to_string()))?;

    Ok(normalized)
}

/// Validates a partial `PATCH /v1/site-settings` values object against `settings_schema`
/// and merges it over `existing_values` without overwriting omitted keys.
pub fn validate_and_merge_values(
    schema: &[SiteSettingFieldDefinition],
    existing_values: &Value,
    patch_values: &Value,
    allow_http_urls: bool,
) -> Result<Value, AppError> {
    let patch_map = patch_values
        .as_object()
        .ok_or_else(|| unprocessable("values must be a JSON object"))?;

    let schema_by_key: HashMap<&str, &SiteSettingFieldDefinition> =
        schema.iter().map(|def| (def.key.as_str(), def)).collect();

    let mut merged: Map<String, Value> = existing_values.as_object().cloned().unwrap_or_default();

    for (key, raw_val) in patch_map {
        let Some(def) = schema_by_key.get(key.as_str()) else {
            return Err(unprocessable(format!(
                "Unknown setting key '{key}' is not defined in settings_schema"
            )));
        };
        let validated = validate_setting_value(def, raw_val, allow_http_urls)?;
        merged.insert(key.clone(), validated);
    }

    let out = Value::Object(merged);
    validate_json_size(&out, "values", MAX_SETTINGS_VALUES_BYTES)
        .map_err(|e| unprocessable(e.to_string()))?;
    Ok(out)
}

/// Merges schema defaults (and optional seed values from a Blueprint) with existing tenant values.
///
/// - When `overwrite_existing == false`, existing valid tenant values for keys present in `schema`
///   are preserved untouched; only missing keys receive `seed_values` or `field.default`.
/// - When `overwrite_existing == true`, `seed_values` and `field.default` replace previous values.
pub fn merge_defaults_preserving_values(
    schema: &[SiteSettingFieldDefinition],
    existing_values: Option<&Value>,
    seed_values: Option<&Value>,
    overwrite_existing: bool,
    allow_http_urls: bool,
) -> Result<Value, AppError> {
    let schema_by_key: HashMap<&str, &SiteSettingFieldDefinition> =
        schema.iter().map(|def| (def.key.as_str(), def)).collect();

    let mut merged = Map::new();

    if !overwrite_existing {
        if let Some(existing_map) = existing_values.and_then(Value::as_object) {
            for (k, v) in existing_map {
                if schema_by_key.contains_key(k.as_str()) {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
    }

    if let Some(seed_raw) = seed_values {
        let seed_map = seed_raw
            .as_object()
            .ok_or_else(|| unprocessable("settings.values must be a JSON object"))?;
        for (k, v) in seed_map {
            let Some(def) = schema_by_key.get(k.as_str()) else {
                return Err(unprocessable(format!(
                    "Unknown setting key '{k}' in settings.values is not defined in settings.schema"
                )));
            };
            let validated = validate_setting_value(def, v, allow_http_urls)?;
            if overwrite_existing || !merged.contains_key(k) {
                merged.insert(k.clone(), validated);
            }
        }
    }

    for def in schema {
        if !merged.contains_key(&def.key) {
            if let Some(ref default_val) = def.default {
                merged.insert(def.key.clone(), default_val.clone());
            }
        }
    }

    let out = Value::Object(merged);
    validate_json_size(&out, "values", MAX_SETTINGS_VALUES_BYTES)
        .map_err(|e| unprocessable(e.to_string()))?;
    Ok(out)
}
