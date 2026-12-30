use crate::domain::models::Warehouse;
use crate::domain::repositories::{CreateWarehouseData, UpdateWarehouseData, WarehouseRepository};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

fn default_true() -> bool {
    true
}

fn default_empty_object() -> serde_json::Value {
    serde_json::json!({})
}

/// Request payload for creating a warehouse (`POST /v1/warehouses`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateWarehouseCommand {
    pub name: String,
    pub code: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default = "default_empty_object")]
    pub metadata: serde_json::Value,
}

/// Request payload for updating a warehouse (`PATCH /v1/warehouses/{id}`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateWarehouseCommand {
    pub name: Option<String>,
    pub code: Option<String>,
    pub is_default: Option<bool>,
    pub is_active: Option<bool>,
    pub metadata: Option<serde_json::Value>,
}

fn validate_warehouse_name(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 150 {
        return Err(AppError::UnprocessableEntity {
            message: "Warehouse name must be between 1 and 150 characters".to_string(),
            errors: vec![ValidationErrorDetail::new(
                "name",
                "Must be between 1 and 150 characters",
            )
            .with_code("invalid_warehouse_name")],
        });
    }
    Ok(trimmed.to_string())
}

fn validate_warehouse_code(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_uppercase();
    let valid_chars = normalized
        .bytes()
        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
    if normalized.is_empty() || normalized.len() > 64 || !valid_chars {
        return Err(AppError::UnprocessableEntity {
            message: "Warehouse code must be 1..=64 uppercase alphanumeric, '-', or '_' characters"
                .to_string(),
            errors: vec![ValidationErrorDetail::new(
                "code",
                "Use 1..=64 alphanumeric, '-', or '_' characters (e.g. MAIN, BOD-01)",
            )
            .with_code("invalid_warehouse_code")],
        });
    }
    Ok(normalized)
}

fn validate_metadata_object(val: &serde_json::Value) -> Result<(), AppError> {
    if !val.is_object() {
        return Err(AppError::UnprocessableEntity {
            message: "Warehouse metadata must be a JSON object".to_string(),
            errors: vec![
                ValidationErrorDetail::new("metadata", "Must be a JSON object")
                    .with_code("invalid_metadata"),
            ],
        });
    }
    Ok(())
}

pub struct ListWarehousesUseCase {
    repo: Arc<dyn WarehouseRepository>,
}

impl ListWarehousesUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn WarehouseRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<Vec<Warehouse>, AppError> {
        self.repo.list(tenant_id).await
    }
}

pub struct CreateWarehouseUseCase {
    repo: Arc<dyn WarehouseRepository>,
}

impl CreateWarehouseUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn WarehouseRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: CreateWarehouseCommand,
    ) -> Result<Warehouse, AppError> {
        let name = validate_warehouse_name(&cmd.name)?;
        let code = validate_warehouse_code(&cmd.code)?;
        validate_metadata_object(&cmd.metadata)?;

        self.repo
            .create(
                tenant_id,
                CreateWarehouseData {
                    name,
                    code,
                    is_default: cmd.is_default,
                    is_active: cmd.is_active,
                    metadata: cmd.metadata,
                },
            )
            .await
    }
}

pub struct UpdateWarehouseUseCase {
    repo: Arc<dyn WarehouseRepository>,
}

impl UpdateWarehouseUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn WarehouseRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
        cmd: UpdateWarehouseCommand,
    ) -> Result<Warehouse, AppError> {
        if cmd.name.is_none()
            && cmd.code.is_none()
            && cmd.is_default.is_none()
            && cmd.is_active.is_none()
            && cmd.metadata.is_none()
        {
            return Err(AppError::BadRequest(
                "At least one field must be provided to update a warehouse".to_string(),
            ));
        }

        let name = match cmd.name {
            Some(raw) => Some(validate_warehouse_name(&raw)?),
            None => None,
        };
        let code = match cmd.code {
            Some(raw) => Some(validate_warehouse_code(&raw)?),
            None => None,
        };
        if let Some(ref meta) = cmd.metadata {
            validate_metadata_object(meta)?;
        }

        self.repo
            .update(
                tenant_id,
                warehouse_id,
                UpdateWarehouseData {
                    name,
                    code,
                    is_default: cmd.is_default,
                    is_active: cmd.is_active,
                    metadata: cmd.metadata,
                },
            )
            .await
    }
}

pub struct DeleteWarehouseUseCase {
    repo: Arc<dyn WarehouseRepository>,
}

impl DeleteWarehouseUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn WarehouseRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid, warehouse_id: Uuid) -> Result<(), AppError> {
        let deleted = self.repo.soft_delete(tenant_id, warehouse_id).await?;
        if !deleted {
            return Err(AppError::NotFound(format!(
                "Warehouse '{warehouse_id}' not found"
            )));
        }
        Ok(())
    }
}
