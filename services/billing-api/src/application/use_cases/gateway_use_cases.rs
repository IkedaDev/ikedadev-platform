use crate::application::rbac::{
    require_billing_read, require_gateways_write, require_platform_admin,
};
use crate::domain::models::{
    GatewayEnvironment, GatewayProvider, PaymentGatewayConfig, PaymentGatewayPublicView,
};
use crate::domain::repositories::GatewayConfigRepository;
use chrono::Utc;
use ikeda_core::crypto::AesGcmSecretCipher;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::money::CurrencyCode;
use ikeda_core::tenant::TenantContext;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateGatewayCommand {
    pub provider: GatewayProvider,
    pub display_name: String,
    #[serde(default = "default_env")]
    pub environment: GatewayEnvironment,
    #[serde(default = "default_currencies")]
    pub supported_currencies: Vec<String>,
    /// Gateway credentials JSON (e.g. `{"access_token": "...", "webhook_secret": "..."}`).
    /// Never returned in API responses.
    #[serde(default = "default_json_obj")]
    pub credentials: serde_json::Value,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_json_obj")]
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateGatewayCommand {
    pub display_name: Option<String>,
    pub environment: Option<GatewayEnvironment>,
    pub supported_currencies: Option<Vec<String>>,
    pub credentials: Option<serde_json::Value>,
    pub is_active: Option<bool>,
    pub is_default: Option<bool>,
    pub metadata: Option<serde_json::Value>,
}

const fn default_env() -> GatewayEnvironment {
    GatewayEnvironment::Sandbox
}

fn default_currencies() -> Vec<String> {
    vec!["CLP".to_string()]
}

fn default_json_obj() -> serde_json::Value {
    serde_json::json!({})
}

const fn default_true() -> bool {
    true
}

fn normalize_currencies(raw: &[String]) -> Result<Vec<String>, AppError> {
    if raw.is_empty() {
        return Err(AppError::validation(
            "supported_currencies cannot be empty",
            [ValidationErrorDetail::new(
                "supported_currencies",
                "At least one ISO 4217 currency code must be provided",
            )],
        ));
    }
    let mut out = Vec::with_capacity(raw.len());
    for code in raw {
        let parsed = CurrencyCode::parse(code)?;
        if !out.contains(&parsed.as_str().to_string()) {
            out.push(parsed.into_inner());
        }
    }
    Ok(out)
}

fn extract_webhook_secret_hash(credentials: &serde_json::Value) -> Option<String> {
    credentials
        .get("webhook_secret")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|secret| {
            let mut hasher = Sha256::new();
            hasher.update(secret.as_bytes());
            hex::encode(hasher.finalize())
        })
}

fn validate_credentials_input(credentials: &serde_json::Value) -> Result<(), AppError> {
    if let Some(obj) = credentials.as_object() {
        if let Some(val) = obj.get("api_base_url") {
            if !val.is_null() {
                return Err(AppError::validation(
                    "api_base_url is not allowed in gateway credentials",
                    [ValidationErrorDetail::new(
                        "credentials.api_base_url",
                        "api_base_url cannot be configured per tenant; it is controlled by server environment",
                    )],
                ));
            }
        }
    }
    Ok(())
}

pub struct GatewayUseCases {
    repo: Arc<dyn GatewayConfigRepository>,
    cipher: Arc<AesGcmSecretCipher>,
}

impl GatewayUseCases {
    #[must_use]
    pub fn new(repo: Arc<dyn GatewayConfigRepository>, cipher: Arc<AesGcmSecretCipher>) -> Self {
        Self { repo, cipher }
    }

    pub async fn create(
        &self,
        ctx: &TenantContext,
        cmd: CreateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        require_gateways_write(ctx)?;
        self.create_for_tenant(ctx.tenant_id, cmd).await
    }

    pub async fn create_platform(
        &self,
        ctx: &TenantContext,
        cmd: CreateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        require_platform_admin(ctx)?;
        self.create_for_tenant(ctx.tenant_id, cmd).await
    }

    async fn create_for_tenant(
        &self,
        tenant_id: Uuid,
        cmd: CreateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        if cmd.display_name.trim().is_empty() {
            return Err(AppError::validation(
                "display_name cannot be empty",
                [ValidationErrorDetail::new(
                    "display_name",
                    "display_name is required",
                )],
            ));
        }
        let supported_currencies = normalize_currencies(&cmd.supported_currencies)?;
        validate_credentials_input(&cmd.credentials)?;
        let webhook_secret_hash = extract_webhook_secret_hash(&cmd.credentials);
        let credentials_encrypted = self.cipher.encrypt_json_envelope(&cmd.credentials)?;
        let now = Utc::now();

        let config = PaymentGatewayConfig {
            id: Uuid::new_v4(),
            tenant_id,
            provider: cmd.provider,
            display_name: cmd.display_name.trim().to_string(),
            environment: cmd.environment,
            supported_currencies,
            credentials_encrypted,
            webhook_secret_hash,
            is_active: cmd.is_active,
            is_default: cmd.is_default,
            metadata: cmd.metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let created = self.repo.create(tenant_id, &config).await?;
        Ok(PaymentGatewayPublicView::from(created))
    }

    pub async fn list(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<PaymentGatewayPublicView>, AppError> {
        require_billing_read(ctx)?;
        self.list_for_tenant(ctx.tenant_id).await
    }

    pub async fn list_platform(
        &self,
        ctx: &TenantContext,
    ) -> Result<Vec<PaymentGatewayPublicView>, AppError> {
        require_platform_admin(ctx)?;
        self.list_for_tenant(ctx.tenant_id).await
    }

    async fn list_for_tenant(
        &self,
        tenant_id: Uuid,
    ) -> Result<Vec<PaymentGatewayPublicView>, AppError> {
        let items = self.repo.list(tenant_id).await?;
        Ok(items
            .into_iter()
            .map(PaymentGatewayPublicView::from)
            .collect())
    }

    pub async fn update(
        &self,
        ctx: &TenantContext,
        id: Uuid,
        cmd: UpdateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        require_gateways_write(ctx)?;
        self.update_for_tenant(ctx.tenant_id, id, cmd).await
    }

    pub async fn update_platform(
        &self,
        ctx: &TenantContext,
        id: Uuid,
        cmd: UpdateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        require_platform_admin(ctx)?;
        self.update_for_tenant(ctx.tenant_id, id, cmd).await
    }

    async fn update_for_tenant(
        &self,
        tenant_id: Uuid,
        id: Uuid,
        cmd: UpdateGatewayCommand,
    ) -> Result<PaymentGatewayPublicView, AppError> {
        let mut existing = self.repo.find_by_id(tenant_id, id).await?.ok_or_else(|| {
            AppError::NotFound("Payment gateway configuration not found".to_string())
        })?;

        if let Some(name) = cmd.display_name {
            if name.trim().is_empty() {
                return Err(AppError::validation(
                    "display_name cannot be empty",
                    [ValidationErrorDetail::new(
                        "display_name",
                        "display_name cannot be empty",
                    )],
                ));
            }
            existing.display_name = name.trim().to_string();
        }
        if let Some(env) = cmd.environment {
            existing.environment = env;
        }
        if let Some(currencies) = cmd.supported_currencies {
            existing.supported_currencies = normalize_currencies(&currencies)?;
        }
        if let Some(creds) = cmd.credentials {
            validate_credentials_input(&creds)?;
            let merged =
                if AesGcmSecretCipher::is_encrypted_envelope(&existing.credentials_encrypted) {
                    let decrypted_existing = self
                        .cipher
                        .decrypt_json_envelope(&existing.credentials_encrypted)?;
                    merge_credentials(&decrypted_existing, &creds)
                } else {
                    // Legacy unencrypted row being re-saved: never read plaintext, replace cleanly and encrypt.
                    creds
                };
            existing.webhook_secret_hash = extract_webhook_secret_hash(&merged);
            existing.credentials_encrypted = self.cipher.encrypt_json_envelope(&merged)?;
        }
        if let Some(active) = cmd.is_active {
            existing.is_active = active;
        }
        if let Some(is_default) = cmd.is_default {
            existing.is_default = is_default;
        }
        if let Some(meta) = cmd.metadata {
            existing.metadata = meta;
        }

        let updated = self.repo.update(tenant_id, &existing).await?;
        Ok(PaymentGatewayPublicView::from(updated))
    }

    pub async fn delete(&self, ctx: &TenantContext, id: Uuid) -> Result<(), AppError> {
        require_gateways_write(ctx)?;
        self.delete_for_tenant(ctx.tenant_id, id).await
    }

    pub async fn delete_platform(&self, ctx: &TenantContext, id: Uuid) -> Result<(), AppError> {
        require_platform_admin(ctx)?;
        self.delete_for_tenant(ctx.tenant_id, id).await
    }

    async fn delete_for_tenant(&self, tenant_id: Uuid, id: Uuid) -> Result<(), AppError> {
        let deleted = self.repo.soft_delete(tenant_id, id).await?;
        if !deleted {
            return Err(AppError::NotFound(
                "Payment gateway configuration not found".to_string(),
            ));
        }
        Ok(())
    }
}

/// Merges incoming credential updates over existing credentials so rotating one secret
/// (e.g. `access_token`) preserves untouched secrets (e.g. `webhook_secret`).
fn merge_credentials(
    existing: &serde_json::Value,
    incoming: &serde_json::Value,
) -> serde_json::Value {
    match (existing.as_object(), incoming.as_object()) {
        (Some(base), Some(patch)) => {
            let mut merged = base.clone();
            for (k, v) in patch {
                if let Some(s) = v.as_str() {
                    if s.trim().is_empty() {
                        continue;
                    }
                    merged.insert(k.clone(), serde_json::Value::String(s.trim().to_string()));
                } else if !v.is_null() {
                    merged.insert(k.clone(), v.clone());
                }
            }
            serde_json::Value::Object(merged)
        }
        _ => incoming.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemGatewayRepo {
        items: Mutex<Vec<PaymentGatewayConfig>>,
    }

    #[async_trait]
    impl GatewayConfigRepository for MemGatewayRepo {
        async fn create(
            &self,
            tenant_id: Uuid,
            config: &PaymentGatewayConfig,
        ) -> Result<PaymentGatewayConfig, AppError> {
            let mut guard = self.items.lock().unwrap();
            if config.is_default {
                for g in guard.iter_mut().filter(|g| g.tenant_id == tenant_id) {
                    g.is_default = false;
                }
            }
            guard.push(config.clone());
            Ok(config.clone())
        }
        async fn list(&self, tenant_id: Uuid) -> Result<Vec<PaymentGatewayConfig>, AppError> {
            Ok(self
                .items
                .lock()
                .unwrap()
                .iter()
                .filter(|g| g.tenant_id == tenant_id && g.deleted_at.is_none())
                .cloned()
                .collect())
        }
        async fn find_by_id(
            &self,
            tenant_id: Uuid,
            id: Uuid,
        ) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(self
                .items
                .lock()
                .unwrap()
                .iter()
                .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
                .cloned())
        }
        async fn find_active_for_provider(
            &self,
            _t: Uuid,
            _p: GatewayProvider,
            _e: Option<GatewayEnvironment>,
        ) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(None)
        }
        async fn find_default(&self, _t: Uuid) -> Result<Option<PaymentGatewayConfig>, AppError> {
            Ok(None)
        }
        async fn update(
            &self,
            tenant_id: Uuid,
            config: &PaymentGatewayConfig,
        ) -> Result<PaymentGatewayConfig, AppError> {
            let mut guard = self.items.lock().unwrap();
            if config.is_default {
                for g in guard
                    .iter_mut()
                    .filter(|g| g.tenant_id == tenant_id && g.id != config.id)
                {
                    g.is_default = false;
                }
            }
            if let Some(slot) = guard
                .iter_mut()
                .find(|g| g.tenant_id == tenant_id && g.id == config.id)
            {
                *slot = config.clone();
                return Ok(config.clone());
            }
            Err(AppError::NotFound("Not found".to_string()))
        }
        async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
            let mut guard = self.items.lock().unwrap();
            if let Some(slot) = guard
                .iter_mut()
                .find(|g| g.tenant_id == tenant_id && g.id == id && g.deleted_at.is_none())
            {
                slot.deleted_at = Some(Utc::now());
                slot.is_default = false;
                slot.is_active = false;
                return Ok(true);
            }
            Ok(false)
        }
    }

    fn test_cipher() -> Arc<AesGcmSecretCipher> {
        Arc::new(
            AesGcmSecretCipher::from_passphrase(
                "test-billing-encryption-key-0123456789",
                "BILLING_ENCRYPTION_KEY",
            )
            .unwrap(),
        )
    }

    #[tokio::test]
    async fn platform_gateways_enforce_rbac_and_preserve_secrets_on_rotation() {
        let repo = Arc::new(MemGatewayRepo::default());
        let cipher = test_cipher();
        let uc = GatewayUseCases::new(repo.clone(), cipher.clone());
        let tenant_id = Uuid::new_v4();

        let non_platform = TenantContext::new(tenant_id).with_scopes(vec![
            "tenant:admin".to_string(),
            "billing:gateways:write".to_string(),
        ]);
        assert!(matches!(
            uc.list_platform(&non_platform).await,
            Err(AppError::Forbidden(_))
        ));

        let platform_admin =
            TenantContext::new(tenant_id).with_scopes(vec!["platform:admin".to_string()]);
        let created = uc
            .create_platform(
                &platform_admin,
                CreateGatewayCommand {
                    provider: GatewayProvider::MercadoPago,
                    display_name: "MP Plataforma".to_string(),
                    environment: GatewayEnvironment::Sandbox,
                    supported_currencies: vec![
                        "clp".to_string(),
                        "usd".to_string(),
                        "CLP".to_string(),
                    ],
                    credentials: serde_json::json!({
                        "access_token": "APP_USR-initial",
                        "webhook_secret": "whsec_initial"
                    }),
                    is_active: true,
                    is_default: true,
                    metadata: serde_json::json!({}),
                },
            )
            .await
            .unwrap();

        assert_eq!(created.supported_currencies, vec!["CLP", "USD"]);
        assert!(created.has_credentials);
        assert!(created.has_webhook_secret);

        // Rotate only access_token -> webhook_secret must remain preserved
        let updated = uc
            .update_platform(
                &platform_admin,
                created.id,
                UpdateGatewayCommand {
                    display_name: None,
                    environment: None,
                    supported_currencies: None,
                    credentials: Some(serde_json::json!({
                        "access_token": "APP_USR-rotated",
                        "webhook_secret": ""
                    })),
                    is_active: None,
                    is_default: None,
                    metadata: None,
                },
            )
            .await
            .unwrap();
        assert!(updated.has_credentials);
        assert!(updated.has_webhook_secret);

        let stored = repo
            .find_by_id(tenant_id, created.id)
            .await
            .unwrap()
            .unwrap();
        // Stored credentials must be encrypted in v1 envelope and never contain plaintext secrets
        assert!(AesGcmSecretCipher::is_encrypted_envelope(
            &stored.credentials_encrypted
        ));
        assert!(!stored
            .credentials_encrypted
            .to_string()
            .contains("APP_USR-rotated"));
        assert!(!stored
            .credentials_encrypted
            .to_string()
            .contains("whsec_initial"));

        let decrypted = cipher
            .decrypt_json_envelope(&stored.credentials_encrypted)
            .unwrap();
        assert_eq!(decrypted["access_token"], "APP_USR-rotated");
        assert_eq!(decrypted["webhook_secret"], "whsec_initial");
    }

    #[tokio::test]
    async fn rejects_api_base_url_in_gateway_credentials_for_ssrf_protection() {
        let repo = Arc::new(MemGatewayRepo::default());
        let uc = GatewayUseCases::new(repo.clone(), test_cipher());
        let tenant_id = Uuid::new_v4();
        let ctx = TenantContext::new(tenant_id).with_scopes(vec![
            "tenant:admin".to_string(),
            "billing:gateways:write".to_string(),
        ]);

        let err = uc
            .create(
                &ctx,
                CreateGatewayCommand {
                    provider: GatewayProvider::MercadoPago,
                    display_name: "SSRF Attempt".to_string(),
                    environment: GatewayEnvironment::Sandbox,
                    supported_currencies: vec!["CLP".to_string()],
                    credentials: serde_json::json!({
                        "access_token": "APP_USR-123",
                        "api_base_url": "http://169.254.169.254/latest/meta-data"
                    }),
                    is_active: true,
                    is_default: true,
                    metadata: serde_json::json!({}),
                },
            )
            .await;
        assert!(matches!(err, Err(AppError::UnprocessableEntity { .. })));
    }

    #[tokio::test]
    async fn legacy_plaintext_gateway_can_be_listed_deleted_or_resaved_while_failing_closed_at_runtime(
    ) {
        let repo = Arc::new(MemGatewayRepo::default());
        let cipher = test_cipher();
        let uc = GatewayUseCases::new(repo.clone(), cipher.clone());
        let tenant_id = Uuid::new_v4();
        let gw_id = Uuid::new_v4();
        let now = Utc::now();

        // Seed a legacy unencrypted row directly in repo
        repo.create(
            tenant_id,
            &PaymentGatewayConfig {
                id: gw_id,
                tenant_id,
                provider: GatewayProvider::MercadoPago,
                display_name: "Legacy MP".to_string(),
                environment: GatewayEnvironment::Production,
                supported_currencies: vec!["CLP".to_string()],
                credentials_encrypted: serde_json::json!({
                    "access_token": "PLAINTEXT-LEGACY"
                }),
                webhook_secret_hash: None,
                is_active: true,
                is_default: true,
                metadata: serde_json::json!({}),
                created_at: now,
                updated_at: now,
                deleted_at: None,
            },
        )
        .await
        .unwrap();

        let ctx = TenantContext::new(tenant_id).with_scopes(vec!["platform:admin".to_string()]);

        // Listing works without decryption
        let list = uc.list_platform(&ctx).await.unwrap();
        assert_eq!(list.len(), 1);

        // Runtime decryption fails closed on plaintext
        let stored = repo.find_by_id(tenant_id, gw_id).await.unwrap().unwrap();
        assert!(
            crate::domain::ports::GatewayCredentials::decrypt_from_config(
                stored.environment,
                &stored.credentials_encrypted,
                &cipher,
                None,
            )
            .is_err()
        );

        // Deleting legacy row works cleanly
        uc.delete_platform(&ctx, gw_id).await.unwrap();
        assert!(uc.list_platform(&ctx).await.unwrap().is_empty());
    }
}
