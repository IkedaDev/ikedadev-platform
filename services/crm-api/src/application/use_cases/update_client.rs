use super::client_tags::canonicalize_client_tags;
use super::create_client::{
    normalize_optional_str, normalize_tags, validate_client_text_field, MAX_CLIENT_NOTES_LEN,
};
use super::custom_fields::validate_required_custom_fields;
use crate::domain::models::Client;
use crate::domain::repositories::{ClientRepository, ClientTagRepository, CustomFieldRepository};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Request payload for partially updating an existing client.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateClientCommand {
    /// Optional updated full name.
    pub full_name: Option<String>,
    /// Optional updated email (unique per tenant among active clients).
    pub email: Option<String>,
    /// Optional updated phone number.
    pub phone: Option<String>,
    /// Optional updated tax ID (unique per tenant among active clients).
    pub tax_id: Option<String>,
    /// Optional updated address.
    pub address: Option<String>,
    /// Optional updated notes.
    pub notes: Option<String>,
    /// Optional updated linked external/portal user ID.
    pub external_user_id: Option<Uuid>,
    /// Optional updated active flag.
    pub is_active: Option<bool>,
    /// Optional updated quick tags array.
    pub tags: Option<Vec<String>>,
    /// Optional updated JSONB metadata object.
    pub metadata: Option<serde_json::Value>,
}

/// Application use case: partially updates a client while preserving per-tenant uniqueness.
pub struct UpdateClientUseCase {
    client_repo: Arc<dyn ClientRepository>,
    custom_field_repo: Option<Arc<dyn CustomFieldRepository>>,
    tag_repo: Option<Arc<dyn ClientTagRepository>>,
}

impl UpdateClientUseCase {
    /// Constructs a new `UpdateClientUseCase`.
    pub fn new(client_repo: Arc<dyn ClientRepository>) -> Self {
        Self {
            client_repo,
            custom_field_repo: None,
            tag_repo: None,
        }
    }

    /// Attaches a custom field repository to validate `is_required` definitions when `metadata` is sent.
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

    /// Executes partial client update.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        client_id: Uuid,
        cmd: UpdateClientCommand,
    ) -> Result<Client, AppError> {
        let mut client = self
            .client_repo
            .find_by_id(tenant_id, client_id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Client with ID '{client_id}' not found")))?;

        if let Some(name) = cmd.full_name {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Client 'full_name' cannot be empty".to_string(),
                ));
            }
            validate_client_text_field(trimmed, "full_name", Some(255))?;
            client.full_name = trimmed.to_string();
        }

        if let Some(raw_email) = cmd.email {
            let normalized = normalize_optional_str(Some(raw_email)).map(|s| s.to_lowercase());
            if let Some(ref email) = normalized {
                validate_client_text_field(email, "email", Some(255))?;
                if let Some(existing) = self.client_repo.find_by_email(tenant_id, email).await? {
                    if existing.id != client_id {
                        return Err(AppError::Conflict(format!(
                            "A client with email '{email}' already exists in this tenant"
                        )));
                    }
                }
            }
            client.email = normalized;
        }

        if let Some(raw_tax_id) = cmd.tax_id {
            let normalized = normalize_optional_str(Some(raw_tax_id));
            if let Some(ref tax_id) = normalized {
                validate_client_text_field(tax_id, "tax_id", Some(100))?;
                if let Some(existing) = self.client_repo.find_by_tax_id(tenant_id, tax_id).await? {
                    if existing.id != client_id {
                        return Err(AppError::Conflict(format!(
                            "A client with tax_id '{tax_id}' already exists in this tenant"
                        )));
                    }
                }
            }
            client.tax_id = normalized;
        }

        if let Some(phone) = cmd.phone {
            let normalized = normalize_optional_str(Some(phone));
            if let Some(ref v) = normalized {
                validate_client_text_field(v, "phone", Some(50))?;
            }
            client.phone = normalized;
        }

        if let Some(address) = cmd.address {
            let normalized = normalize_optional_str(Some(address));
            if let Some(ref v) = normalized {
                validate_client_text_field(v, "address", None)?;
            }
            client.address = normalized;
        }

        if let Some(notes) = cmd.notes {
            let normalized = normalize_optional_str(Some(notes));
            if let Some(ref v) = normalized {
                validate_client_text_field(v, "notes", Some(MAX_CLIENT_NOTES_LEN))?;
            }
            client.notes = normalized;
        }

        if let Some(external_user_id) = cmd.external_user_id {
            client.external_user_id = Some(external_user_id);
        }

        if let Some(is_active) = cmd.is_active {
            client.is_active = is_active;
        }

        if let Some(raw_tags) = cmd.tags {
            client.tags = if let Some(ref tag_repo) = self.tag_repo {
                if raw_tags.is_empty() {
                    Vec::new()
                } else {
                    let catalog = tag_repo.list(tenant_id).await?;
                    canonicalize_client_tags(raw_tags, &catalog, &client.tags)?
                }
            } else {
                normalize_tags(raw_tags)?
            };
        }

        if let Some(metadata) = cmd.metadata {
            if !metadata.is_object() {
                return Err(AppError::BadRequest(
                    "Client 'metadata' must be a JSON object".to_string(),
                ));
            }
            if let Some(ref cf_repo) = self.custom_field_repo {
                let defs = cf_repo.list(tenant_id).await?;
                validate_required_custom_fields(&defs, &metadata)?;
            }
            client.metadata = metadata;
        }

        self.client_repo.update(tenant_id, &client).await
    }
}
