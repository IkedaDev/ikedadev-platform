use super::client_tags::canonicalize_client_tags;
use super::custom_fields::validate_required_custom_fields;
use crate::domain::models::{Client, NewClientParams};
use crate::domain::repositories::{ClientRepository, ClientTagRepository, CustomFieldRepository};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of quick tags allowed per client.
pub const MAX_CLIENT_TAGS: usize = 30;

/// Maximum character length for a single client tag.
pub const MAX_CLIENT_TAG_LEN: usize = 50;

/// Request payload for creating a new end-customer client.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateClientCommand {
    /// Full legal or display name of the client.
    pub full_name: String,
    /// Optional contact email (unique per tenant among active clients).
    pub email: Option<String>,
    /// Optional phone number.
    pub phone: Option<String>,
    /// Optional tax identifier (e.g. RUT, VAT; unique per tenant among active clients).
    pub tax_id: Option<String>,
    /// Optional address.
    pub address: Option<String>,
    /// Optional internal notes.
    pub notes: Option<String>,
    /// Optional linked external/portal user ID.
    pub external_user_id: Option<Uuid>,
    /// Whether the client is active (defaults to `true`).
    pub is_active: Option<bool>,
    /// Optional quick tags for segmentation and filtering.
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// Optional flexible JSONB metadata.
    pub metadata: Option<serde_json::Value>,
}

/// Application use case: validates and creates a new CRM client for a tenant.
pub struct CreateClientUseCase {
    client_repo: Arc<dyn ClientRepository>,
    custom_field_repo: Option<Arc<dyn CustomFieldRepository>>,
    tag_repo: Option<Arc<dyn ClientTagRepository>>,
}

impl CreateClientUseCase {
    /// Constructs a new `CreateClientUseCase`.
    pub fn new(client_repo: Arc<dyn ClientRepository>) -> Self {
        Self {
            client_repo,
            custom_field_repo: None,
            tag_repo: None,
        }
    }

    /// Attaches a custom field repository to enforce tenant-level `is_required` definitions.
    #[must_use]
    pub fn with_custom_field_repo(mut self, repo: Arc<dyn CustomFieldRepository>) -> Self {
        self.custom_field_repo = Some(repo);
        self
    }

    /// Attaches a tag catalog repository to validate and canonicalize client tags.
    #[must_use]
    pub fn with_tag_repo(mut self, repo: Arc<dyn ClientTagRepository>) -> Self {
        self.tag_repo = Some(repo);
        self
    }

    /// Executes client validation, uniqueness checks, and persistence.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: CreateClientCommand,
    ) -> Result<Client, AppError> {
        let full_name = cmd.full_name.trim().to_string();
        if full_name.is_empty() {
            return Err(AppError::BadRequest(
                "Client 'full_name' cannot be empty".to_string(),
            ));
        }

        let email = normalize_optional_str(cmd.email).map(|s| s.to_lowercase());
        let tax_id = normalize_optional_str(cmd.tax_id);
        let phone = normalize_optional_str(cmd.phone);
        let address = normalize_optional_str(cmd.address);
        let notes = normalize_optional_str(cmd.notes);

        if let Some(ref e) = email {
            if self
                .client_repo
                .find_by_email(tenant_id, e)
                .await?
                .is_some()
            {
                return Err(AppError::Conflict(format!(
                    "A client with email '{e}' already exists in this tenant"
                )));
            }
        }

        if let Some(ref t) = tax_id {
            if self
                .client_repo
                .find_by_tax_id(tenant_id, t)
                .await?
                .is_some()
            {
                return Err(AppError::Conflict(format!(
                    "A client with tax_id '{t}' already exists in this tenant"
                )));
            }
        }

        let metadata = cmd.metadata.unwrap_or_else(|| serde_json::json!({}));
        if !metadata.is_object() {
            return Err(AppError::BadRequest(
                "Client 'metadata' must be a JSON object".to_string(),
            ));
        }

        if let Some(ref cf_repo) = self.custom_field_repo {
            let defs = cf_repo.list(tenant_id).await?;
            validate_required_custom_fields(&defs, &metadata)?;
        }

        let raw_tags = cmd.tags.unwrap_or_default();
        let tags = if let Some(ref tag_repo) = self.tag_repo {
            if raw_tags.is_empty() {
                Vec::new()
            } else {
                let catalog = tag_repo.list(tenant_id).await?;
                canonicalize_client_tags(raw_tags, &catalog, &[])?
            }
        } else {
            normalize_tags(raw_tags)?
        };

        let client = Client::new(NewClientParams {
            tenant_id,
            full_name,
            email,
            phone,
            tax_id,
            address,
            notes,
            external_user_id: cmd.external_user_id,
            is_active: cmd.is_active.unwrap_or(true),
            tags,
            metadata,
        });

        self.client_repo.create(tenant_id, &client).await
    }
}

pub(crate) fn normalize_tags(raw: Vec<String>) -> Result<Vec<String>, AppError> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tag in raw {
        let trimmed = tag.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.chars().count() > MAX_CLIENT_TAG_LEN {
            return Err(AppError::BadRequest(format!(
                "Client tag cannot exceed {MAX_CLIENT_TAG_LEN} characters"
            )));
        }
        let lower = trimmed.to_lowercase();
        if seen.insert(lower) {
            out.push(trimmed.to_string());
        }
    }
    if out.len() > MAX_CLIENT_TAGS {
        return Err(AppError::BadRequest(format!(
            "Client cannot have more than {MAX_CLIENT_TAGS} tags"
        )));
    }
    Ok(out)
}

pub(crate) fn normalize_optional_str(input: Option<String>) -> Option<String> {
    input.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}
