use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Platform-reserved subdomains / worker names that tenants must never claim.
pub const RESERVED_SUBDOMAINS: &[&str] = &[
    "portal",
    "portal-qa",
    "api",
    "api-qa",
    "bff",
    "bff-qa",
    "www",
    "mail",
    "admin",
    "auth",
    "cdn",
    "media",
    "edge",
    "static",
    "assets",
    "kropy",
    "kropy-platform",
    "kropy-bff",
    "kropy-portal",
    "kropy-templates",
    "kropy-bootstrap",
    "kropy-tenants",
    "kropy-qa",
    "kropy-prod",
    "platform-bff-qa",
    "ikeda",
];

/// Platform-reserved subdomain / worker name prefixes that tenants must never claim.
pub const RESERVED_SUBDOMAIN_PREFIXES: &[&str] = &["api-", "bff-", "portal-", "platform-"];

/// Deployment topology for a tenant's public website.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum DeploymentMode {
    #[default]
    #[serde(rename = "DEDICATED_WORKER")]
    DedicatedWorker,
    #[serde(rename = "SHARED_EDGE_ENGINE")]
    SharedEdgeEngine,
}

impl DeploymentMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DedicatedWorker => "DEDICATED_WORKER",
            Self::SharedEdgeEngine => "SHARED_EDGE_ENGINE",
        }
    }
}

impl TryFrom<&str> for DeploymentMode {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value.trim() {
            "DEDICATED_WORKER" => Ok(Self::DedicatedWorker),
            "SHARED_EDGE_ENGINE" => Ok(Self::SharedEdgeEngine),
            other => Err(AppError::BadRequest(format!(
                "Invalid deployment_mode '{other}'. Expected DEDICATED_WORKER or SHARED_EDGE_ENGINE"
            ))),
        }
    }
}

/// Commercial tier of the tenant's website.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum SiteTier {
    #[default]
    #[serde(rename = "template")]
    Template,
    #[serde(rename = "semi-custom")]
    SemiCustom,
    #[serde(rename = "enterprise")]
    Enterprise,
}

impl SiteTier {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Template => "template",
            Self::SemiCustom => "semi-custom",
            Self::Enterprise => "enterprise",
        }
    }
}

impl TryFrom<&str> for SiteTier {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value.trim() {
            "template" => Ok(Self::Template),
            "semi-custom" => Ok(Self::SemiCustom),
            "enterprise" => Ok(Self::Enterprise),
            other => Err(AppError::BadRequest(format!(
                "Invalid site_tier '{other}'. Expected template, semi-custom, or enterprise"
            ))),
        }
    }
}

/// Runtime execution mode of the deployed site.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum RuntimeMode {
    #[default]
    #[serde(rename = "static-only")]
    StaticOnly,
    #[serde(rename = "hybrid-worker")]
    HybridWorker,
}

impl RuntimeMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaticOnly => "static-only",
            Self::HybridWorker => "hybrid-worker",
        }
    }
}

impl TryFrom<&str> for RuntimeMode {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value.trim() {
            "static-only" => Ok(Self::StaticOnly),
            "hybrid-worker" => Ok(Self::HybridWorker),
            other => Err(AppError::BadRequest(format!(
                "Invalid runtime_mode '{other}'. Expected static-only or hybrid-worker"
            ))),
        }
    }
}

/// Verification and activation status for a tenant's custom domain (Cloudflare for SaaS).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum CustomDomainStatus {
    #[default]
    #[serde(rename = "NONE")]
    None,
    #[serde(rename = "PENDING_DNS")]
    PendingDns,
    #[serde(rename = "ACTIVE")]
    Active,
    #[serde(rename = "ERROR")]
    Error,
}

impl CustomDomainStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "NONE",
            Self::PendingDns => "PENDING_DNS",
            Self::Active => "ACTIVE",
            Self::Error => "ERROR",
        }
    }
}

impl TryFrom<&str> for CustomDomainStatus {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, AppError> {
        match value.trim() {
            "NONE" => Ok(Self::None),
            "PENDING_DNS" => Ok(Self::PendingDns),
            "ACTIVE" => Ok(Self::Active),
            "ERROR" => Ok(Self::Error),
            other => Err(AppError::BadRequest(format!(
                "Invalid custom_domain_status '{other}'. Expected NONE, PENDING_DNS, ACTIVE, or ERROR"
            ))),
        }
    }
}

/// Provisioning lifecycle state of the tenant's website deployment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum ProvisioningStatus {
    #[default]
    #[serde(rename = "PENDING")]
    Pending,
    #[serde(rename = "PROVISIONING")]
    Provisioning,
    #[serde(rename = "ACTIVE")]
    Active,
    #[serde(rename = "FAILED")]
    Failed,
    #[serde(rename = "DEPROVISIONED")]
    Deprovisioned,
}

impl ProvisioningStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::Provisioning => "PROVISIONING",
            Self::Active => "ACTIVE",
            Self::Failed => "FAILED",
            Self::Deprovisioned => "DEPROVISIONED",
        }
    }
}

impl TryFrom<&str> for ProvisioningStatus {
    type Error = AppError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value.trim() {
            "PENDING" => Ok(Self::Pending),
            "PROVISIONING" => Ok(Self::Provisioning),
            "ACTIVE" => Ok(Self::Active),
            "FAILED" => Ok(Self::Failed),
            "DEPROVISIONED" => Ok(Self::Deprovisioned),
            other => Err(AppError::BadRequest(format!(
                "Invalid provisioning_status '{other}'. Expected PENDING, PROVISIONING, ACTIVE, FAILED, or DEPROVISIONED"
            ))),
        }
    }
}

/// Tenant website deployment metadata record (stored in `tenant_deployments` under RLS).
/// Never stores plaintext API keys or platform secrets.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TenantDeployment {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub deployment_mode: DeploymentMode,
    pub template_id: String,
    pub site_tier: SiteTier,
    pub runtime_mode: RuntimeMode,
    pub worker_name: String,
    pub site_theme: String,
    pub default_domain: String,
    pub custom_domain: Option<String>,
    pub custom_domain_status: CustomDomainStatus,
    pub custom_hostname_id: Option<String>,
    pub custom_domain_verification: Option<serde_json::Value>,
    pub cloudflare_trigger_uuid: Option<String>,
    pub provisioned_api_key_id: Option<Uuid>,
    pub provisioning_status: ProvisioningStatus,
    pub last_provisioned_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Returns `true` if `label` matches `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`.
#[must_use]
pub fn is_valid_dns_label(label: &str) -> bool {
    let bytes = label.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        return false;
    }
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    if !(last.is_ascii_lowercase() || last.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// Returns `true` if `label` (case-insensitive) is a platform-reserved subdomain/worker name
/// or starts with a platform-reserved infrastructure prefix.
#[must_use]
pub fn is_reserved_subdomain(label: &str) -> bool {
    let normalized = label.trim().to_ascii_lowercase();
    RESERVED_SUBDOMAINS.contains(&normalized.as_str())
        || RESERVED_SUBDOMAIN_PREFIXES
            .iter()
            .any(|prefix| normalized.starts_with(prefix))
}

/// Normalizes and validates a Cloudflare Worker name (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
/// and rejects platform-reserved names.
pub fn validate_worker_name(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_lowercase();
    if !is_valid_dns_label(&normalized) {
        return Err(AppError::BadRequest(
            "worker_name must be 1..=63 characters matching ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$"
                .to_string(),
        ));
    }
    if is_reserved_subdomain(&normalized) {
        return Err(AppError::BadRequest(format!(
            "worker_name '{normalized}' is reserved by the platform"
        )));
    }
    Ok(normalized)
}

/// Normalizes and validates a fully-qualified domain name (FQDN).
/// When `reject_reserved_first_label` is `true` (used for `default_domain`), rejects
/// platform-reserved subdomains such as `portal.ikedadev.com` or `api.ikedadev.com`.
pub fn validate_domain_hostname(
    raw: &str,
    field_name: &str,
    reject_reserved_first_label: bool,
) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() || normalized.len() > 253 {
        return Err(AppError::BadRequest(format!(
            "{field_name} must be a valid hostname between 1 and 253 characters"
        )));
    }
    if normalized.contains("://")
        || normalized.contains('/')
        || normalized.contains(':')
        || normalized.contains(char::is_whitespace)
        || normalized.starts_with('.')
        || normalized.ends_with('.')
    {
        return Err(AppError::BadRequest(format!(
            "{field_name} must be a bare hostname without scheme, port, or path"
        )));
    }

    let labels: Vec<&str> = normalized.split('.').collect();
    if labels.len() < 2 {
        return Err(AppError::BadRequest(format!(
            "{field_name} must be a fully-qualified domain name with at least two labels"
        )));
    }

    for label in &labels {
        if !is_valid_dns_label(label) {
            return Err(AppError::BadRequest(format!(
                "{field_name} contains invalid DNS label '{label}'"
            )));
        }
    }

    // Reject IPv4 literals or all-numeric TLDs
    if let Some(tld) = labels.last() {
        if tld.len() < 2 || tld.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AppError::BadRequest(format!(
                "{field_name} has an invalid top-level domain '{tld}'"
            )));
        }
    }

    if reject_reserved_first_label {
        if let Some(first_label) = labels.first() {
            if is_reserved_subdomain(first_label) {
                return Err(AppError::BadRequest(format!(
                    "{field_name} subdomain '{first_label}' is reserved by the platform"
                )));
            }
        }
    }

    Ok(normalized)
}

/// Normalizes and validates a catalog `template_id` (e.g. `services-meadow`, `anami-masoterapia`).
pub fn validate_template_id(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() || normalized.len() > 100 {
        return Err(AppError::BadRequest(
            "template_id must be between 1 and 100 characters".to_string(),
        ));
    }
    let valid = normalized
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
    if !valid || !normalized.as_bytes()[0].is_ascii_alphanumeric() {
        return Err(AppError::BadRequest(
            "template_id must start with an alphanumeric character and contain only [a-z0-9_-]"
                .to_string(),
        ));
    }
    Ok(normalized)
}

/// Normalizes and validates a `site_theme` identifier (e.g. `default`, `meadow`, `botanical`).
pub fn validate_site_theme(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() || normalized.len() > 64 {
        return Err(AppError::BadRequest(
            "site_theme must be between 1 and 64 characters".to_string(),
        ));
    }
    let valid = normalized
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
    if !valid || !normalized.as_bytes()[0].is_ascii_alphanumeric() {
        return Err(AppError::BadRequest(
            "site_theme must start with an alphanumeric character and contain only [a-z0-9_-]"
                .to_string(),
        ));
    }
    Ok(normalized)
}
