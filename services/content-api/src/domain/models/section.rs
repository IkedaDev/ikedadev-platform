use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Publication lifecycle status for a dynamic website section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SectionStatus {
    Draft,
    Published,
}

impl SectionStatus {
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "DRAFT",
            Self::Published => "PUBLISHED",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "DRAFT" => Some(Self::Draft),
            "PUBLISHED" => Some(Self::Published),
            _ => None,
        }
    }
}

/// Supported schema-driven field types for `site_sections.fields_schema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SectionFieldType {
    Text,
    Textarea,
    Richtext,
    Image,
    Url,
    Email,
    Phone,
    Boolean,
    Number,
    Repeater,
}

/// Definition of a single configurable field inside `fields_schema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SectionFieldDefinition {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: SectionFieldType,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help_text: Option<String>,
    /// Sub-field definitions when `field_type == SectionFieldType::Repeater` (max depth 1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(no_recursion)]
    pub fields: Option<Vec<SectionFieldDefinition>>,
}

/// Multi-tenant dynamic website section (`site_sections`), decoupled from blog articles.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SiteSection {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub section_key: String,
    pub title: String,
    pub description: Option<String>,
    pub display_order: i32,
    pub fields_schema: Vec<SectionFieldDefinition>,
    pub content: serde_json::Value,
    pub status: SectionStatus,
    pub is_structure_locked: bool,
    pub published_at: Option<DateTime<Utc>>,
    pub updated_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Supported schema version for Site Section JSON blueprints.
pub const SITE_SECTION_BLUEPRINT_SCHEMA_VERSION: u32 = 1;

/// Maximum number of sections allowed in a single blueprint import request (anti-DoS).
pub const MAX_BLUEPRINT_SECTIONS: usize = 50;

/// Portable, tenant-agnostic definition of a single section inside a JSON blueprint.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SiteSectionBlueprintItem {
    pub section_key: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub display_order: i32,
    #[serde(default)]
    pub fields_schema: Vec<SectionFieldDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<serde_json::Value>,
    #[serde(default = "default_blueprint_status")]
    pub status: SectionStatus,
    #[serde(default = "default_blueprint_structure_locked")]
    pub is_structure_locked: bool,
}

const fn default_blueprint_status() -> SectionStatus {
    SectionStatus::Draft
}

const fn default_blueprint_structure_locked() -> bool {
    true
}

/// Portable JSON Blueprint (`schema_version: 1`) for exporting/importing `site_sections`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SiteSectionBlueprint {
    #[serde(alias = "schemaVersion")]
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    pub exported_at: DateTime<Utc>,
    pub sections: Vec<SiteSectionBlueprintItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<crate::domain::models::SiteSettingsBlueprint>,
}

/// Merge strategy for `POST /v1/sections/import`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SectionImportMode {
    /// Creates missing sections and skips any `section_key` already present in the tenant.
    #[default]
    CreateOnly,
    /// Creates missing sections and updates schema/metadata on existing ones without touching client content.
    SyncSchema,
}

/// Summary returned by `POST /v1/sections/import`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImportSectionsResult {
    pub created: usize,
    pub updated: usize,
    pub skipped: usize,
    pub section_keys: Vec<String>,
}
