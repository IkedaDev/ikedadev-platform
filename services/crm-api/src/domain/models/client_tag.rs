use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of tag definitions allowed per tenant.
pub const MAX_CLIENT_TAGS_PER_TENANT: usize = 50;

/// Maximum character length of a catalog tag name.
pub const MAX_CLIENT_TAG_NAME_LEN: usize = 40;

/// Visual badge tone from the Kropy Design System palette.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TagTone {
    Blue,
    Green,
    Amber,
    Red,
    #[default]
    Gray,
}

impl TagTone {
    /// Database string representation.
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Blue => "blue",
            Self::Green => "green",
            Self::Amber => "amber",
            Self::Red => "red",
            Self::Gray => "gray",
        }
    }

    /// Parses from database string representation.
    #[must_use]
    pub fn parse_str(value: &str) -> Option<Self> {
        match value.trim() {
            "blue" => Some(Self::Blue),
            "green" => Some(Self::Green),
            "amber" => Some(Self::Amber),
            "red" => Some(Self::Red),
            "gray" => Some(Self::Gray),
            _ => None,
        }
    }
}

/// Tenant-level client tag definition managed by `tenant:admin` / `platform:admin`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ClientTag {
    /// Unique identifier.
    pub id: Uuid,
    /// Owning tenant identifier (enforced via PostgreSQL RLS).
    pub tenant_id: Uuid,
    /// Canonical display name (unique case-insensitively per tenant, 1–40 chars).
    pub name: String,
    /// Visual badge tone (`blue`, `green`, `amber`, `red`, `gray`).
    pub tone: TagTone,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last modification timestamp in UTC.
    pub updated_at: DateTime<Utc>,
}

impl ClientTag {
    /// Constructs a new `ClientTag` with generated UUID and UTC timestamps.
    #[must_use]
    pub fn new(tenant_id: Uuid, name: String, tone: TagTone) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4(),
            tenant_id,
            name,
            tone,
            created_at: now,
            updated_at: now,
        }
    }
}
