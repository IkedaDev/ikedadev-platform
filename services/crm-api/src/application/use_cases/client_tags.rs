use super::create_client::MAX_CLIENT_TAGS;
use crate::domain::models::{
    ClientTag, TagTone, MAX_CLIENT_TAGS_PER_TENANT, MAX_CLIENT_TAG_NAME_LEN,
};
use crate::domain::repositories::ClientTagRepository;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Payload for creating a tenant-level client tag definition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateClientTagCommand {
    /// Display name (trimmed, 1–40 chars, unique case-insensitively per tenant).
    pub name: String,
    /// Optional Kropy visual tone (defaults to `gray`).
    #[serde(default)]
    pub tone: TagTone,
}

/// Payload for updating a tenant-level client tag definition.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateClientTagCommand {
    /// Optional renamed tag (propagates atomically to `clients.tags` via `array_replace`).
    pub name: Option<String>,
    /// Optional updated Kropy visual tone.
    pub tone: Option<TagTone>,
}

/// Lists all tag definitions for a tenant ordered alphabetically.
pub struct ListClientTagsUseCase {
    repo: Arc<dyn ClientTagRepository>,
}

impl ListClientTagsUseCase {
    pub fn new(repo: Arc<dyn ClientTagRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<Vec<ClientTag>, AppError> {
        self.repo.list(tenant_id).await
    }
}

/// Creates a new tag definition in the tenant catalog.
pub struct CreateClientTagUseCase {
    repo: Arc<dyn ClientTagRepository>,
}

impl CreateClientTagUseCase {
    pub fn new(repo: Arc<dyn ClientTagRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: CreateClientTagCommand,
    ) -> Result<ClientTag, AppError> {
        let name = validate_tag_name(&cmd.name)?;

        let existing_count = self.repo.count(tenant_id).await?;
        if existing_count >= MAX_CLIENT_TAGS_PER_TENANT {
            return Err(AppError::BadRequest(format!(
                "Maximum number of client tags per tenant ({MAX_CLIENT_TAGS_PER_TENANT}) reached"
            )));
        }

        if self.repo.find_by_name_ci(tenant_id, &name).await?.is_some() {
            return Err(AppError::Conflict(format!(
                "A client tag named '{name}' already exists in this tenant"
            )));
        }

        let tag = ClientTag::new(tenant_id, name, cmd.tone);
        self.repo.create(tenant_id, &tag).await
    }
}

/// Updates a tag definition and atomically propagates name changes to `clients.tags`.
pub struct UpdateClientTagUseCase {
    repo: Arc<dyn ClientTagRepository>,
}

impl UpdateClientTagUseCase {
    pub fn new(repo: Arc<dyn ClientTagRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        cmd: UpdateClientTagCommand,
    ) -> Result<ClientTag, AppError> {
        let mut tag = self
            .repo
            .find_by_id(tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Client tag '{id}' not found")))?;

        let mut old_name_for_propagation: Option<String> = None;

        if let Some(raw_name) = cmd.name {
            let next_name = validate_tag_name(&raw_name)?;
            if let Some(existing) = self.repo.find_by_name_ci(tenant_id, &next_name).await? {
                if existing.id != id {
                    return Err(AppError::Conflict(format!(
                        "A client tag named '{next_name}' already exists in this tenant"
                    )));
                }
            }
            if next_name != tag.name {
                old_name_for_propagation = Some(tag.name.clone());
                tag.name = next_name;
            }
        }

        if let Some(tone) = cmd.tone {
            tag.tone = tone;
        }

        self.repo
            .update_with_propagation(tenant_id, &tag, old_name_for_propagation.as_deref())
            .await
    }
}

/// Deletes a tag definition from the catalog while preserving historical tags on existing clients.
pub struct DeleteClientTagUseCase {
    repo: Arc<dyn ClientTagRepository>,
}

impl DeleteClientTagUseCase {
    pub fn new(repo: Arc<dyn ClientTagRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let deleted = self.repo.delete(tenant_id, id).await?;
        if !deleted {
            return Err(AppError::NotFound(format!("Client tag '{id}' not found")));
        }
        Ok(())
    }
}

/// Validates and canonicalizes client tags against the tenant's `client_tags` catalog.
///
/// - Matches case-insensitively against `catalog` and persists the catalog's canonical `name`.
/// - Preserves historical tags already assigned to the client (`existing_client_tags`) even if
///   their definition was deleted from the catalog.
/// - Rejects unknown new tags with `400 BadRequest`.
/// - Deduplicates preserving order and enforces `MAX_CLIENT_TAGS`.
pub fn canonicalize_client_tags(
    raw_tags: Vec<String>,
    catalog: &[ClientTag],
    existing_client_tags: &[String],
) -> Result<Vec<String>, AppError> {
    let catalog_map: HashMap<String, &str> = catalog
        .iter()
        .map(|t| (t.name.to_lowercase(), t.name.as_str()))
        .collect();

    let existing_map: HashMap<String, &str> = existing_client_tags
        .iter()
        .map(|t| (t.trim().to_lowercase(), t.as_str()))
        .collect();

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for raw in raw_tags {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();

        let canonical = if let Some(&cat_name) = catalog_map.get(&lower) {
            cat_name.to_string()
        } else if let Some(&hist_name) = existing_map.get(&lower) {
            hist_name.to_string()
        } else {
            return Err(AppError::BadRequest(format!(
                "Tag '{trimmed}' is not defined in this tenant's tag catalog"
            )));
        };

        if seen.insert(canonical.to_lowercase()) {
            out.push(canonical);
        }
    }

    if out.len() > MAX_CLIENT_TAGS {
        return Err(AppError::BadRequest(format!(
            "Client cannot have more than {MAX_CLIENT_TAGS} tags"
        )));
    }

    Ok(out)
}

fn validate_tag_name(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "Client tag 'name' cannot be empty".to_string(),
        ));
    }
    if trimmed.chars().count() > MAX_CLIENT_TAG_NAME_LEN {
        return Err(AppError::BadRequest(format!(
            "Client tag 'name' cannot exceed {MAX_CLIENT_TAG_NAME_LEN} characters"
        )));
    }
    Ok(trimmed.to_string())
}
