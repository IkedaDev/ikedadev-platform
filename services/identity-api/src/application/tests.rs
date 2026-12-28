use super::use_cases::*;
use crate::domain::models::{
    ApiKeyRecord, ApiKeySummary, AuthError, AuthTokenResponse, ClientMeta, LoginOutcome, Tenant,
    TenantUser,
};
use crate::domain::repositories::{
    ApiKeyRepository, TenantListFilter, TenantRepository, TenantUserRepository,
};
use crate::domain::services::{CreateIdpUserInput, IdentityProviderPort, ProvisionedIdpUser};
use async_trait::async_trait;
use chrono::{Duration, Utc};
use ikeda_core::error::AppError;
use ikeda_core::tenant::hash_api_key;
use jsonwebtoken::jwk::JwkSet;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct MockTenantRepo {
    tenants: Mutex<Vec<Tenant>>,
}

#[async_trait]
impl TenantRepository for MockTenantRepo {
    async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        self.tenants.lock().unwrap().push(tenant.clone());
        Ok(tenant.clone())
    }

    async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError> {
        Ok(self
            .tenants
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.id == id && t.deleted_at.is_none())
            .cloned())
    }

    async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError> {
        Ok(self
            .tenants
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.slug == slug && t.deleted_at.is_none())
            .cloned())
    }

    async fn list(&self, filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError> {
        let lock = self.tenants.lock().unwrap();
        let filtered: Vec<Tenant> = lock
            .iter()
            .filter(|t| t.deleted_at.is_none())
            .filter(|t| {
                filter
                    .status
                    .as_ref()
                    .is_none_or(|s| t.status.eq_ignore_ascii_case(s))
            })
            .filter(|t| {
                filter.search.as_ref().is_none_or(|q| {
                    let q = q.to_lowercase();
                    t.name.to_lowercase().contains(&q) || t.slug.to_lowercase().contains(&q)
                })
            })
            .filter(|t| {
                filter
                    .created_after
                    .is_none_or(|after| t.created_at >= after)
            })
            .cloned()
            .collect();
        let total = filtered.len() as u64;
        let start = usize::try_from(filter.page.saturating_sub(1).saturating_mul(filter.limit))
            .unwrap_or(0);
        let limit = usize::try_from(filter.limit).unwrap_or(20);
        let page_items = filtered.into_iter().skip(start).take(limit).collect();
        Ok((page_items, total))
    }

    async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError> {
        let mut lock = self.tenants.lock().unwrap();
        if let Some(pos) = lock.iter().position(|t| t.id == tenant.id) {
            lock[pos] = tenant.clone();
            Ok(tenant.clone())
        } else {
            Err(AppError::NotFound("Tenant not found".into()))
        }
    }

    async fn soft_delete(&self, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.tenants.lock().unwrap();
        if let Some(t) = lock
            .iter_mut()
            .find(|t| t.id == id && t.deleted_at.is_none())
        {
            t.status = "SUSPENDED".to_string();
            t.deleted_at = Some(Utc::now());
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Default)]
struct MockApiKeyRepo {
    keys: Mutex<Vec<ApiKeyRecord>>,
}

#[async_trait]
impl ApiKeyRepository for MockApiKeyRepo {
    async fn create(
        &self,
        _tenant_id: Uuid,
        record: &ApiKeyRecord,
    ) -> Result<ApiKeySummary, AppError> {
        self.keys.lock().unwrap().push(record.clone());
        Ok(record.clone().into())
    }

    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<ApiKeySummary>, AppError> {
        Ok(self
            .keys
            .lock()
            .unwrap()
            .iter()
            .filter(|k| k.tenant_id == tenant_id)
            .cloned()
            .map(Into::into)
            .collect())
    }

    async fn revoke(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.keys.lock().unwrap();
        if let Some(k) = lock
            .iter_mut()
            .find(|k| k.tenant_id == tenant_id && k.id == id && k.revoked_at.is_none())
        {
            k.is_active = false;
            k.revoked_at = Some(Utc::now());
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Default)]
struct MockTenantUserRepo {
    users: Mutex<Vec<TenantUser>>,
}

#[async_trait]
impl TenantUserRepository for MockTenantUserRepo {
    async fn create(
        &self,
        _tenant_id: Uuid,
        user: &TenantUser,
        _password_hash: Option<&str>,
    ) -> Result<TenantUser, AppError> {
        self.users.lock().unwrap().push(user.clone());
        Ok(user.clone())
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<TenantUser>, AppError> {
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .find(|u| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
            .cloned())
    }

    async fn find_by_tenant(&self, tenant_id: Uuid) -> Result<Vec<TenantUser>, AppError> {
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .filter(|u| u.tenant_id == tenant_id && !u.is_deleted())
            .cloned()
            .collect())
    }

    async fn update_roles(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        roles: &[String],
    ) -> Result<Option<TenantUser>, AppError> {
        let mut lock = self.users.lock().unwrap();
        if let Some(u) = lock
            .iter_mut()
            .find(|u| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
        {
            u.roles = roles.to_vec();
            Ok(Some(u.clone()))
        } else {
            Ok(None)
        }
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        let mut lock = self.users.lock().unwrap();
        if let Some(u) = lock
            .iter_mut()
            .find(|u| u.tenant_id == tenant_id && u.id == id && !u.is_deleted())
        {
            u.mark_deleted();
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Default)]
struct SpyIdp {
    created_users: Mutex<Vec<(Uuid, CreateIdpUserInput)>>,
    disabled_users: Mutex<Vec<(Uuid, Uuid)>>,
}

#[async_trait]
impl IdentityProviderPort for SpyIdp {
    async fn create_user(&self, input: CreateIdpUserInput) -> Result<ProvisionedIdpUser, AppError> {
        let user_id = input.user_id;
        let generated = if input.initial_password.is_none() {
            Some("GeneratedPass123!".to_string())
        } else {
            None
        };
        let must_change = input.must_change_password.unwrap_or(generated.is_some());
        self.created_users.lock().unwrap().push((user_id, input));
        Ok(ProvisionedIdpUser {
            user_id,
            password_hash: Some("$argon2id$mock$hash".to_string()),
            generated_password: generated,
            must_change_password: must_change,
        })
    }

    async fn disable_user(&self, tenant_id: Uuid, user_id: Uuid) -> Result<(), AppError> {
        self.disabled_users
            .lock()
            .unwrap()
            .push((tenant_id, user_id));
        Ok(())
    }

    async fn authenticate(
        &self,
        _email: &str,
        _password: &str,
        _tenant_slug: Option<&str>,
        _meta: &ClientMeta,
    ) -> Result<LoginOutcome, AuthError> {
        Err(AuthError::InvalidCredentials)
    }

    async fn refresh(
        &self,
        _refresh_token: &str,
        _meta: &ClientMeta,
    ) -> Result<AuthTokenResponse, AuthError> {
        Err(AuthError::InvalidCredentials)
    }

    async fn logout(&self, _refresh_token: &str) -> Result<(), AppError> {
        Ok(())
    }

    async fn change_password(
        &self,
        _tenant_id: Uuid,
        _user_id: Uuid,
        _current_password: &str,
        _new_password: &str,
        _except_refresh_token: Option<&str>,
    ) -> Result<(), AppError> {
        Ok(())
    }

    fn jwks(&self) -> JwkSet {
        JwkSet { keys: Vec::new() }
    }
}

#[tokio::test]
async fn test_tenant_lifecycle_use_cases() {
    let repo = Arc::new(MockTenantRepo::default());
    let create_uc = CreateTenantUseCase::new(repo.clone());
    let get_uc = GetTenantUseCase::new(repo.clone());
    let update_uc = UpdateTenantUseCase::new(repo);

    let created = create_uc
        .execute(CreateTenantCommand {
            slug: "Anami-Studio".to_string(),
            name: "Anami Studio".to_string(),
            config: Some(serde_json::json!({ "plan": "pro" })),
        })
        .await
        .unwrap();
    assert_eq!(created.slug, "anami-studio");
    assert_eq!(created.status, "ACTIVE");

    let dup = create_uc
        .execute(CreateTenantCommand {
            slug: "anami-studio".to_string(),
            name: "Duplicate".to_string(),
            config: None,
        })
        .await
        .unwrap_err();
    assert!(matches!(dup, AppError::Conflict(_)));

    let fetched = get_uc.execute(created.id).await.unwrap();
    assert_eq!(fetched.id, created.id);

    let updated = update_uc
        .execute(
            created.id,
            UpdateTenantCommand {
                slug: None,
                name: Some("Anami Studio SPA".to_string()),
                status: Some("SUSPENDED".to_string()),
                config: None,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(updated.name, "Anami Studio SPA");
    assert_eq!(updated.status, "SUSPENDED");
    assert_eq!(updated.suspension_reasons, vec!["ADMIN".to_string()]);
}

#[tokio::test]
async fn test_api_key_mint_hash_and_revoke() {
    let repo = Arc::new(MockApiKeyRepo::default());
    let create_uc = CreateApiKeyUseCase::new(repo.clone());
    let list_uc = ListApiKeysUseCase::new(repo.clone());
    let revoke_uc = RevokeApiKeyUseCase::new(repo.clone());
    let tenant_id = Uuid::new_v4();

    let created = create_uc
        .execute(
            tenant_id,
            CreateApiKeyCommand {
                name: "BFF Key".to_string(),
                scopes: vec!["crm:read".to_string(), "events:write".to_string()],
                expires_at: Some(Utc::now() + Duration::days(30)),
            },
        )
        .await
        .unwrap();

    assert!(created.raw_key.starts_with("ik_live_"));
    assert_eq!(created.key.key_prefix, &created.raw_key[..16]);

    {
        let stored = repo.keys.lock().unwrap();
        assert_eq!(stored[0].key_hash, hash_api_key(&created.raw_key));
    }

    let list = list_uc.execute(tenant_id).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, created.key.id);

    revoke_uc.execute(tenant_id, created.key.id).await.unwrap();
    let second_revoke = revoke_uc.execute(tenant_id, created.key.id).await;
    assert!(matches!(second_revoke, Err(AppError::NotFound(_))));
}

#[tokio::test]
async fn test_user_provisioning_and_native_idp_disable_on_delete() {
    let user_repo = Arc::new(MockTenantUserRepo::default());
    let idp = Arc::new(SpyIdp::default());
    let create_uc = CreateTenantUserUseCase::new(user_repo.clone(), idp.clone());
    let list_uc = ListTenantUsersUseCase::new(user_repo.clone());
    let delete_uc = DeleteTenantUserUseCase::new(user_repo, idp.clone());
    let tenant_id = Uuid::new_v4();

    let created = create_uc
        .execute(
            tenant_id,
            CreateTenantUserCommand {
                email: "Admin@Anami.cl".to_string(),
                full_name: "Sebastián Ikeda".to_string(),
                initial_password: None,
                roles: vec!["tenant:admin".to_string()],
                must_change_password: None,
            },
        )
        .await
        .unwrap();

    assert_eq!(created.user.email, "admin@anami.cl");
    assert!(created.generated_password.is_some());
    assert!(created.user.must_change_password);
    assert_eq!(idp.created_users.lock().unwrap().len(), 1);
    assert_eq!(idp.created_users.lock().unwrap()[0].1.tenant_id, tenant_id);

    let users = list_uc.execute(tenant_id).await.unwrap();
    assert_eq!(users.len(), 1);

    delete_uc
        .execute(tenant_id, created.user.id, false)
        .await
        .unwrap();
    assert_eq!(idp.disabled_users.lock().unwrap().len(), 1);
    assert_eq!(
        idp.disabled_users.lock().unwrap()[0],
        (tenant_id, created.user.id)
    );

    let users_after = list_uc.execute(tenant_id).await.unwrap();
    assert!(users_after.is_empty());
}

#[tokio::test]
async fn test_list_tenants_filtering_pagination_and_soft_delete() {
    let repo = Arc::new(MockTenantRepo::default());
    let create_uc = CreateTenantUseCase::new(repo.clone());
    let update_uc = UpdateTenantUseCase::new(repo.clone());
    let list_uc = ListTenantsUseCase::new(repo.clone());
    let delete_uc = DeleteTenantUseCase::new(repo.clone());

    let t1 = create_uc
        .execute(CreateTenantCommand {
            slug: "alpha-clinic".to_string(),
            name: "Alpha Clinic".to_string(),
            config: None,
        })
        .await
        .unwrap();
    let t2 = create_uc
        .execute(CreateTenantCommand {
            slug: "beta-studio".to_string(),
            name: "Beta Studio".to_string(),
            config: None,
        })
        .await
        .unwrap();
    let _t3 = create_uc
        .execute(CreateTenantCommand {
            slug: "gamma-shop".to_string(),
            name: "Gamma Shop".to_string(),
            config: None,
        })
        .await
        .unwrap();

    // Suspend beta-studio
    update_uc
        .execute(
            t2.id,
            UpdateTenantCommand {
                status: Some("SUSPENDED".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // Search filter
    let (items, page, limit, total) = list_uc
        .execute(ListTenantsQuery {
            search: Some("alpha".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(page, 1);
    assert_eq!(limit, 20);
    assert_eq!(total, 1);
    assert_eq!(items[0].id, t1.id);

    // Status filter
    let (suspended, _, _, total_suspended) = list_uc
        .execute(ListTenantsQuery {
            status: Some("SUSPENDED".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(total_suspended, 1);
    assert_eq!(suspended[0].id, t2.id);

    // Invalid limit rejected
    let bad_limit = list_uc
        .execute(ListTenantsQuery {
            limit: Some(101),
            ..Default::default()
        })
        .await;
    assert!(matches!(bad_limit, Err(AppError::BadRequest(_))));

    // Soft-delete excludes from list
    delete_uc.execute(t1.id).await.unwrap();
    let (_, _, _, total_after) = list_uc.execute(ListTenantsQuery::default()).await.unwrap();
    assert_eq!(total_after, 2);

    // Second delete returns NotFound
    assert!(matches!(
        delete_uc.execute(t1.id).await,
        Err(AppError::NotFound(_))
    ));
}

#[tokio::test]
async fn test_update_tenant_slug_and_conflict() {
    let repo = Arc::new(MockTenantRepo::default());
    let create_uc = CreateTenantUseCase::new(repo.clone());
    let update_uc = UpdateTenantUseCase::new(repo.clone());

    let t1 = create_uc
        .execute(CreateTenantCommand {
            slug: "slug-one".to_string(),
            name: "One".to_string(),
            config: None,
        })
        .await
        .unwrap();
    let _t2 = create_uc
        .execute(CreateTenantCommand {
            slug: "slug-two".to_string(),
            name: "Two".to_string(),
            config: None,
        })
        .await
        .unwrap();

    // Conflict with existing slug
    let conflict = update_uc
        .execute(
            t1.id,
            UpdateTenantCommand {
                slug: Some("slug-two".to_string()),
                ..Default::default()
            },
        )
        .await;
    assert!(matches!(conflict, Err(AppError::Conflict(_))));

    // Valid slug update
    let updated = update_uc
        .execute(
            t1.id,
            UpdateTenantCommand {
                slug: Some("slug-one-v2".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(updated.slug, "slug-one-v2");
}

#[tokio::test]
async fn self_config_patch_merges_branding_and_preserves_features() {
    let repo = Arc::new(MockTenantRepo::default());
    let create_uc = CreateTenantUseCase::new(repo.clone());
    let update_uc = UpdateTenantUseCase::new(repo.clone());

    let tenant = create_uc
        .execute(CreateTenantCommand {
            slug: "anami-test".to_string(),
            name: "Anami".to_string(),
            config: Some(serde_json::json!({
                "branding": {
                    "displayName": "Anami",
                    "primaryColor": "#059669",
                    "accentColor": "#0f172a"
                },
                "locale": {
                    "currency": "CLP",
                    "timezone": "America/Santiago",
                    "language": "es"
                },
                "features": {
                    "crm": true,
                    "telemetry": false,
                    "content": false
                }
            })),
        })
        .await
        .unwrap();

    // Patching branding + locale must preserve existing features & untouched branding keys
    let updated = update_uc
        .execute_self_config_patch(
            tenant.id,
            serde_json::json!({
                "branding": {
                    "displayName": "Anami Masoterapia",
                    "primaryColor": "#2563eb"
                },
                "locale": {
                    "currency": "ARS"
                }
            }),
        )
        .await
        .unwrap();

    assert_eq!(
        updated.config["branding"]["displayName"],
        "Anami Masoterapia"
    );
    assert_eq!(updated.config["branding"]["primaryColor"], "#2563eb");
    assert_eq!(updated.config["branding"]["accentColor"], "#0f172a");
    assert_eq!(updated.config["locale"]["currency"], "ARS");
    assert_eq!(updated.config["locale"]["timezone"], "America/Santiago");
    assert_eq!(updated.config["features"]["crm"], true);
    assert_eq!(updated.config["features"]["telemetry"], false);
    assert_eq!(updated.config["features"]["content"], false);

    // Attempting to include features in self-config patch must be rejected with 403
    let forbidden = update_uc
        .execute_self_config_patch(
            tenant.id,
            serde_json::json!({
                "features": { "telemetry": true }
            }),
        )
        .await;
    assert!(matches!(forbidden, Err(AppError::Forbidden(_))));
}

#[tokio::test]
async fn test_update_user_roles_rbac_and_anti_escalation() {
    use crate::application::use_cases::UpdateTenantUserRolesUseCase;

    let tenant_id = Uuid::new_v4();
    let caller_admin_id = Uuid::new_v4();
    let member_id = Uuid::new_v4();
    let other_admin_id = Uuid::new_v4();

    let repo = Arc::new(MockTenantUserRepo::default());
    let member = TenantUser::new(
        tenant_id,
        member_id,
        "colab@anami.cl".to_string(),
        "Colaborador".to_string(),
        vec!["tenant:member".to_string()],
        false,
    );
    let other_admin = TenantUser::new(
        tenant_id,
        other_admin_id,
        "admin2@anami.cl".to_string(),
        "Admin 2".to_string(),
        vec!["tenant:admin".to_string()],
        false,
    );
    repo.create(tenant_id, &member, None).await.unwrap();
    repo.create(tenant_id, &other_admin, None).await.unwrap();

    let uc = UpdateTenantUserRolesUseCase::new(repo.clone());

    // 1. tenant:admin CAN grant granular scopes to a tenant:member (keeps tenant:member)
    let updated = uc
        .execute(
            tenant_id,
            member_id,
            Some(caller_admin_id),
            false,
            vec![
                "crm:write".to_string(),
                "bookings:write".to_string(),
                "events:write".to_string(),
            ],
        )
        .await
        .unwrap();
    assert!(updated.roles.contains(&"tenant:member".to_string()));
    assert!(updated.roles.contains(&"crm:write".to_string()));
    assert!(updated.roles.contains(&"bookings:write".to_string()));
    assert!(updated.roles.contains(&"events:write".to_string()));

    // 2. tenant:admin CANNOT promote a tenant:member to tenant:admin or platform:admin
    let promote_err = uc
        .execute(
            tenant_id,
            member_id,
            Some(caller_admin_id),
            false,
            vec!["tenant:admin".to_string()],
        )
        .await;
    assert!(matches!(promote_err, Err(AppError::Forbidden(_))));

    // 3. tenant:admin CANNOT modify another tenant:admin
    let modify_admin_err = uc
        .execute(
            tenant_id,
            other_admin_id,
            Some(caller_admin_id),
            false,
            vec!["tenant:member".to_string()],
        )
        .await;
    assert!(matches!(modify_admin_err, Err(AppError::Forbidden(_))));

    // 4. Nobody can modify their own roles
    let self_err = uc
        .execute(
            tenant_id,
            other_admin_id,
            Some(other_admin_id),
            true,
            vec!["tenant:member".to_string()],
        )
        .await;
    assert!(matches!(self_err, Err(AppError::BadRequest(_))));

    // 5. platform:admin CAN demote a tenant:admin to tenant:member with granular scopes
    let demoted = uc
        .execute(
            tenant_id,
            other_admin_id,
            Some(caller_admin_id),
            true,
            vec!["tenant:member".to_string(), "crm:write".to_string()],
        )
        .await
        .unwrap();
    assert_eq!(
        demoted.roles,
        vec!["tenant:member".to_string(), "crm:write".to_string()]
    );

    // 6. platform:admin CAN promote a tenant:member to tenant:admin
    let promoted = uc
        .execute(
            tenant_id,
            member_id,
            Some(caller_admin_id),
            true,
            vec!["tenant:admin".to_string()],
        )
        .await
        .unwrap();
    assert_eq!(promoted.roles, vec!["tenant:admin".to_string()]);
}

#[tokio::test]
async fn test_multi_reason_suspension_overlap_and_overrides() {
    use crate::domain::models::TenantSiteStatus;

    let repo = Arc::new(MockTenantRepo::default());
    let create_uc = CreateTenantUseCase::new(repo.clone());
    let update_uc = UpdateTenantUseCase::new(repo.clone());

    let tenant = create_uc
        .execute(CreateTenantCommand {
            slug: "multi-reason".to_string(),
            name: "Multi Reason".to_string(),
            config: None,
        })
        .await
        .unwrap();
    assert_eq!(tenant.status, "ACTIVE");
    assert!(tenant.suspension_reasons.is_empty());

    // 1. Billing adds BILLING -> status becomes SUSPENDED with ["BILLING"]
    let t1 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                add_suspension_reason: Some("billing".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t1.status, "SUSPENDED");
    assert_eq!(t1.suspension_reasons, vec!["BILLING".to_string()]);

    // 2. Admin also adds ADMIN -> ["BILLING", "ADMIN"], primary_reason is ADMIN
    let t2 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                add_suspension_reason: Some("ADMIN".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t2.status, "SUSPENDED");
    assert_eq!(
        t2.suspension_reasons,
        vec!["BILLING".to_string(), "ADMIN".to_string()]
    );
    let site_status =
        TenantSiteStatus::from_status_and_reasons(t2.status.clone(), t2.suspension_reasons.clone());
    assert_eq!(site_status.primary_reason.as_deref(), Some("ADMIN"));

    // 3. Payment succeeds -> billing removes BILLING, tenant MUST stay SUSPENDED because ADMIN remains
    let t3 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                remove_suspension_reason: Some("BILLING".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t3.status, "SUSPENDED");
    assert_eq!(t3.suspension_reasons, vec!["ADMIN".to_string()]);

    // 4. Admin removes ADMIN -> reasons become empty, status returns to ACTIVE
    let t4 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                remove_suspension_reason: Some("ADMIN".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t4.status, "ACTIVE");
    assert!(t4.suspension_reasons.is_empty());

    // 5. Custom UPPER_SNAKE_CASE code + ABUSE priority + explicit ACTIVE override
    let t5 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                suspension_reasons: Some(vec![
                    "LEGAL_HOLD".to_string(),
                    "ABUSE".to_string(),
                    "BILLING".to_string(),
                ]),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t5.status, "SUSPENDED");
    let site_abuse =
        TenantSiteStatus::from_status_and_reasons(t5.status.clone(), t5.suspension_reasons.clone());
    assert_eq!(site_abuse.primary_reason.as_deref(), Some("ABUSE"));

    let t6 = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                status: Some("ACTIVE".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(t6.status, "ACTIVE");
    assert!(t6.suspension_reasons.is_empty());

    // 6. Invalid reason code rejected
    let invalid = update_uc
        .execute(
            tenant.id,
            UpdateTenantCommand {
                add_suspension_reason: Some("bad-reason!".to_string()),
                ..Default::default()
            },
        )
        .await;
    assert!(matches!(invalid, Err(AppError::BadRequest(_))));

    // 7. TenantSiteStatus guarantees empty reasons & null primary_reason when ACTIVE
    let clean_active = TenantSiteStatus::from_status_and_reasons(
        "ACTIVE".to_string(),
        vec!["BILLING".to_string()],
    );
    assert_eq!(clean_active.status, "ACTIVE");
    assert!(clean_active.reasons.is_empty());
    assert!(clean_active.primary_reason.is_none());
}

#[test]
fn test_gallery_feature_default_and_granular_scopes() {
    use crate::domain::models::TenantFeatures;
    use crate::domain::scopes::{
        api_key_scope_catalog, is_allowed_api_key_scope, is_allowed_user_granular_scope,
        required_any_feature_for_scope,
    };

    // Default gallery is opt-in (false)
    let default_features = TenantFeatures::default();
    assert!(!default_features.gallery);

    let from_empty = TenantFeatures::from_tenant_config(&serde_json::json!({}));
    assert!(!from_empty.gallery);

    let from_enabled =
        TenantFeatures::from_tenant_config(&serde_json::json!({ "features": { "gallery": true } }));
    assert!(from_enabled.gallery);

    // Scopes whitelist + catalog grouping
    for scope in [
        "content:gallery:read",
        "content:gallery:write",
        "content:gallery:publish",
    ] {
        assert!(is_allowed_api_key_scope(scope));
        assert!(is_allowed_user_granular_scope(scope));
        assert_eq!(
            required_any_feature_for_scope(scope),
            Some(&["gallery"][..])
        );
    }

    assert_eq!(
        required_any_feature_for_scope("content:webhooks:read"),
        Some(&["blog", "site_sections", "gallery"][..])
    );

    let catalog = api_key_scope_catalog();
    let content_group = catalog
        .groups
        .iter()
        .find(|g| g.api == "content")
        .expect("content group must exist");
    let gallery_feature = content_group
        .features
        .iter()
        .find(|f| f.id == "gallery")
        .expect("gallery feature subgroup must exist");
    assert_eq!(gallery_feature.feature_flag.as_deref(), Some("gallery"));
    assert_eq!(gallery_feature.scopes.len(), 3);
}

#[test]
fn test_inventory_feature_default_and_granular_scopes() {
    use crate::domain::models::TenantFeatures;
    use crate::domain::scopes::{
        api_key_scope_catalog, is_allowed_api_key_scope, is_allowed_user_granular_scope,
        required_any_feature_for_scope,
    };

    // Default inventory is opt-in (false)
    let default_features = TenantFeatures::default();
    assert!(!default_features.inventory);

    let from_empty = TenantFeatures::from_tenant_config(&serde_json::json!({}));
    assert!(!from_empty.inventory);

    let from_enabled = TenantFeatures::from_tenant_config(
        &serde_json::json!({ "features": { "inventory": true } }),
    );
    assert!(from_enabled.inventory);

    let enabled_keys = TenantFeatures::enabled_keys_from_config(
        &serde_json::json!({ "features": { "inventory": true } }),
    );
    assert!(enabled_keys.contains(&"inventory".to_string()));

    let default_keys = TenantFeatures::enabled_keys_from_config(&serde_json::json!({}));
    assert!(!default_keys.contains(&"inventory".to_string()));

    // All three inventory scopes are mintable on API keys and gated by `inventory`
    for scope in ["inventory:read", "inventory:write", "inventory:manage"] {
        assert!(is_allowed_api_key_scope(scope));
        assert_eq!(
            required_any_feature_for_scope(scope),
            Some(&["inventory"][..])
        );
    }

    // Option A: staff users may be granted read/write, never `inventory:manage`
    assert!(is_allowed_user_granular_scope("inventory:read"));
    assert!(is_allowed_user_granular_scope("inventory:write"));
    assert!(!is_allowed_user_granular_scope("inventory:manage"));

    let catalog = api_key_scope_catalog();
    let inv_group = catalog
        .groups
        .iter()
        .find(|g| g.api == "inventory")
        .expect("inventory group must exist");
    assert_eq!(inv_group.feature_flag.as_deref(), Some("inventory"));
    let general_feature = inv_group
        .features
        .iter()
        .find(|f| f.id == "general")
        .expect("inventory general feature subgroup must exist");
    assert_eq!(general_feature.feature_flag.as_deref(), Some("inventory"));
    assert_eq!(general_feature.scopes.len(), 3);
}
