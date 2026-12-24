use crate::domain::models::{GatewayWebhookEvent, ResolvedWebhookContext, WebhookProcessingStatus};
use crate::domain::repositories::WebhookEventRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct ResolvedContextRow {
    tenant_id: Uuid,
    invoice_id: Option<Uuid>,
    subscription_id: Option<Uuid>,
    platform_subscription_id: Option<Uuid>,
}

pub struct SqlxWebhookEventRepository {
    pool: PgPool,
}

impl SqlxWebhookEventRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl WebhookEventRepository for SqlxWebhookEventRepository {
    async fn resolve_webhook_context(
        &self,
        invoice_id: Option<Uuid>,
        external_payment_id: Option<&str>,
        external_subscription_id: Option<&str>,
    ) -> Result<Option<ResolvedWebhookContext>, AppError> {
        let row = sqlx::query_as::<_, ResolvedContextRow>(
            "SELECT tenant_id, invoice_id, subscription_id, platform_subscription_id FROM resolve_billing_webhook_context($1, $2, $3)",
        )
        .bind(invoice_id)
        .bind(external_payment_id)
        .bind(external_subscription_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to resolve webhook context: {e}")))?;

        Ok(row.map(|r| ResolvedWebhookContext {
            tenant_id: r.tenant_id,
            invoice_id: r.invoice_id,
            subscription_id: r.subscription_id,
            platform_subscription_id: r.platform_subscription_id,
        }))
    }

    async fn try_insert_event(
        &self,
        event: &GatewayWebhookEvent,
    ) -> Result<Option<GatewayWebhookEvent>, AppError> {
        let inserted: Option<Uuid> = if let Some(tid) = event.tenant_id {
            let mut tx = begin_tenant_tx(&self.pool, tid).await?;
            let id = sqlx::query_scalar::<_, Uuid>(
                r#"
                INSERT INTO gateway_webhook_events (
                    id, tenant_id, provider, provider_event_id, event_type,
                    signature_valid, processing_status, payload, error_message, received_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (provider, provider_event_id) DO UPDATE
                    SET processing_status = EXCLUDED.processing_status,
                        signature_valid = EXCLUDED.signature_valid,
                        payload = EXCLUDED.payload,
                        error_message = NULL,
                        received_at = EXCLUDED.received_at,
                        processed_at = NULL
                    WHERE gateway_webhook_events.processing_status = 'FAILED'
                      AND gateway_webhook_events.tenant_id = $2
                RETURNING id
                "#,
            )
            .bind(event.id)
            .bind(tid)
            .bind(event.provider.as_str())
            .bind(&event.provider_event_id)
            .bind(&event.event_type)
            .bind(event.signature_valid)
            .bind(event.processing_status.as_str())
            .bind(&event.payload)
            .bind(&event.error_message)
            .bind(event.received_at)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to insert webhook event: {e}")))?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;
            id
        } else {
            sqlx::query_scalar::<_, Option<Uuid>>(
                "SELECT public.ingest_unresolved_gateway_webhook_event($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            )
            .bind(event.id)
            .bind(event.provider.as_str())
            .bind(&event.provider_event_id)
            .bind(&event.event_type)
            .bind(event.signature_valid)
            .bind(event.processing_status.as_str())
            .bind(&event.payload)
            .bind(&event.error_message)
            .bind(event.received_at)
            .fetch_one(&self.pool)
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to insert webhook event: {e}")))?
        };

        Ok(inserted.map(|returned_id| {
            let mut stored = event.clone();
            stored.id = returned_id;
            stored
        }))
    }

    async fn mark_event_status(
        &self,
        tenant_id: Option<Uuid>,
        event_id: Uuid,
        status: WebhookProcessingStatus,
        error_message: Option<&str>,
    ) -> Result<(), AppError> {
        if let Some(tid) = tenant_id {
            let mut tx = begin_tenant_tx(&self.pool, tid).await?;
            sqlx::query(
                "UPDATE gateway_webhook_events SET processing_status = $2, error_message = $3, processed_at = NOW() WHERE id = $1 AND tenant_id = $4",
            )
            .bind(event_id)
            .bind(status.as_str())
            .bind(error_message)
            .bind(tid)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to update webhook event status: {e}"))
            })?;
            tx.commit()
                .await
                .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;
        } else {
            sqlx::query("SELECT public.update_unresolved_gateway_webhook_status($1, $2, $3)")
                .bind(event_id)
                .bind(status.as_str())
                .bind(error_message)
                .execute(&self.pool)
                .await
                .map_err(|e| {
                    AppError::DatabaseError(format!("Failed to update webhook event status: {e}"))
                })?;
        }
        Ok(())
    }
}
