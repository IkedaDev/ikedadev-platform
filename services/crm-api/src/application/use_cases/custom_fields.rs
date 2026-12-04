use crate::domain::models::{
    is_valid_custom_field_key, normalize_options, slugify_custom_field_key, ClientCustomField,
    CustomFieldType, NewCustomFieldParams, MAX_CUSTOM_FIELDS_PER_TENANT,
    MAX_CUSTOM_FIELD_LABEL_LEN, MAX_CUSTOM_FIELD_OPTIONS,
};
use crate::domain::repositories::CustomFieldRepository;
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Payload for creating a tenant-level custom field definition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateCustomFieldCommand {
    /// Human-readable label shown in forms and client cards (e.g. `"Peso (kg)"`).
    pub label: String,
    /// Optional explicit `snake_case` key (`^[a-z][a-z0-9_]{0,63}$`). Auto-generated from `label` when omitted.
    #[serde(default)]
    pub key: Option<String>,
    /// Field input type (`text`, `number`, `date`, `boolean`, `select`).
    pub field_type: CustomFieldType,
    /// Options for `select` fields (at least one non-empty option required when `field_type == "select"`).
    #[serde(default)]
    pub options: Vec<String>,
    /// Optional placeholder hint.
    #[serde(default)]
    pub placeholder: Option<String>,
    /// Whether the field is required when creating/updating client metadata.
    #[serde(default)]
    pub is_required: bool,
    /// Optional explicit sort order (defaults to `0`).
    #[serde(default)]
    pub sort_order: i32,
}

/// Payload for updating a tenant-level custom field definition (`key` is immutable).
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateCustomFieldCommand {
    /// Optional updated human-readable label.
    pub label: Option<String>,
    /// Optional updated field type.
    pub field_type: Option<CustomFieldType>,
    /// Optional updated options list (required when resulting `field_type == "select"`).
    pub options: Option<Vec<String>>,
    /// Optional updated placeholder (send empty string to clear).
    pub placeholder: Option<String>,
    /// Optional updated required flag.
    pub is_required: Option<bool>,
    /// Optional updated sort order.
    pub sort_order: Option<i32>,
}

/// Lists all custom field definitions for a tenant ordered by `sort_order ASC, created_at ASC`.
pub struct ListCustomFieldsUseCase {
    repo: Arc<dyn CustomFieldRepository>,
}

impl ListCustomFieldsUseCase {
    pub fn new(repo: Arc<dyn CustomFieldRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<Vec<ClientCustomField>, AppError> {
        self.repo.list(tenant_id).await
    }
}

/// Creates a new custom field definition for a tenant.
pub struct CreateCustomFieldUseCase {
    repo: Arc<dyn CustomFieldRepository>,
}

impl CreateCustomFieldUseCase {
    pub fn new(repo: Arc<dyn CustomFieldRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: CreateCustomFieldCommand,
    ) -> Result<ClientCustomField, AppError> {
        let label = validate_label(&cmd.label)?;

        let existing_count = self.repo.count(tenant_id).await?;
        if existing_count >= MAX_CUSTOM_FIELDS_PER_TENANT {
            return Err(AppError::BadRequest(format!(
                "Maximum number of custom fields per tenant ({MAX_CUSTOM_FIELDS_PER_TENANT}) reached"
            )));
        }

        let key = match cmd.key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => {
                let normalized = explicit.to_lowercase();
                if !is_valid_custom_field_key(&normalized) {
                    return Err(AppError::BadRequest(
                        "Custom field 'key' must match ^[a-z][a-z0-9_]{0,63}$".to_string(),
                    ));
                }
                normalized
            }
            None => {
                let generated = slugify_custom_field_key(&label);
                if !is_valid_custom_field_key(&generated) {
                    return Err(AppError::BadRequest(
                        "Could not derive a valid snake_case key from 'label'".to_string(),
                    ));
                }
                generated
            }
        };

        if self.repo.find_by_key(tenant_id, &key).await?.is_some() {
            return Err(AppError::Conflict(format!(
                "A custom field with key '{key}' already exists in this tenant"
            )));
        }

        let options = validate_options(cmd.field_type, cmd.options)?;
        let placeholder = normalize_placeholder(cmd.placeholder)?;

        let field = ClientCustomField::new(NewCustomFieldParams {
            tenant_id,
            key,
            label,
            field_type: cmd.field_type,
            options,
            placeholder,
            is_required: cmd.is_required,
            sort_order: cmd.sort_order,
        });

        self.repo.create(tenant_id, &field).await
    }
}

/// Updates an existing custom field definition (`key` is strictly immutable).
pub struct UpdateCustomFieldUseCase {
    repo: Arc<dyn CustomFieldRepository>,
}

impl UpdateCustomFieldUseCase {
    pub fn new(repo: Arc<dyn CustomFieldRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        cmd: UpdateCustomFieldCommand,
    ) -> Result<ClientCustomField, AppError> {
        let mut field = self
            .repo
            .find_by_id(tenant_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Custom field '{id}' not found")))?;

        if let Some(raw_label) = cmd.label {
            field.label = validate_label(&raw_label)?;
        }

        if let Some(next_type) = cmd.field_type {
            field.field_type = next_type;
        }

        let candidate_options = cmd.options.unwrap_or_else(|| field.options.clone());
        field.options = validate_options(field.field_type, candidate_options)?;

        if let Some(raw_placeholder) = cmd.placeholder {
            field.placeholder = normalize_placeholder(Some(raw_placeholder))?;
        }

        if let Some(is_required) = cmd.is_required {
            field.is_required = is_required;
        }

        if let Some(sort_order) = cmd.sort_order {
            field.sort_order = sort_order;
        }

        self.repo.update(tenant_id, &field).await
    }
}

/// Deletes a custom field definition while leaving historical `clients.metadata` values untouched.
pub struct DeleteCustomFieldUseCase {
    repo: Arc<dyn CustomFieldRepository>,
}

impl DeleteCustomFieldUseCase {
    pub fn new(repo: Arc<dyn CustomFieldRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let deleted = self.repo.delete(tenant_id, id).await?;
        if !deleted {
            return Err(AppError::NotFound(format!("Custom field '{id}' not found")));
        }
        Ok(())
    }
}

/// Validates that all active `is_required` custom fields have non-empty values in `metadata`.
pub fn validate_required_custom_fields(
    definitions: &[ClientCustomField],
    metadata: &serde_json::Value,
) -> Result<(), AppError> {
    let Some(obj) = metadata.as_object() else {
        return Err(AppError::BadRequest(
            "Client 'metadata' must be a JSON object".to_string(),
        ));
    };

    for def in definitions.iter().filter(|d| d.is_required) {
        let present = match obj.get(&def.key) {
            None | Some(serde_json::Value::Null) => false,
            Some(serde_json::Value::String(s)) => !s.trim().is_empty(),
            Some(serde_json::Value::Bool(_)) => true,
            Some(serde_json::Value::Number(_)) => true,
            Some(serde_json::Value::Array(a)) => !a.is_empty(),
            Some(serde_json::Value::Object(m)) => !m.is_empty(),
        };

        if !present {
            return Err(AppError::BadRequest(format!(
                "Required custom field '{}' ('{}') is missing",
                def.label, def.key
            )));
        }
    }

    Ok(())
}

fn validate_label(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "Custom field 'label' cannot be empty".to_string(),
        ));
    }
    if trimmed.chars().count() > MAX_CUSTOM_FIELD_LABEL_LEN {
        return Err(AppError::BadRequest(format!(
            "Custom field 'label' cannot exceed {MAX_CUSTOM_FIELD_LABEL_LEN} characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_options(
    field_type: CustomFieldType,
    raw_options: Vec<String>,
) -> Result<Vec<String>, AppError> {
    if field_type != CustomFieldType::Select {
        return Ok(Vec::new());
    }
    let normalized = normalize_options(raw_options);
    if normalized.is_empty() {
        return Err(AppError::BadRequest(
            "Custom field of type 'select' requires at least one non-empty option".to_string(),
        ));
    }
    if normalized.len() > MAX_CUSTOM_FIELD_OPTIONS {
        return Err(AppError::BadRequest(format!(
            "Custom field 'options' cannot exceed {MAX_CUSTOM_FIELD_OPTIONS} entries"
        )));
    }
    if normalized.iter().any(|o| o.chars().count() > 100) {
        return Err(AppError::BadRequest(
            "Each custom field option cannot exceed 100 characters".to_string(),
        ));
    }
    Ok(normalized)
}

fn normalize_placeholder(raw: Option<String>) -> Result<Option<String>, AppError> {
    match raw {
        None => Ok(None),
        Some(val) => {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.chars().count() > 200 {
                Err(AppError::BadRequest(
                    "Custom field 'placeholder' cannot exceed 200 characters".to_string(),
                ))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
    }
}
