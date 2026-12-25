use super::client_tags::canonicalize_client_tags;
use super::create_client::{normalize_optional_str, normalize_tags};
use super::custom_fields::validate_required_custom_fields;
use crate::domain::models::{Client, ClientCustomField, CustomFieldType, NewClientParams};
use crate::domain::repositories::{ClientRepository, ClientTagRepository, CustomFieldRepository};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of client rows accepted in a single `POST /v1/clients/bulk` request.
pub const MAX_BULK_IMPORT_ITEMS: usize = 200;

/// Behavior when an incoming row matches an existing active client in the same tenant.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DuplicateMode {
    /// Leave existing client untouched and count the row as skipped.
    #[default]
    Skip,
    /// Update the existing client within the same tenant, merging metadata/custom fields.
    Upsert,
}

/// Single client row inside a bulk import payload.
///
/// Any `tenant_id` field sent by the caller is intentionally omitted and ignored:
/// tenant ownership is always derived exclusively from `TenantContext`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct BulkClientInput {
    /// Optional 1-based source row number (e.g. Excel row) for accurate error reporting.
    #[serde(default)]
    pub row_number: Option<usize>,
    /// Full legal or display name of the client (required).
    pub full_name: String,
    /// Optional contact email (used for per-tenant deduplication when present).
    #[serde(default)]
    pub email: Option<String>,
    /// Optional contact phone number.
    #[serde(default)]
    pub phone: Option<String>,
    /// Optional tax identifier such as RUT/DNI/VAT (used for per-tenant deduplication when present).
    #[serde(default)]
    pub tax_id: Option<String>,
    /// Optional physical or billing address.
    #[serde(default)]
    pub address: Option<String>,
    /// Optional internal notes.
    #[serde(default)]
    pub notes: Option<String>,
    /// Whether the client is active (defaults to `true` on create).
    #[serde(default)]
    pub is_active: Option<bool>,
    /// Optional quick tags validated against the tenant's `client_tags` catalog.
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// Optional custom field values keyed by `client_custom_fields.key`.
    #[serde(default)]
    pub custom_fields: Option<Map<String, Value>>,
    /// Optional flexible JSONB metadata object (merged before `custom_fields`).
    #[serde(default)]
    pub metadata: Option<Value>,
}

/// Request payload for `POST /v1/clients/bulk`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BulkImportClientsCommand {
    /// Duplicate handling strategy (`SKIP` or `UPSERT`).
    #[serde(default)]
    pub duplicate_mode: DuplicateMode,
    /// Batch of client rows to import (1..=200).
    pub items: Vec<BulkClientInput>,
}

/// Per-row validation or persistence error returned by bulk import.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct BulkRowError {
    /// 1-based row number (`row_number` if provided, otherwise 1-based item index).
    pub row: usize,
    /// Optional field name associated with the error.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    /// Human-readable error message.
    pub message: String,
}

/// Aggregated result of a bulk import batch (partial success).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct BulkImportResult {
    /// Number of new records created.
    pub created: usize,
    /// Number of existing records updated (`UPSERT` mode).
    pub updated: usize,
    /// Number of duplicate records skipped (`SKIP` mode).
    pub skipped: usize,
    /// Number of rows that failed validation or persistence.
    pub failed: usize,
    /// Detailed per-row errors.
    pub errors: Vec<BulkRowError>,
}

/// Application use case: imports a validated JSON batch of clients with strict tenant isolation
/// and partial-success error reporting.
pub struct BulkImportClientsUseCase {
    client_repo: Arc<dyn ClientRepository>,
    custom_field_repo: Option<Arc<dyn CustomFieldRepository>>,
    tag_repo: Option<Arc<dyn ClientTagRepository>>,
}

impl BulkImportClientsUseCase {
    /// Constructs a new `BulkImportClientsUseCase`.
    pub fn new(client_repo: Arc<dyn ClientRepository>) -> Self {
        Self {
            client_repo,
            custom_field_repo: None,
            tag_repo: None,
        }
    }

    /// Attaches a custom field repository to validate tenant-scoped custom fields.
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

    /// Executes bulk import for a single tenant.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: BulkImportClientsCommand,
    ) -> Result<BulkImportResult, AppError> {
        if cmd.items.is_empty() {
            return Err(AppError::UnprocessableEntity {
                message: "Bulk import payload must contain at least 1 item".to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "items",
                    "At least 1 item is required",
                )],
            });
        }

        if cmd.items.len() > MAX_BULK_IMPORT_ITEMS {
            return Err(AppError::UnprocessableEntity {
                message: format!(
                    "Bulk import supports at most {MAX_BULK_IMPORT_ITEMS} items per request (received {})",
                    cmd.items.len()
                ),
                errors: vec![ValidationErrorDetail::new(
                    "items",
                    format!("Maximum {MAX_BULK_IMPORT_ITEMS} items allowed per request"),
                )],
            });
        }

        let custom_field_defs = match self.custom_field_repo {
            Some(ref repo) => repo.list(tenant_id).await?,
            None => Vec::new(),
        };
        let custom_field_map: HashMap<&str, &ClientCustomField> = custom_field_defs
            .iter()
            .map(|def| (def.key.as_str(), def))
            .collect();

        let tag_catalog = match self.tag_repo {
            Some(ref repo) => Some(repo.list(tenant_id).await?),
            None => None,
        };

        let mut result = BulkImportResult::default();

        // Preload existing tenant clients matching any email or tax_id in this batch (eliminates N+1).
        let mut unique_emails = HashSet::new();
        let mut unique_tax_ids = HashSet::new();
        for item in &cmd.items {
            if let Some(email) =
                normalize_optional_str(item.email.clone()).map(|s| s.to_lowercase())
            {
                unique_emails.insert(email);
            }
            if let Some(tax_id) = normalize_optional_str(item.tax_id.clone()) {
                unique_tax_ids.insert(tax_id);
            }
        }

        let email_list: Vec<String> = unique_emails.into_iter().collect();
        let tax_id_list: Vec<String> = unique_tax_ids.into_iter().collect();

        let preloaded_by_email = if email_list.is_empty() {
            Vec::new()
        } else {
            self.client_repo
                .find_by_emails_batch(tenant_id, &email_list)
                .await?
        };
        let preloaded_by_tax = if tax_id_list.is_empty() {
            Vec::new()
        } else {
            self.client_repo
                .find_by_tax_ids_batch(tenant_id, &tax_id_list)
                .await?
        };

        let mut state = BatchClientState::from_preloaded(preloaded_by_email, preloaded_by_tax);

        for (idx, input) in cmd.items.into_iter().enumerate() {
            let row = input.row_number.unwrap_or(idx + 1);
            match stage_client_row(
                tenant_id,
                cmd.duplicate_mode,
                row,
                input,
                &custom_field_defs,
                &custom_field_map,
                tag_catalog.as_deref(),
                &mut state,
            ) {
                Ok(RowOutcome::Created) => result.created += 1,
                Ok(RowOutcome::Updated) => result.updated += 1,
                Ok(RowOutcome::Skipped) => result.skipped += 1,
                Err((field, message)) => {
                    result.failed += 1;
                    result.errors.push(BulkRowError {
                        row,
                        field,
                        message,
                    });
                }
            }
        }

        // Persist coalesced creates in batch, falling back per-client only on DB conflict/error.
        if !state.create_order.is_empty() {
            let to_create: Vec<Client> = state
                .create_order
                .iter()
                .filter_map(|id| state.clients_by_id.get(id).cloned())
                .collect();

            if self
                .client_repo
                .create_batch(tenant_id, &to_create)
                .await
                .is_err()
            {
                for client in &to_create {
                    if let Err(err) = self.client_repo.create(tenant_id, client).await {
                        rollback_client_rows(
                            &mut result,
                            state.rows_by_client.get(&client.id),
                            err.client_message(),
                        );
                    }
                }
            }
        }

        // Persist coalesced updates in batch, falling back per-client only on DB conflict/error.
        if !state.update_order.is_empty() {
            let to_update: Vec<Client> = state
                .update_order
                .iter()
                .filter_map(|id| state.clients_by_id.get(id).cloned())
                .collect();

            if self
                .client_repo
                .update_batch(tenant_id, &to_update)
                .await
                .is_err()
            {
                for client in &to_update {
                    if let Err(err) = self.client_repo.update(tenant_id, client).await {
                        rollback_client_rows(
                            &mut result,
                            state.rows_by_client.get(&client.id),
                            err.client_message(),
                        );
                    }
                }
            }
        }

        result.errors.sort_by_key(|e| e.row);

        Ok(result)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RowOutcome {
    Created,
    Updated,
    Skipped,
}

struct BatchClientState {
    clients_by_id: HashMap<Uuid, Client>,
    email_to_id: HashMap<String, Uuid>,
    tax_id_to_id: HashMap<String, Uuid>,
    pending_create_ids: HashSet<Uuid>,
    create_order: Vec<Uuid>,
    pending_update_ids: HashSet<Uuid>,
    update_order: Vec<Uuid>,
    rows_by_client: HashMap<Uuid, Vec<(usize, RowOutcome)>>,
}

impl BatchClientState {
    fn from_preloaded(by_email: Vec<Client>, by_tax: Vec<Client>) -> Self {
        let mut state = Self {
            clients_by_id: HashMap::new(),
            email_to_id: HashMap::new(),
            tax_id_to_id: HashMap::new(),
            pending_create_ids: HashSet::new(),
            create_order: Vec::new(),
            pending_update_ids: HashSet::new(),
            update_order: Vec::new(),
            rows_by_client: HashMap::new(),
        };
        for client in by_email.into_iter().chain(by_tax) {
            state.index_client(client);
        }
        state
    }

    fn index_client(&mut self, client: Client) {
        if let Some(ref email) = client.email {
            self.email_to_id.insert(email.clone(), client.id);
        }
        if let Some(ref tax_id) = client.tax_id {
            self.tax_id_to_id.insert(tax_id.clone(), client.id);
        }
        self.clients_by_id.insert(client.id, client);
    }

    fn record_row(&mut self, client_id: Uuid, row: usize, outcome: RowOutcome) {
        self.rows_by_client
            .entry(client_id)
            .or_default()
            .push((row, outcome));
    }
}

fn rollback_client_rows(
    result: &mut BulkImportResult,
    affected_rows: Option<&Vec<(usize, RowOutcome)>>,
    message: String,
) {
    if let Some(rows) = affected_rows {
        for &(row, outcome) in rows {
            match outcome {
                RowOutcome::Created => result.created = result.created.saturating_sub(1),
                RowOutcome::Updated => result.updated = result.updated.saturating_sub(1),
                RowOutcome::Skipped => result.skipped = result.skipped.saturating_sub(1),
            }
            result.failed += 1;
            result.errors.push(BulkRowError {
                row,
                field: None,
                message: message.clone(),
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn stage_client_row(
    tenant_id: Uuid,
    duplicate_mode: DuplicateMode,
    row: usize,
    input: BulkClientInput,
    custom_field_defs: &[ClientCustomField],
    custom_field_map: &HashMap<&str, &ClientCustomField>,
    tag_catalog: Option<&[crate::domain::models::ClientTag]>,
    state: &mut BatchClientState,
) -> Result<RowOutcome, (Option<String>, String)> {
    let full_name = input.full_name.trim().to_string();
    if full_name.is_empty() {
        return Err((
            Some("full_name".to_string()),
            "Client 'full_name' cannot be empty".to_string(),
        ));
    }
    if full_name.chars().count() > 255 {
        return Err((
            Some("full_name".to_string()),
            "Client 'full_name' cannot exceed 255 characters".to_string(),
        ));
    }

    let email = normalize_optional_str(input.email).map(|s| s.to_lowercase());
    if let Some(ref e) = email {
        if e.chars().count() > 255 || !is_plausible_email(e) {
            return Err((
                Some("email".to_string()),
                format!("Invalid email address '{e}'"),
            ));
        }
    }

    let tax_id = normalize_optional_str(input.tax_id);
    if let Some(ref t) = tax_id {
        if t.chars().count() > 50 {
            return Err((
                Some("tax_id".to_string()),
                "Client 'tax_id' cannot exceed 50 characters".to_string(),
            ));
        }
    }

    let phone = normalize_optional_str(input.phone);
    if let Some(ref p) = phone {
        if p.chars().count() > 50 {
            return Err((
                Some("phone".to_string()),
                "Client 'phone' cannot exceed 50 characters".to_string(),
            ));
        }
    }

    let address = normalize_optional_str(input.address);
    let notes = normalize_optional_str(input.notes);

    let incoming_meta = build_and_validate_incoming_metadata(
        input.metadata,
        input.custom_fields,
        custom_field_map,
    )?;

    // Key-based deduplication strictly within `tenant_id` using preloaded + intra-batch state.
    // Rows without `email` and without `tax_id` NEVER match existing records.
    let existing_by_email = email
        .as_deref()
        .and_then(|e| state.email_to_id.get(e).copied());
    let existing_by_tax_id = tax_id
        .as_deref()
        .and_then(|t| state.tax_id_to_id.get(t).copied());

    let existing_id = match (existing_by_email, existing_by_tax_id) {
        (Some(by_email), Some(by_tax)) if by_email != by_tax => {
            return Err((
                Some("email".to_string()),
                "Row 'email' and 'tax_id' match two different existing clients in this tenant"
                    .to_string(),
            ));
        }
        (Some(by_email), _) => Some(by_email),
        (None, Some(by_tax)) => Some(by_tax),
        (None, None) => None,
    };

    if let Some(client_id) = existing_id {
        if duplicate_mode == DuplicateMode::Skip {
            return Ok(RowOutcome::Skipped);
        }

        let mut existing_client = match state.clients_by_id.get(&client_id).cloned() {
            Some(c) => c,
            None => {
                return Err((
                    None,
                    "Internal batch state error: indexed client missing".to_string(),
                ));
            }
        };

        let old_email = existing_client.email.clone();
        let old_tax_id = existing_client.tax_id.clone();

        existing_client.full_name = full_name;
        if let Some(e) = email {
            existing_client.email = Some(e);
        }
        if let Some(t) = tax_id {
            existing_client.tax_id = Some(t);
        }
        if let Some(p) = phone {
            existing_client.phone = Some(p);
        }
        if let Some(a) = address {
            existing_client.address = Some(a);
        }
        if let Some(n) = notes {
            existing_client.notes = Some(n);
        }
        if let Some(active) = input.is_active {
            existing_client.is_active = active;
        }

        if let Some(raw_tags) = input.tags {
            existing_client.tags = resolve_tags(raw_tags, tag_catalog, &existing_client.tags)
                .map_err(|err| (Some("tags".to_string()), err.client_message()))?;
        }

        // Preserve historical metadata keys on UPSERT by merging incoming keys on top.
        let mut merged_map = match existing_client.metadata {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        for (k, v) in incoming_meta {
            merged_map.insert(k, v);
        }
        let merged_meta = Value::Object(merged_map);

        if !custom_field_defs.is_empty() {
            validate_required_custom_fields(custom_field_defs, &merged_meta)
                .map_err(|err| (Some("custom_fields".to_string()), err.client_message()))?;
        }
        existing_client.metadata = merged_meta;

        // Refresh in-memory key indexes if email or tax_id changed.
        if old_email != existing_client.email {
            if let Some(ref old_e) = old_email {
                if state.email_to_id.get(old_e) == Some(&client_id) {
                    state.email_to_id.remove(old_e);
                }
            }
            if let Some(ref new_e) = existing_client.email {
                state.email_to_id.insert(new_e.clone(), client_id);
            }
        }
        if old_tax_id != existing_client.tax_id {
            if let Some(ref old_t) = old_tax_id {
                if state.tax_id_to_id.get(old_t) == Some(&client_id) {
                    state.tax_id_to_id.remove(old_t);
                }
            }
            if let Some(ref new_t) = existing_client.tax_id {
                state.tax_id_to_id.insert(new_t.clone(), client_id);
            }
        }

        state.clients_by_id.insert(client_id, existing_client);

        // Coalesce intra-batch create+upsert: never enqueue the same `id` in both create & update.
        if !state.pending_create_ids.contains(&client_id)
            && state.pending_update_ids.insert(client_id)
        {
            state.update_order.push(client_id);
        }
        state.record_row(client_id, row, RowOutcome::Updated);

        return Ok(RowOutcome::Updated);
    }

    let metadata = Value::Object(incoming_meta);
    if !custom_field_defs.is_empty() {
        validate_required_custom_fields(custom_field_defs, &metadata)
            .map_err(|err| (Some("custom_fields".to_string()), err.client_message()))?;
    }

    let tags = match input.tags {
        Some(raw_tags) => resolve_tags(raw_tags, tag_catalog, &[])
            .map_err(|err| (Some("tags".to_string()), err.client_message()))?,
        None => Vec::new(),
    };

    let client = Client::new(NewClientParams {
        tenant_id,
        full_name,
        email,
        phone,
        tax_id,
        address,
        notes,
        external_user_id: None,
        is_active: input.is_active.unwrap_or(true),
        tags,
        metadata,
    });

    let client_id = client.id;
    state.index_client(client);
    state.pending_create_ids.insert(client_id);
    state.create_order.push(client_id);
    state.record_row(client_id, row, RowOutcome::Created);

    Ok(RowOutcome::Created)
}

fn is_plausible_email(email: &str) -> bool {
    if email.chars().any(char::is_whitespace) {
        return false;
    }
    let mut parts = email.split('@');
    let Some(local) = parts.next() else {
        return false;
    };
    let Some(domain) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    !local.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.')
}

fn resolve_tags(
    raw_tags: Vec<String>,
    tag_catalog: Option<&[crate::domain::models::ClientTag]>,
    existing_client_tags: &[String],
) -> Result<Vec<String>, AppError> {
    if let Some(catalog) = tag_catalog {
        if raw_tags.is_empty() {
            Ok(Vec::new())
        } else {
            canonicalize_client_tags(raw_tags, catalog, existing_client_tags)
        }
    } else {
        normalize_tags(raw_tags)
    }
}

fn build_and_validate_incoming_metadata(
    raw_metadata: Option<Value>,
    raw_custom_fields: Option<Map<String, Value>>,
    defs_by_key: &HashMap<&str, &ClientCustomField>,
) -> Result<Map<String, Value>, (Option<String>, String)> {
    let mut combined = match raw_metadata {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(map)) => map,
        Some(_) => {
            return Err((
                Some("metadata".to_string()),
                "Client 'metadata' must be a JSON object".to_string(),
            ));
        }
    };

    if let Some(cf_map) = raw_custom_fields {
        for (k, v) in cf_map {
            combined.insert(k, v);
        }
    }

    let mut normalized = Map::with_capacity(combined.len());
    for (key, value) in combined {
        if value.is_null() {
            continue;
        }
        if let Some(str_val) = value.as_str() {
            if str_val.trim().is_empty() {
                continue;
            }
        }

        if let Some(def) = defs_by_key.get(key.as_str()) {
            let coerced = coerce_custom_field_value(def, value)
                .map_err(|msg| (Some(format!("custom_fields.{key}")), msg))?;
            normalized.insert(key, coerced);
        } else {
            normalized.insert(key, value);
        }
    }

    Ok(normalized)
}

fn coerce_custom_field_value(def: &ClientCustomField, value: Value) -> Result<Value, String> {
    match def.field_type {
        CustomFieldType::Text => match value {
            Value::String(s) => Ok(Value::String(s.trim().to_string())),
            Value::Number(n) => Ok(Value::String(n.to_string())),
            Value::Bool(b) => Ok(Value::String(b.to_string())),
            _ => Err(format!(
                "Custom field '{}' ({}) expects a text value",
                def.label, def.key
            )),
        },
        CustomFieldType::Number => match value {
            Value::Number(n) => Ok(Value::Number(n)),
            Value::String(s) => {
                let trimmed = s.trim().replace(',', ".");
                let parsed: f64 = trimmed.parse().map_err(|_| {
                    format!(
                        "Custom field '{}' ({}) must be a valid number",
                        def.label, def.key
                    )
                })?;
                if !parsed.is_finite() {
                    return Err(format!(
                        "Custom field '{}' ({}) must be a finite number",
                        def.label, def.key
                    ));
                }
                serde_json::Number::from_f64(parsed)
                    .map(Value::Number)
                    .ok_or_else(|| {
                        format!(
                            "Custom field '{}' ({}) must be a valid number",
                            def.label, def.key
                        )
                    })
            }
            _ => Err(format!(
                "Custom field '{}' ({}) must be a valid number",
                def.label, def.key
            )),
        },
        CustomFieldType::Boolean => match value {
            Value::Bool(b) => Ok(Value::Bool(b)),
            Value::String(s) => match s.trim().to_lowercase().as_str() {
                "true" | "1" | "si" | "sí" | "yes" => Ok(Value::Bool(true)),
                "false" | "0" | "no" => Ok(Value::Bool(false)),
                _ => Err(format!(
                    "Custom field '{}' ({}) must be a boolean (true/false, Sí/No)",
                    def.label, def.key
                )),
            },
            Value::Number(n) if n.as_i64() == Some(1) => Ok(Value::Bool(true)),
            Value::Number(n) if n.as_i64() == Some(0) => Ok(Value::Bool(false)),
            _ => Err(format!(
                "Custom field '{}' ({}) must be a boolean",
                def.label, def.key
            )),
        },
        CustomFieldType::Date => match value {
            Value::String(s) => {
                let trimmed = s.trim();
                if chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_ok() {
                    Ok(Value::String(trimmed.to_string()))
                } else {
                    Err(format!(
                        "Custom field '{}' ({}) must be a valid date in YYYY-MM-DD format",
                        def.label, def.key
                    ))
                }
            }
            _ => Err(format!(
                "Custom field '{}' ({}) must be a valid date in YYYY-MM-DD format",
                def.label, def.key
            )),
        },
        CustomFieldType::Select => {
            let candidate = match value {
                Value::String(s) => s.trim().to_string(),
                _ => {
                    return Err(format!(
                        "Custom field '{}' ({}) must be one of: {}",
                        def.label,
                        def.key,
                        def.options.join(", ")
                    ));
                }
            };
            if let Some(canonical) = def
                .options
                .iter()
                .find(|opt| opt.eq_ignore_ascii_case(&candidate))
            {
                Ok(Value::String(canonical.clone()))
            } else {
                Err(format!(
                    "Custom field '{}' ({}) has invalid option '{}' (allowed: {})",
                    def.label,
                    def.key,
                    candidate,
                    def.options.join(", ")
                ))
            }
        }
    }
}
