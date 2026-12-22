use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Supported schema-driven setting field types for `site_settings.settings_schema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SiteSettingFieldType {
    Color,
    Select,
    Boolean,
    Text,
    Textarea,
    Number,
    Image,
    Url,
}

/// Option entry for `SiteSettingFieldType::Select`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SiteSettingOption {
    pub value: String,
    pub label: String,
}

/// Definition of a single configurable template design parameter inside `settings_schema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SiteSettingFieldDefinition {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: SiteSettingFieldType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<SiteSettingOption>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_context: Option<String>,
}

/// Per-tenant schema-driven template design configuration (`site_settings`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SiteSettings {
    pub tenant_id: Uuid,
    pub template_id: Option<String>,
    pub schema_version: i32,
    pub settings_schema: Vec<SiteSettingFieldDefinition>,
    pub values: serde_json::Value,
    pub updated_by: Option<Uuid>,
    pub created_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

impl SiteSettings {
    /// Returns a clean default empty state when the tenant has not configured `site_settings` yet.
    #[must_use]
    pub fn empty(tenant_id: Uuid) -> Self {
        Self {
            tenant_id,
            template_id: None,
            schema_version: 1,
            settings_schema: Vec::new(),
            values: serde_json::json!({}),
            updated_by: None,
            created_at: None,
            updated_at: None,
        }
    }
}

/// Optional template design settings block embedded in portable JSON Blueprints (`schema_version: 1`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SiteSettingsBlueprint {
    pub template_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<i32>,
    #[serde(default, alias = "settings_schema")]
    pub schema: Vec<SiteSettingFieldDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub values: Option<serde_json::Value>,
}
