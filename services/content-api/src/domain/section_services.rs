use crate::domain::models::{SectionFieldDefinition, SectionFieldType};
use crate::domain::services::{
    normalize_slug, sanitize_html, validate_json_size, validate_public_url,
};
use ikeda_core::error::AppError;
use serde_json::{Map, Value};
use std::collections::HashSet;

/// Maximum number of top-level fields allowed in `fields_schema`.
pub const MAX_SECTION_FIELDS: usize = 50;
/// Maximum number of sub-fields allowed inside a `repeater` field.
pub const MAX_REPEATER_SUBFIELDS: usize = 20;
/// Maximum number of items allowed inside a `repeater` array in `content`.
pub const MAX_REPEATER_ITEMS: usize = 100;
/// Maximum serialized byte size for `fields_schema` JSONB (64 KiB).
pub const MAX_FIELDS_SCHEMA_BYTES: usize = 64 * 1024;
/// Maximum serialized byte size for `content` JSONB (512 KiB).
pub const MAX_SECTION_CONTENT_BYTES: usize = 512 * 1024;
/// Maximum length for `section_key`.
pub const MAX_SECTION_KEY_LEN: usize = 100;
/// Maximum length for a field `key`.
pub const MAX_FIELD_KEY_LEN: usize = 64;

/// Normalizes and validates a section key into ASCII kebab-case (`1..=100` chars).
pub fn normalize_section_key(raw: &str) -> Result<String, AppError> {
    let normalized = normalize_slug(raw, MAX_SECTION_KEY_LEN);
    if normalized.is_empty() {
        return Err(AppError::BadRequest(
            "section_key must contain at least one alphanumeric ASCII character".to_string(),
        ));
    }
    Ok(normalized)
}

/// Validates a field key (lowercase ASCII letters, digits, underscores or hyphens, starting with alphanumeric).
fn validate_field_key(raw: &str, context: &str) -> Result<String, AppError> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > MAX_FIELD_KEY_LEN {
        return Err(AppError::BadRequest(format!(
            "{context}: field key must be between 1 and {MAX_FIELD_KEY_LEN} characters"
        )));
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return Err(AppError::BadRequest(format!(
            "{context}: field key cannot be empty"
        )));
    };
    if !first.is_ascii_alphanumeric() {
        return Err(AppError::BadRequest(format!(
            "{context}: field key '{trimmed}' must start with an ASCII letter or digit"
        )));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err(AppError::BadRequest(format!(
            "{context}: field key '{trimmed}' may only contain ASCII letters, digits, '_' or '-'"
        )));
    }
    Ok(trimmed)
}

/// Validates and normalizes `fields_schema`:
/// - Max `MAX_SECTION_FIELDS` top-level fields.
/// - Unique keys within top-level fields and within each repeater's sub-fields.
/// - Repeater depth strictly limited to 1 (no nested repeaters) with at least 1 sub-field.
/// - Serialized payload <= `MAX_FIELDS_SCHEMA_BYTES`.
pub fn validate_fields_schema(
    fields: &[SectionFieldDefinition],
) -> Result<Vec<SectionFieldDefinition>, AppError> {
    if fields.len() > MAX_SECTION_FIELDS {
        return Err(AppError::BadRequest(format!(
            "fields_schema cannot exceed {MAX_SECTION_FIELDS} fields"
        )));
    }

    let mut seen_keys = HashSet::with_capacity(fields.len());
    let mut normalized = Vec::with_capacity(fields.len());

    for (idx, field) in fields.iter().enumerate() {
        let ctx = format!("fields_schema[{idx}]");
        let key = validate_field_key(&field.key, &ctx)?;
        if !seen_keys.insert(key.clone()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate field key '{key}' in fields_schema"
            )));
        }

        let label = field.label.trim().to_string();
        if label.is_empty() || label.len() > 150 {
            return Err(AppError::BadRequest(format!(
                "{ctx} ('{key}'): label must be between 1 and 150 characters"
            )));
        }

        let placeholder = field
            .placeholder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.len() > 255 {
                    Err(AppError::BadRequest(format!(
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
                if s.len() > 500 {
                    Err(AppError::BadRequest(format!(
                        "{ctx} ('{key}'): help_text exceeds 500 characters"
                    )))
                } else {
                    Ok(s.to_string())
                }
            })
            .transpose()?;

        let subfields = match field.field_type {
            SectionFieldType::Repeater => {
                let raw_subs = field.fields.as_deref().unwrap_or(&[]);
                if raw_subs.is_empty() {
                    return Err(AppError::BadRequest(format!(
                        "{ctx} ('{key}'): repeater field must define at least one sub-field"
                    )));
                }
                if raw_subs.len() > MAX_REPEATER_SUBFIELDS {
                    return Err(AppError::BadRequest(format!(
                        "{ctx} ('{key}'): repeater cannot exceed {MAX_REPEATER_SUBFIELDS} sub-fields"
                    )));
                }

                let mut seen_sub_keys = HashSet::with_capacity(raw_subs.len());
                let mut norm_subs = Vec::with_capacity(raw_subs.len());

                for (s_idx, sub) in raw_subs.iter().enumerate() {
                    let s_ctx = format!("fields_schema[{idx}].fields[{s_idx}]");
                    if sub.field_type == SectionFieldType::Repeater {
                        return Err(AppError::BadRequest(format!(
                            "{s_ctx}: nested repeaters are not allowed (maximum depth is 1)"
                        )));
                    }
                    let s_key = validate_field_key(&sub.key, &s_ctx)?;
                    if !seen_sub_keys.insert(s_key.clone()) {
                        return Err(AppError::BadRequest(format!(
                            "Duplicate sub-field key '{s_key}' inside repeater '{key}'"
                        )));
                    }
                    let s_label = sub.label.trim().to_string();
                    if s_label.is_empty() || s_label.len() > 150 {
                        return Err(AppError::BadRequest(format!(
                            "{s_ctx} ('{s_key}'): label must be between 1 and 150 characters"
                        )));
                    }
                    let s_placeholder = sub
                        .placeholder
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            if s.len() > 255 {
                                Err(AppError::BadRequest(format!(
                                    "{s_ctx} ('{s_key}'): placeholder exceeds 255 characters"
                                )))
                            } else {
                                Ok(s.to_string())
                            }
                        })
                        .transpose()?;
                    let s_help = sub
                        .help_text
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            if s.len() > 500 {
                                Err(AppError::BadRequest(format!(
                                    "{s_ctx} ('{s_key}'): help_text exceeds 500 characters"
                                )))
                            } else {
                                Ok(s.to_string())
                            }
                        })
                        .transpose()?;

                    norm_subs.push(SectionFieldDefinition {
                        key: s_key,
                        label: s_label,
                        field_type: sub.field_type,
                        required: sub.required,
                        placeholder: s_placeholder,
                        help_text: s_help,
                        fields: None,
                    });
                }

                Some(norm_subs)
            }
            _ => {
                if let Some(subs) = &field.fields {
                    if !subs.is_empty() {
                        return Err(AppError::BadRequest(format!(
                            "{ctx} ('{key}'): only repeater fields may define sub-fields"
                        )));
                    }
                }
                None
            }
        };

        normalized.push(SectionFieldDefinition {
            key,
            label,
            field_type: field.field_type,
            required: field.required,
            placeholder,
            help_text,
            fields: subfields,
        });
    }

    let serialized = serde_json::to_value(&normalized)
        .map_err(|e| AppError::BadRequest(format!("Invalid fields_schema: {e}")))?;
    validate_json_size(&serialized, "fields_schema", MAX_FIELDS_SCHEMA_BYTES)?;

    Ok(normalized)
}

/// Sanitizes and validates a single scalar (non-repeater) field value.
fn validate_and_sanitize_scalar(
    def: &SectionFieldDefinition,
    raw: Option<&Value>,
    path: &str,
    enforce_required: bool,
    allow_http_urls: bool,
) -> Result<Option<Value>, AppError> {
    let val = match raw {
        None | Some(Value::Null) => {
            if enforce_required && def.required {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' ({}) is required",
                    def.label
                )));
            }
            return Ok(None);
        }
        Some(v) => v,
    };

    match def.field_type {
        SectionFieldType::Text | SectionFieldType::Textarea => {
            let s = val
                .as_str()
                .ok_or_else(|| AppError::BadRequest(format!("Field '{path}' must be a string")))?;
            let max_len = if def.field_type == SectionFieldType::Text {
                500
            } else {
                10_000
            };
            if s.len() > max_len {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' exceeds maximum length of {max_len} characters"
                )));
            }
            if enforce_required && def.required && s.trim().is_empty() {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' ({}) is required",
                    def.label
                )));
            }
            Ok(Some(Value::String(s.to_string())))
        }
        SectionFieldType::Email => {
            let s = val
                .as_str()
                .ok_or_else(|| AppError::BadRequest(format!("Field '{path}' must be a string")))?;
            let trimmed = s.trim();
            if trimmed.is_empty() {
                if enforce_required && def.required {
                    return Err(AppError::BadRequest(format!(
                        "Field '{path}' ({}) is required",
                        def.label
                    )));
                }
                return Ok(Some(Value::String(String::new())));
            }
            if trimmed.len() > 254
                || !trimmed.contains('@')
                || trimmed.contains(char::is_whitespace)
            {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' must be a valid email address"
                )));
            }
            Ok(Some(Value::String(trimmed.to_string())))
        }
        SectionFieldType::Phone => {
            let s = val
                .as_str()
                .ok_or_else(|| AppError::BadRequest(format!("Field '{path}' must be a string")))?;
            let trimmed = s.trim();
            if trimmed.is_empty() {
                if enforce_required && def.required {
                    return Err(AppError::BadRequest(format!(
                        "Field '{path}' ({}) is required",
                        def.label
                    )));
                }
                return Ok(Some(Value::String(String::new())));
            }
            if trimmed.len() > 40 {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' exceeds maximum phone length of 40 characters"
                )));
            }
            Ok(Some(Value::String(trimmed.to_string())))
        }
        SectionFieldType::Image | SectionFieldType::Url => {
            let s = val.as_str().ok_or_else(|| {
                AppError::BadRequest(format!("Field '{path}' must be a URL string"))
            })?;
            let trimmed = s.trim();
            if trimmed.is_empty() {
                if enforce_required && def.required {
                    return Err(AppError::BadRequest(format!(
                        "Field '{path}' ({}) is required",
                        def.label
                    )));
                }
                return Ok(Some(Value::String(String::new())));
            }
            let validated = validate_public_url(trimmed, path, allow_http_urls)?;
            Ok(Some(Value::String(validated)))
        }
        SectionFieldType::Boolean => {
            let b = val
                .as_bool()
                .ok_or_else(|| AppError::BadRequest(format!("Field '{path}' must be a boolean")))?;
            Ok(Some(Value::Bool(b)))
        }
        SectionFieldType::Number => {
            if !val.is_number() {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' must be a number"
                )));
            }
            Ok(Some(val.clone()))
        }
        SectionFieldType::Richtext => {
            let (json_val, raw_html) = match val {
                Value::Object(map) => {
                    let json_part = map
                        .get("json")
                        .cloned()
                        .unwrap_or_else(|| serde_json::json!({}));
                    let html_part = map
                        .get("html")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    (json_part, html_part)
                }
                Value::String(s) => (serde_json::json!({}), s.clone()),
                _ => {
                    return Err(AppError::BadRequest(format!(
                        "Field '{path}' must be a richtext object {{ \"json\", \"html\" }}"
                    )));
                }
            };

            let sanitized_html = sanitize_html(&raw_html);
            if enforce_required && def.required && sanitized_html.trim().is_empty() {
                return Err(AppError::BadRequest(format!(
                    "Field '{path}' ({}) is required",
                    def.label
                )));
            }

            let mut out = Map::new();
            out.insert("json".to_string(), json_val);
            out.insert("html".to_string(), Value::String(sanitized_html));
            Ok(Some(Value::Object(out)))
        }
        SectionFieldType::Repeater => Err(AppError::BadRequest(format!(
            "Field '{path}': nested repeaters are not supported"
        ))),
    }
}

/// Validates and sanitizes `content` JSONB against `fields_schema`:
/// - Always sanitizes every `richtext` field (top-level and inside `repeater`) with `ammonia`.
/// - Always validates `https://` URLs on `image` and `url` fields (allowing `http://` only if `allow_http_urls`).
/// - Enforces `required` fields when `enforce_required == true` (on publish or while editing a `PUBLISHED` section).
/// - Enforces `MAX_REPEATER_ITEMS` and `MAX_SECTION_CONTENT_BYTES`.
pub fn validate_and_sanitize_content(
    schema: &[SectionFieldDefinition],
    raw_content: &Value,
    enforce_required: bool,
    allow_http_urls: bool,
) -> Result<Value, AppError> {
    validate_json_size(raw_content, "content", MAX_SECTION_CONTENT_BYTES)?;

    let input_map = raw_content.as_object().ok_or_else(|| {
        AppError::BadRequest(
            "content must be a JSON object keyed by fields_schema keys".to_string(),
        )
    })?;

    let mut sanitized_map = Map::new();

    for def in schema {
        let raw_val = input_map.get(&def.key);

        if def.field_type == SectionFieldType::Repeater {
            let subdefs = def.fields.as_deref().unwrap_or(&[]);
            match raw_val {
                None | Some(Value::Null) => {
                    if enforce_required && def.required {
                        return Err(AppError::BadRequest(format!(
                            "Field '{}' ({}) requires at least one item",
                            def.key, def.label
                        )));
                    }
                    sanitized_map.insert(def.key.clone(), Value::Array(Vec::new()));
                }
                Some(Value::Array(items)) => {
                    if items.len() > MAX_REPEATER_ITEMS {
                        return Err(AppError::BadRequest(format!(
                            "Field '{}' cannot exceed {MAX_REPEATER_ITEMS} items",
                            def.key
                        )));
                    }
                    if enforce_required && def.required && items.is_empty() {
                        return Err(AppError::BadRequest(format!(
                            "Field '{}' ({}) requires at least one item",
                            def.key, def.label
                        )));
                    }

                    let mut sanitized_items = Vec::with_capacity(items.len());
                    for (idx, item) in items.iter().enumerate() {
                        let item_obj = item.as_object().ok_or_else(|| {
                            AppError::BadRequest(format!(
                                "Field '{}[{idx}]' must be a JSON object",
                                def.key
                            ))
                        })?;
                        let mut clean_item = Map::new();
                        for sub in subdefs {
                            let sub_path = format!("{}[{idx}].{}", def.key, sub.key);
                            if let Some(clean_val) = validate_and_sanitize_scalar(
                                sub,
                                item_obj.get(&sub.key),
                                &sub_path,
                                enforce_required,
                                allow_http_urls,
                            )? {
                                clean_item.insert(sub.key.clone(), clean_val);
                            }
                        }
                        sanitized_items.push(Value::Object(clean_item));
                    }
                    sanitized_map.insert(def.key.clone(), Value::Array(sanitized_items));
                }
                Some(_) => {
                    return Err(AppError::BadRequest(format!(
                        "Field '{}' must be an array of items",
                        def.key
                    )));
                }
            }
        } else if let Some(clean_val) =
            validate_and_sanitize_scalar(def, raw_val, &def.key, enforce_required, allow_http_urls)?
        {
            sanitized_map.insert(def.key.clone(), clean_val);
        }
    }

    let out = Value::Object(sanitized_map);
    validate_json_size(&out, "content", MAX_SECTION_CONTENT_BYTES)?;
    Ok(out)
}
