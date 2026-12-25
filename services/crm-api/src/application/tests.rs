use super::use_cases::*;
use crate::domain::models::Client;
use crate::domain::repositories::{ClientRepository, ClientSearchPage};
use async_trait::async_trait;
use ikeda_core::criteria::{Criteria, Pagination};
use ikeda_core::error::AppError;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
pub struct MockClientRepository {
    pub clients: Mutex<Vec<Client>>,
    pub fail_create_batch: AtomicBool,
    pub fail_update_batch: AtomicBool,
    pub fail_create_email: Mutex<Option<String>>,
    pub create_batch_calls: AtomicUsize,
    pub update_batch_calls: AtomicUsize,
    pub find_by_email_calls: AtomicUsize,
}

#[async_trait]
impl ClientRepository for MockClientRepository {
    async fn create(&self, _tenant_id: Uuid, client: &Client) -> Result<Client, AppError> {
        if let Some(ref fail_email) = *self.fail_create_email.lock().unwrap() {
            if client.email.as_deref() == Some(fail_email.as_str()) {
                return Err(AppError::Conflict(
                    "Simulated concurrent duplicate email".to_string(),
                ));
            }
        }
        self.clients.lock().unwrap().push(client.clone());
        Ok(client.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Client>, AppError> {
        let lock = self.clients.lock().unwrap();
        Ok(lock
            .iter()
            .find(|c| c.tenant_id == tenant_id && c.id == id && !c.is_deleted())
            .cloned())
    }

    async fn find_by_email(
        &self,
        tenant_id: Uuid,
        email: &str,
    ) -> Result<Option<Client>, AppError> {
        self.find_by_email_calls.fetch_add(1, Ordering::SeqCst);
        let lock = self.clients.lock().unwrap();
        Ok(lock
            .iter()
            .find(|c| {
                c.tenant_id == tenant_id && !c.is_deleted() && c.email.as_deref() == Some(email)
            })
            .cloned())
    }

    async fn find_by_emails_batch(
        &self,
        tenant_id: Uuid,
        emails: &[String],
    ) -> Result<Vec<Client>, AppError> {
        if emails.is_empty() {
            return Ok(Vec::new());
        }
        let lock = self.clients.lock().unwrap();
        Ok(lock
            .iter()
            .filter(|c| {
                c.tenant_id == tenant_id
                    && !c.is_deleted()
                    && c.email
                        .as_deref()
                        .is_some_and(|e| emails.iter().any(|cand| cand == e))
            })
            .cloned()
            .collect())
    }

    async fn find_by_tax_id(
        &self,
        tenant_id: Uuid,
        tax_id: &str,
    ) -> Result<Option<Client>, AppError> {
        let lock = self.clients.lock().unwrap();
        Ok(lock
            .iter()
            .find(|c| {
                c.tenant_id == tenant_id && !c.is_deleted() && c.tax_id.as_deref() == Some(tax_id)
            })
            .cloned())
    }

    async fn find_by_tax_ids_batch(
        &self,
        tenant_id: Uuid,
        tax_ids: &[String],
    ) -> Result<Vec<Client>, AppError> {
        if tax_ids.is_empty() {
            return Ok(Vec::new());
        }
        let lock = self.clients.lock().unwrap();
        Ok(lock
            .iter()
            .filter(|c| {
                c.tenant_id == tenant_id
                    && !c.is_deleted()
                    && c.tax_id
                        .as_deref()
                        .is_some_and(|t| tax_ids.iter().any(|cand| cand == t))
            })
            .cloned()
            .collect())
    }

    async fn create_batch(
        &self,
        tenant_id: Uuid,
        clients: &[Client],
    ) -> Result<Vec<Client>, AppError> {
        self.create_batch_calls.fetch_add(1, Ordering::SeqCst);
        if clients.is_empty() {
            return Ok(Vec::new());
        }
        if self.fail_create_batch.load(Ordering::SeqCst) {
            return Err(AppError::Conflict("Simulated batch insert conflict".into()));
        }
        let mut lock = self.clients.lock().unwrap();
        let mut created = Vec::with_capacity(clients.len());
        for c in clients {
            assert_eq!(c.tenant_id, tenant_id);
            lock.push(c.clone());
            created.push(c.clone());
        }
        Ok(created)
    }

    async fn update_batch(
        &self,
        tenant_id: Uuid,
        clients: &[Client],
    ) -> Result<Vec<Client>, AppError> {
        self.update_batch_calls.fetch_add(1, Ordering::SeqCst);
        if clients.is_empty() {
            return Ok(Vec::new());
        }
        if self.fail_update_batch.load(Ordering::SeqCst) {
            return Err(AppError::Conflict("Simulated batch update conflict".into()));
        }
        let mut lock = self.clients.lock().unwrap();
        let mut updated = Vec::with_capacity(clients.len());
        for client in clients {
            if let Some(pos) = lock
                .iter()
                .position(|c| c.tenant_id == tenant_id && c.id == client.id && !c.is_deleted())
            {
                lock[pos] = client.clone();
                updated.push(client.clone());
            } else {
                return Err(AppError::NotFound("Client not found".into()));
            }
        }
        Ok(updated)
    }

    async fn update(&self, tenant_id: Uuid, client: &Client) -> Result<Client, AppError> {
        let mut lock = self.clients.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|c| c.tenant_id == tenant_id && c.id == client.id && !c.is_deleted())
        {
            lock[pos] = client.clone();
            Ok(client.clone())
        } else {
            Err(AppError::NotFound("Client not found".into()))
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.clients.lock().unwrap();
        if let Some(c) = lock
            .iter_mut()
            .find(|c| c.tenant_id == tenant_id && c.id == id && !c.is_deleted())
        {
            c.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<ClientSearchPage, AppError> {
        let lock = self.clients.lock().unwrap();
        let all: Vec<Client> = lock
            .iter()
            .filter(|c| c.tenant_id == tenant_id && !c.is_deleted())
            .cloned()
            .collect();
        let total_items = all.len() as u64;
        let pagination = criteria.pagination.unwrap_or_default();
        let offset = pagination.offset() as usize;
        let limit = pagination.sql_limit() as usize;
        let items = all.into_iter().skip(offset).take(limit).collect();
        Ok(ClientSearchPage { items, total_items })
    }
}

#[tokio::test]
async fn test_create_client_and_per_tenant_uniqueness() {
    let repo = Arc::new(MockClientRepository::default());
    let use_case = CreateClientUseCase::new(repo);
    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();

    let cmd = CreateClientCommand {
        full_name: "Ana María Pérez".to_string(),
        email: Some("ANA@Example.com".to_string()),
        phone: Some("+56912345678".to_string()),
        tax_id: Some("12.345.678-9".to_string()),
        address: Some("Av. Providencia 123".to_string()),
        notes: None,
        external_user_id: None,
        is_active: None,
        tags: None,
        metadata: Some(serde_json::json!({ "tier": "vip" })),
    };

    let created = use_case.execute(tenant_a, cmd.clone()).await.unwrap();
    assert_eq!(created.email.as_deref(), Some("ana@example.com"));
    assert_eq!(created.tax_id.as_deref(), Some("12.345.678-9"));

    // Duplicate email in same tenant -> 409 Conflict
    let dup_email = CreateClientCommand {
        full_name: "Otro Cliente".to_string(),
        email: Some("ana@example.com".to_string()),
        tax_id: Some("99.999.999-K".to_string()),
        ..cmd.clone()
    };
    assert!(matches!(
        use_case.execute(tenant_a, dup_email).await.unwrap_err(),
        AppError::Conflict(_)
    ));

    // Duplicate tax_id in same tenant -> 409 Conflict
    let dup_tax = CreateClientCommand {
        full_name: "Otro Cliente 2".to_string(),
        email: Some("otro@example.com".to_string()),
        tax_id: Some("12.345.678-9".to_string()),
        ..cmd.clone()
    };
    assert!(matches!(
        use_case.execute(tenant_a, dup_tax).await.unwrap_err(),
        AppError::Conflict(_)
    ));

    // Same email and tax_id in Tenant B -> allowed!
    let created_b = use_case.execute(tenant_b, cmd).await;
    assert!(created_b.is_ok());
}

#[tokio::test]
async fn test_update_and_soft_delete_client() {
    let repo = Arc::new(MockClientRepository::default());
    let create_uc = CreateClientUseCase::new(repo.clone());
    let update_uc = UpdateClientUseCase::new(repo.clone());
    let delete_uc = DeleteClientUseCase::new(repo.clone());
    let get_uc = GetClientUseCase::new(repo);
    let tenant = Uuid::new_v4();

    let c1 = create_uc
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Cliente Uno".to_string(),
                email: Some("uno@example.com".to_string()),
                phone: None,
                tax_id: Some("11.111.111-1".to_string()),
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: None,
                metadata: None,
            },
        )
        .await
        .unwrap();

    let c2 = create_uc
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Cliente Dos".to_string(),
                email: Some("dos@example.com".to_string()),
                phone: None,
                tax_id: Some("22.222.222-2".to_string()),
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: None,
                metadata: None,
            },
        )
        .await
        .unwrap();

    // Self-update with same email succeeds
    let updated = update_uc
        .execute(
            tenant,
            c1.id,
            UpdateClientCommand {
                full_name: Some("Cliente Uno Editado".to_string()),
                email: Some("uno@example.com".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(updated.full_name, "Cliente Uno Editado");

    // Updating c1 with c2's tax_id fails with 409 Conflict
    let err = update_uc
        .execute(
            tenant,
            c1.id,
            UpdateClientCommand {
                tax_id: Some(c2.tax_id.unwrap()),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)));

    // Soft delete c1
    delete_uc.execute(tenant, c1.id).await.unwrap();
    assert!(matches!(
        get_uc.execute(tenant, c1.id).await.unwrap_err(),
        AppError::NotFound(_)
    ));
    assert!(matches!(
        delete_uc.execute(tenant, c1.id).await.unwrap_err(),
        AppError::NotFound(_)
    ));

    // Re-creating client with c1's old tax_id after soft delete succeeds
    let recreated = create_uc
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Cliente Uno Nuevo".to_string(),
                email: Some("uno@example.com".to_string()),
                phone: None,
                tax_id: Some("11.111.111-1".to_string()),
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: None,
                metadata: None,
            },
        )
        .await;
    assert!(recreated.is_ok());
}

#[tokio::test]
async fn test_search_clients_pagination() {
    let repo = Arc::new(MockClientRepository::default());
    let create_uc = CreateClientUseCase::new(repo.clone());
    let search_uc = SearchClientsUseCase::new(repo);
    let tenant = Uuid::new_v4();

    for i in 1..=5 {
        create_uc
            .execute(
                tenant,
                CreateClientCommand {
                    full_name: format!("Client {i}"),
                    email: Some(format!("c{i}@example.com")),
                    phone: None,
                    tax_id: None,
                    address: None,
                    notes: None,
                    external_user_id: None,
                    is_active: None,
                    tags: None,
                    metadata: None,
                },
            )
            .await
            .unwrap();
    }

    let criteria = Criteria::new().with_pagination(Pagination::new(2, 2));
    let res = search_uc.execute(tenant, criteria).await.unwrap();

    assert_eq!(res.data.len(), 2);
    assert_eq!(res.pagination.total_items, 5);
    assert_eq!(res.pagination.total_pages, 3);
    assert!(res.pagination.has_next_page);
    assert!(res.pagination.has_prev_page);
}

#[derive(Default)]
pub struct MockCustomFieldRepository {
    pub fields: Mutex<Vec<crate::domain::models::ClientCustomField>>,
}

#[async_trait]
impl crate::domain::repositories::CustomFieldRepository for MockCustomFieldRepository {
    async fn list(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<crate::domain::models::ClientCustomField>, AppError> {
        let mut items: Vec<_> = self
            .fields
            .lock()
            .unwrap()
            .iter()
            .filter(|f| f.tenant_id == tenant_id)
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            a.sort_order
                .cmp(&b.sort_order)
                .then(a.created_at.cmp(&b.created_at))
        });
        Ok(items)
    }

    async fn count(&self, tenant_id: Uuid) -> Result<usize, AppError> {
        Ok(self
            .fields
            .lock()
            .unwrap()
            .iter()
            .filter(|f| f.tenant_id == tenant_id)
            .count())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<crate::domain::models::ClientCustomField>, AppError> {
        Ok(self
            .fields
            .lock()
            .unwrap()
            .iter()
            .find(|f| f.tenant_id == tenant_id && f.id == id)
            .cloned())
    }

    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        key: &str,
    ) -> Result<Option<crate::domain::models::ClientCustomField>, AppError> {
        Ok(self
            .fields
            .lock()
            .unwrap()
            .iter()
            .find(|f| f.tenant_id == tenant_id && f.key == key)
            .cloned())
    }

    async fn create(
        &self,
        _tenant_id: Uuid,
        field: &crate::domain::models::ClientCustomField,
    ) -> Result<crate::domain::models::ClientCustomField, AppError> {
        self.fields.lock().unwrap().push(field.clone());
        Ok(field.clone())
    }

    async fn update(
        &self,
        tenant_id: Uuid,
        field: &crate::domain::models::ClientCustomField,
    ) -> Result<crate::domain::models::ClientCustomField, AppError> {
        let mut lock = self.fields.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|f| f.tenant_id == tenant_id && f.id == field.id)
        {
            lock[pos] = field.clone();
            Ok(field.clone())
        } else {
            Err(AppError::NotFound("Custom field not found".into()))
        }
    }

    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.fields.lock().unwrap();
        let before = lock.len();
        lock.retain(|f| !(f.tenant_id == tenant_id && f.id == id));
        Ok(lock.len() < before)
    }
}

#[test]
fn test_slugify_and_validate_custom_field_key() {
    use crate::domain::models::{is_valid_custom_field_key, slugify_custom_field_key};

    assert_eq!(slugify_custom_field_key("Peso (kg)"), "peso_kg");
    assert_eq!(
        slugify_custom_field_key("¿Alergia crónica?"),
        "alergia_cronica"
    );
    assert_eq!(
        slugify_custom_field_key("1ra Evaluación"),
        "f_1ra_evaluacion"
    );
    assert!(is_valid_custom_field_key("peso_kg"));
    assert!(is_valid_custom_field_key("a"));
    assert!(!is_valid_custom_field_key("1invalid"));
    assert!(!is_valid_custom_field_key("Peso"));
    assert!(!is_valid_custom_field_key("peso-kg"));
    assert!(!is_valid_custom_field_key(""));
}

#[tokio::test]
async fn test_custom_fields_lifecycle_validation_and_limit() {
    use crate::domain::models::{CustomFieldType, MAX_CUSTOM_FIELDS_PER_TENANT};

    let repo = Arc::new(MockCustomFieldRepository::default());
    let create_uc = CreateCustomFieldUseCase::new(repo.clone());
    let update_uc = UpdateCustomFieldUseCase::new(repo.clone());
    let list_uc = ListCustomFieldsUseCase::new(repo.clone());
    let delete_uc = DeleteCustomFieldUseCase::new(repo.clone());
    let tenant = Uuid::new_v4();

    // Select without options -> 400 BadRequest
    let bad_select = create_uc
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Plan Nutricional".to_string(),
                key: None,
                field_type: CustomFieldType::Select,
                options: vec!["  ".to_string()],
                placeholder: None,
                is_required: false,
                sort_order: 2,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_select, AppError::BadRequest(_)));

    // Create number field with auto-generated snake_case key
    let peso = create_uc
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Peso (kg)".to_string(),
                key: None,
                field_type: CustomFieldType::Number,
                options: vec![],
                placeholder: Some("Ej: 68.5".to_string()),
                is_required: true,
                sort_order: 1,
            },
        )
        .await
        .unwrap();
    assert_eq!(peso.key, "peso_kg");

    // Duplicate key -> 409 Conflict
    let dup = create_uc
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Peso (kg)".to_string(),
                key: None,
                field_type: CustomFieldType::Text,
                options: vec![],
                placeholder: None,
                is_required: false,
                sort_order: 2,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(dup, AppError::Conflict(_)));

    // Rename label keeps key immutable
    let renamed = update_uc
        .execute(
            tenant,
            peso.id,
            UpdateCustomFieldCommand {
                label: Some("Peso actual (kg)".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(renamed.label, "Peso actual (kg)");
    assert_eq!(renamed.key, "peso_kg");

    // Delete works
    delete_uc.execute(tenant, peso.id).await.unwrap();
    assert!(list_uc.execute(tenant).await.unwrap().is_empty());

    // Enforce max limit per tenant (50)
    for i in 0..MAX_CUSTOM_FIELDS_PER_TENANT {
        create_uc
            .execute(
                tenant,
                CreateCustomFieldCommand {
                    label: format!("Campo {i}"),
                    key: None,
                    field_type: CustomFieldType::Text,
                    options: vec![],
                    placeholder: None,
                    is_required: false,
                    sort_order: i32::try_from(i).unwrap_or(0),
                },
            )
            .await
            .unwrap();
    }
    let over_limit = create_uc
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Campo Extra".to_string(),
                key: None,
                field_type: CustomFieldType::Text,
                options: vec![],
                placeholder: None,
                is_required: false,
                sort_order: 99,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(over_limit, AppError::BadRequest(_)));
}

#[tokio::test]
async fn test_client_tags_and_required_custom_fields_partial_patch_safety() {
    use crate::domain::models::CustomFieldType;

    let client_repo = Arc::new(MockClientRepository::default());
    let cf_repo = Arc::new(MockCustomFieldRepository::default());
    let create_cf = CreateCustomFieldUseCase::new(cf_repo.clone());
    let create_client =
        CreateClientUseCase::new(client_repo.clone()).with_custom_field_repo(cf_repo.clone());
    let update_client =
        UpdateClientUseCase::new(client_repo.clone()).with_custom_field_repo(cf_repo.clone());
    let tenant = Uuid::new_v4();

    // Create a required custom field
    create_cf
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Peso".to_string(),
                key: None,
                field_type: CustomFieldType::Number,
                options: vec![],
                placeholder: None,
                is_required: true,
                sort_order: 0,
            },
        )
        .await
        .unwrap();

    // Missing required custom field on create -> 400 BadRequest
    let missing = create_client
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Camila Rojas".to_string(),
                email: None,
                phone: None,
                tax_id: None,
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: Some(vec![
                    " VIP ".to_string(),
                    "vip".to_string(),
                    "Convenio".to_string(),
                ]),
                metadata: Some(serde_json::json!({})),
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(missing, AppError::BadRequest(_)));

    // Providing required field succeeds and normalizes tags
    let created = create_client
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Camila Rojas".to_string(),
                email: None,
                phone: None,
                tax_id: None,
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: Some(vec![
                    " VIP ".to_string(),
                    "vip".to_string(),
                    "Convenio".to_string(),
                ]),
                metadata: Some(serde_json::json!({ "peso": "64" })),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        created.tags,
        vec!["VIP".to_string(), "Convenio".to_string()]
    );

    // Add a second required field later
    create_cf
        .execute(
            tenant,
            CreateCustomFieldCommand {
                label: "Estatura".to_string(),
                key: None,
                field_type: CustomFieldType::Number,
                options: vec![],
                placeholder: None,
                is_required: true,
                sort_order: 1,
            },
        )
        .await
        .unwrap();

    // Partial PATCH without `metadata` must NOT fail even though `estatura` is now required
    let patched = update_client
        .execute(
            tenant,
            created.id,
            UpdateClientCommand {
                phone: Some("+56911112222".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(patched.phone.as_deref(), Some("+56911112222"));

    // PATCH with `metadata` missing `estatura` -> 400 BadRequest
    let bad_patch = update_client
        .execute(
            tenant,
            created.id,
            UpdateClientCommand {
                metadata: Some(serde_json::json!({ "peso": "65" })),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_patch, AppError::BadRequest(_)));
}

#[test]
fn test_custom_fields_rbac_admin_only() {
    use crate::presentation::custom_field_handlers::require_custom_fields_admin;
    use ikeda_core::tenant::TenantContext;

    let tenant_id = Uuid::new_v4();
    let staff = TenantContext::new(tenant_id)
        .with_scopes(vec!["crm:write".to_string(), "tenant:member".to_string()]);
    assert!(matches!(
        require_custom_fields_admin(&staff),
        Err(AppError::Forbidden(_))
    ));

    let tenant_admin = TenantContext::new(tenant_id).with_scopes(vec!["tenant:admin".to_string()]);
    assert!(require_custom_fields_admin(&tenant_admin).is_ok());

    let platform_admin =
        TenantContext::new(tenant_id).with_scopes(vec!["platform:admin".to_string()]);
    assert!(require_custom_fields_admin(&platform_admin).is_ok());
}

#[derive(Default)]
pub struct MockClientTagRepository {
    pub tags: Mutex<Vec<crate::domain::models::ClientTag>>,
    pub propagated_renames: Mutex<Vec<(Uuid, String, String)>>,
}

#[async_trait]
impl crate::domain::repositories::ClientTagRepository for MockClientTagRepository {
    async fn list(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<crate::domain::models::ClientTag>, AppError> {
        let mut items: Vec<_> = self
            .tags
            .lock()
            .unwrap()
            .iter()
            .filter(|t| t.tenant_id == tenant_id)
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then(a.created_at.cmp(&b.created_at))
        });
        Ok(items)
    }

    async fn count(&self, tenant_id: Uuid) -> Result<usize, AppError> {
        Ok(self
            .tags
            .lock()
            .unwrap()
            .iter()
            .filter(|t| t.tenant_id == tenant_id)
            .count())
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<crate::domain::models::ClientTag>, AppError> {
        Ok(self
            .tags
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.tenant_id == tenant_id && t.id == id)
            .cloned())
    }

    async fn find_by_name_ci(
        &self,
        tenant_id: Uuid,
        name: &str,
    ) -> Result<Option<crate::domain::models::ClientTag>, AppError> {
        let lower = name.to_lowercase();
        Ok(self
            .tags
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.tenant_id == tenant_id && t.name.to_lowercase() == lower)
            .cloned())
    }

    async fn create(
        &self,
        _tenant_id: Uuid,
        tag: &crate::domain::models::ClientTag,
    ) -> Result<crate::domain::models::ClientTag, AppError> {
        self.tags.lock().unwrap().push(tag.clone());
        Ok(tag.clone())
    }

    async fn update_with_propagation(
        &self,
        tenant_id: Uuid,
        tag: &crate::domain::models::ClientTag,
        old_name: Option<&str>,
    ) -> Result<crate::domain::models::ClientTag, AppError> {
        let mut lock = self.tags.lock().unwrap();
        if let Some(pos) = lock
            .iter()
            .position(|t| t.tenant_id == tenant_id && t.id == tag.id)
        {
            lock[pos] = tag.clone();
            if let Some(prev) = old_name {
                if prev != tag.name {
                    self.propagated_renames.lock().unwrap().push((
                        tenant_id,
                        prev.to_string(),
                        tag.name.clone(),
                    ));
                }
            }
            Ok(tag.clone())
        } else {
            Err(AppError::NotFound("Client tag not found".into()))
        }
    }

    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.tags.lock().unwrap();
        let before = lock.len();
        lock.retain(|t| !(t.tenant_id == tenant_id && t.id == id));
        Ok(lock.len() < before)
    }
}

#[tokio::test]
async fn test_client_tags_catalog_rename_propagation_and_canonicalization() {
    use crate::domain::models::TagTone;

    let client_repo = Arc::new(MockClientRepository::default());
    let tag_repo = Arc::new(MockClientTagRepository::default());
    let create_tag = CreateClientTagUseCase::new(tag_repo.clone());
    let update_tag = UpdateClientTagUseCase::new(tag_repo.clone());
    let delete_tag = DeleteClientTagUseCase::new(tag_repo.clone());
    let create_client =
        CreateClientUseCase::new(client_repo.clone()).with_tag_repo(tag_repo.clone());
    let update_client =
        UpdateClientUseCase::new(client_repo.clone()).with_tag_repo(tag_repo.clone());
    let tenant = Uuid::new_v4();

    // Create tags with default tone (gray) and explicit tone (blue)
    let vip = create_tag
        .execute(
            tenant,
            CreateClientTagCommand {
                name: "  VIP  ".to_string(),
                tone: TagTone::Amber,
            },
        )
        .await
        .unwrap();
    assert_eq!(vip.name, "VIP");
    assert_eq!(vip.tone, TagTone::Amber);

    let convenio = create_tag
        .execute(
            tenant,
            CreateClientTagCommand {
                name: "Convenio".to_string(),
                tone: TagTone::default(),
            },
        )
        .await
        .unwrap();
    assert_eq!(convenio.tone, TagTone::Gray);

    // Case-insensitive duplicate -> 409 Conflict
    let dup = create_tag
        .execute(
            tenant,
            CreateClientTagCommand {
                name: "vip".to_string(),
                tone: TagTone::Blue,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(dup, AppError::Conflict(_)));

    // Name > 40 chars -> 400 BadRequest
    let too_long = create_tag
        .execute(
            tenant,
            CreateClientTagCommand {
                name: "a".repeat(41),
                tone: TagTone::Gray,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(too_long, AppError::BadRequest(_)));

    // Unknown tag on client creation -> 400 BadRequest
    let unknown_err = create_client
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Cliente Uno".to_string(),
                email: None,
                phone: None,
                tax_id: None,
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: Some(vec!["NoExiste".to_string()]),
                metadata: None,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(unknown_err, AppError::BadRequest(_)));

    // Case-insensitive match canonicalizes to catalog name and deduplicates
    let c1 = create_client
        .execute(
            tenant,
            CreateClientCommand {
                full_name: "Cliente Uno".to_string(),
                email: None,
                phone: None,
                tax_id: None,
                address: None,
                notes: None,
                external_user_id: None,
                is_active: None,
                tags: Some(vec![
                    "vip".to_string(),
                    "VIP".to_string(),
                    "convenio".to_string(),
                ]),
                metadata: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(c1.tags, vec!["VIP".to_string(), "Convenio".to_string()]);

    // Rename propagates atomically
    let renamed = update_tag
        .execute(
            tenant,
            vip.id,
            UpdateClientTagCommand {
                name: Some("Cliente VIP".to_string()),
                tone: Some(TagTone::Green),
            },
        )
        .await
        .unwrap();
    assert_eq!(renamed.name, "Cliente VIP");
    assert_eq!(renamed.tone, TagTone::Green);
    let renames = tag_repo.propagated_renames.lock().unwrap().clone();
    assert_eq!(
        renames,
        vec![(tenant, "VIP".to_string(), "Cliente VIP".to_string())]
    );

    // Deleting "Convenio" from catalog still allows editing c1 while preserving its historical "Convenio" tag
    delete_tag.execute(tenant, convenio.id).await.unwrap();
    let updated_c1 = update_client
        .execute(
            tenant,
            c1.id,
            UpdateClientCommand {
                tags: Some(vec!["cliente vip".to_string(), "Convenio".to_string()]),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(
        updated_c1.tags,
        vec!["Cliente VIP".to_string(), "Convenio".to_string()]
    );
}

#[tokio::test]
async fn test_bulk_import_clients_tenant_isolation_upsert_metadata_merge_and_no_key_create() {
    let client_repo = Arc::new(MockClientRepository::default());
    let cf_repo = Arc::new(MockCustomFieldRepository::default());
    let tag_repo = Arc::new(MockClientTagRepository::default());

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();

    // Seed tags & custom fields strictly per tenant
    CreateClientTagUseCase::new(tag_repo.clone())
        .execute(
            tenant_a,
            CreateClientTagCommand {
                name: "VIP".to_string(),
                tone: crate::domain::models::TagTone::Blue,
            },
        )
        .await
        .unwrap();
    CreateClientTagUseCase::new(tag_repo.clone())
        .execute(
            tenant_b,
            CreateClientTagCommand {
                name: "SoloTenantB".to_string(),
                tone: crate::domain::models::TagTone::Red,
            },
        )
        .await
        .unwrap();

    CreateCustomFieldUseCase::new(cf_repo.clone())
        .execute(
            tenant_a,
            CreateCustomFieldCommand {
                label: "Plan".to_string(),
                key: Some("plan".to_string()),
                field_type: crate::domain::models::CustomFieldType::Select,
                options: vec!["Basic".to_string(), "Pro".to_string()],
                placeholder: None,
                is_required: false,
                sort_order: 0,
            },
        )
        .await
        .unwrap();

    // Seed Tenant B client with email + tax_id
    let create_uc = CreateClientUseCase::new(client_repo.clone());
    let tenant_b_client = create_uc
        .execute(
            tenant_b,
            CreateClientCommand {
                full_name: "Original Tenant B".to_string(),
                email: Some("shared@example.com".to_string()),
                phone: Some("+56900000000".to_string()),
                tax_id: Some("11.111.111-1".to_string()),
                address: None,
                notes: None,
                external_user_id: None,
                is_active: Some(true),
                tags: None,
                metadata: Some(serde_json::json!({ "secret_b": "untouched" })),
            },
        )
        .await
        .unwrap();

    // Seed Tenant A client with historical metadata key that is NOT in the Excel file
    let tenant_a_existing = create_uc
        .execute(
            tenant_a,
            CreateClientCommand {
                full_name: "Cliente Existente A".to_string(),
                email: Some("existing@tenant-a.cl".to_string()),
                phone: None,
                tax_id: Some("22.222.222-2".to_string()),
                address: None,
                notes: None,
                external_user_id: None,
                is_active: Some(true),
                tags: None,
                metadata: Some(serde_json::json!({ "legacy_code": "HIST-999" })),
            },
        )
        .await
        .unwrap();

    let bulk_uc = BulkImportClientsUseCase::new(client_repo.clone())
        .with_custom_field_repo(cf_repo.clone())
        .with_tag_repo(tag_repo.clone());

    // Deserializing a JSON payload that attempts to inject `tenant_id` of Tenant B must ignore it
    let raw_json = serde_json::json!({
        "duplicate_mode": "UPSERT",
        "items": [
            {
                "row_number": 2,
                "tenant_id": tenant_b,
                "full_name": "Tenant A Same Email",
                "email": "SHARED@example.com",
                "tax_id": "11.111.111-1",
                "tags": ["vip"],
                "custom_fields": { "plan": "pro" }
            },
            {
                "row_number": 3,
                "full_name": "Cliente Existente A Actualizado",
                "email": "existing@tenant-a.cl",
                "custom_fields": { "plan": "Basic" }
            },
            {
                "row_number": 4,
                "full_name": "Sin Clave 1"
            },
            {
                "row_number": 5,
                "full_name": "Sin Clave 1"
            },
            {
                "row_number": 6,
                "full_name": "Tag De Otro Tenant",
                "tags": ["SoloTenantB"]
            },
            {
                "row_number": 7,
                "full_name": "   "
            }
        ]
    });
    let cmd: BulkImportClientsCommand = serde_json::from_value(raw_json).unwrap();
    let res = bulk_uc.execute(tenant_a, cmd).await.unwrap();

    // Row 2 created in Tenant A (not updating Tenant B!), Row 3 updated in Tenant A,
    // Rows 4 & 5 both created (no email/tax_id => never deduplicated by full_name),
    // Row 6 failed (Tenant B's tag is unknown in Tenant A), Row 7 failed (empty full_name).
    assert_eq!(res.created, 3);
    assert_eq!(res.updated, 1);
    assert_eq!(res.skipped, 0);
    assert_eq!(res.failed, 2);
    assert_eq!(res.errors.len(), 2);
    assert_eq!(res.errors[0].row, 6);
    assert_eq!(res.errors[1].row, 7);

    // Tenant B's client is 100% untouched
    let reloaded_b = client_repo
        .find_by_id(tenant_b, tenant_b_client.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reloaded_b.full_name, "Original Tenant B");
    assert_eq!(reloaded_b.metadata["secret_b"], "untouched");

    // Tenant A's existing client preserved historical `legacy_code` AND merged `plan`
    let reloaded_a = client_repo
        .find_by_id(tenant_a, tenant_a_existing.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reloaded_a.full_name, "Cliente Existente A Actualizado");
    assert_eq!(reloaded_a.metadata["legacy_code"], "HIST-999");
    assert_eq!(reloaded_a.metadata["plan"], "Basic");

    // SKIP mode leaves existing client untouched
    let skip_res = bulk_uc
        .execute(
            tenant_a,
            BulkImportClientsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: vec![BulkClientInput {
                    row_number: Some(2),
                    full_name: "Should Be Skipped".to_string(),
                    email: Some("existing@tenant-a.cl".to_string()),
                    ..Default::default()
                }],
            },
        )
        .await
        .unwrap();
    assert_eq!(skip_res.skipped, 1);
    assert_eq!(skip_res.updated, 0);

    // > 200 items must fail with 422 UnprocessableEntity
    let too_many: Vec<BulkClientInput> = (0..201)
        .map(|i| BulkClientInput {
            full_name: format!("Client {i}"),
            ..Default::default()
        })
        .collect();
    let err = bulk_uc
        .execute(
            tenant_a,
            BulkImportClientsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: too_many,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));
}

#[tokio::test]
async fn test_bulk_import_clients_intra_batch_duplicates_coalescing_and_fallback() {
    let repo = Arc::new(MockClientRepository::default());
    let bulk_uc = BulkImportClientsUseCase::new(repo.clone());
    let tenant = Uuid::new_v4();

    // 1. Intra-batch duplicate in SKIP mode: row 1 creates, row 2 skips, zero N+1 single-row lookups.
    let skip_res = bulk_uc
        .execute(
            tenant,
            BulkImportClientsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: vec![
                    BulkClientInput {
                        row_number: Some(1),
                        full_name: "Ana Uno".to_string(),
                        email: Some("ana@batch.cl".to_string()),
                        ..Default::default()
                    },
                    BulkClientInput {
                        row_number: Some(2),
                        full_name: "Ana Duplicada".to_string(),
                        email: Some("ANA@BATCH.CL".to_string()),
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(skip_res.created, 1);
    assert_eq!(skip_res.skipped, 1);
    assert_eq!(skip_res.updated, 0);
    assert_eq!(skip_res.failed, 0);
    assert_eq!(repo.find_by_email_calls.load(Ordering::SeqCst), 0);
    assert_eq!(repo.create_batch_calls.load(Ordering::SeqCst), 1);
    assert_eq!(repo.update_batch_calls.load(Ordering::SeqCst), 0);

    // 2. Intra-batch create + UPSERT coalescing: row 1 creates, row 2 updates same client in-memory.
    // Must only call create_batch (never update_batch for the newly created id) and preserve exact counters.
    let upsert_res = bulk_uc
        .execute(
            tenant,
            BulkImportClientsCommand {
                duplicate_mode: DuplicateMode::Upsert,
                items: vec![
                    BulkClientInput {
                        row_number: Some(10),
                        full_name: "Beto Inicial".to_string(),
                        email: Some("beto@batch.cl".to_string()),
                        metadata: Some(serde_json::json!({ "k1": "v1" })),
                        ..Default::default()
                    },
                    BulkClientInput {
                        row_number: Some(11),
                        full_name: "Beto Final".to_string(),
                        email: Some("beto@batch.cl".to_string()),
                        tax_id: Some("77.777.777-7".to_string()),
                        metadata: Some(serde_json::json!({ "k2": "v2" })),
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(upsert_res.created, 1);
    assert_eq!(upsert_res.updated, 1);
    assert_eq!(upsert_res.failed, 0);
    assert_eq!(repo.create_batch_calls.load(Ordering::SeqCst), 2);
    assert_eq!(repo.update_batch_calls.load(Ordering::SeqCst), 0);

    let beto = repo
        .find_by_email(tenant, "beto@batch.cl")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(beto.full_name, "Beto Final");
    assert_eq!(beto.tax_id.as_deref(), Some("77.777.777-7"));
    assert_eq!(beto.metadata["k1"], "v1");
    assert_eq!(beto.metadata["k2"], "v2");

    // 3. Fallback per-row when create_batch fails: valid rows still succeed, only failing row reported.
    repo.fail_create_batch.store(true, Ordering::SeqCst);
    *repo.fail_create_email.lock().unwrap() = Some("bad@batch.cl".to_string());
    let fallback_res = bulk_uc
        .execute(
            tenant,
            BulkImportClientsCommand {
                duplicate_mode: DuplicateMode::Skip,
                items: vec![
                    BulkClientInput {
                        row_number: Some(20),
                        full_name: "Valido".to_string(),
                        email: Some("ok@batch.cl".to_string()),
                        ..Default::default()
                    },
                    BulkClientInput {
                        row_number: Some(21),
                        full_name: "Conflicto Concurrente".to_string(),
                        email: Some("bad@batch.cl".to_string()),
                        ..Default::default()
                    },
                ],
            },
        )
        .await
        .unwrap();
    assert_eq!(fallback_res.created, 1);
    assert_eq!(fallback_res.failed, 1);
    assert_eq!(fallback_res.errors.len(), 1);
    assert_eq!(fallback_res.errors[0].row, 21);
}
