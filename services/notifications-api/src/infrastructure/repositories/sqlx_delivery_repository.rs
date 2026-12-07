use crate::domain::models::{
    DeliveryStatus, EmailDelivery, EmailProviderType, NotificationChannel, NotificationScope,
};
use crate::domain::ports::EmailDeliveryRepository;
use crate::infrastructure::database::begin_tenant_tx;
use crate::infrastructure::repositories::criteria_sql::{
    append_delivery_filter, append_delivery_order_by,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct DeliveryRow {
    id: Uuid,
    tenant_id: Uuid,
    scope: String,
    channel: String,
    target_tenant_id: Option<Uuid>,
    provider: String,
    from_email: String,
    to_emails: Vec<String>,
    cc_emails: Vec<String>,
    bcc_emails: Vec<String>,
    reply_to: Option<String>,
    subject: String,
    template_key: Option<String>,
    status: String,
    provider_message_id: Option<String>,
    error_message: Option<String>,
    idempotency_key: Option<String>,
    metadata: serde_json::Value,
    created_at: DateTime<Utc>,
    sent_at: Option<DateTime<Utc>>,
}

impl TryFrom<DeliveryRow> for EmailDelivery {
    type Error = AppError;

    fn try_from(row: DeliveryRow) -> Result<Self, Self::Error> {
        let scope = NotificationScope::parse(&row.scope).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid delivery scope in DB: {}", row.scope))
        })?;
        let provider = EmailProviderType::parse(&row.provider).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid provider in DB: {}", row.provider))
        })?;
        let status = DeliveryStatus::parse(&row.status).ok_or_else(|| {
            AppError::DatabaseError(format!("Invalid delivery status in DB: {}", row.status))
        })?;
        let channel = if row.channel.eq_ignore_ascii_case("EMAIL") {
            NotificationChannel::Email
        } else {
            return Err(AppError::DatabaseError(format!(
                "Invalid channel in DB: {}",
                row.channel
            )));
        };

        Ok(Self {
            id: row.id,
            tenant_id: row.tenant_id,
            scope,
            channel,
            target_tenant_id: row.target_tenant_id,
            provider,
            from_email: row.from_email,
            to_emails: row.to_emails,
            cc_emails: row.cc_emails,
            bcc_emails: row.bcc_emails,
            reply_to: row.reply_to,
            subject: row.subject,
            template_key: row.template_key,
            status,
            provider_message_id: row.provider_message_id,
            error_message: row.error_message,
            idempotency_key: row.idempotency_key,
            metadata: row.metadata,
            created_at: row.created_at,
            sent_at: row.sent_at,
        })
    }
}

pub struct SqlxEmailDeliveryRepository {
    pool: PgPool,
}

impl SqlxEmailDeliveryRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl EmailDeliveryRepository for SqlxEmailDeliveryRepository {
    async fn create(&self, delivery: &EmailDelivery) -> Result<EmailDelivery, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, delivery.tenant_id).await?;
        let row = sqlx::query_as::<_, DeliveryRow>(
            r#"
            INSERT INTO email_deliveries (
                id, tenant_id, scope, channel, target_tenant_id, provider,
                from_email, to_emails, cc_emails, bcc_emails, reply_to,
                subject, template_key, status, provider_message_id, error_message,
                idempotency_key, metadata, created_at, sent_at
            )
            VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10, $11,
                $12, $13, $14, $15, $16,
                $17, $18, $19, $20
            )
            RETURNING id, tenant_id, scope, channel, target_tenant_id, provider,
                      from_email, to_emails, cc_emails, bcc_emails, reply_to,
                      subject, template_key, status, provider_message_id, error_message,
                      idempotency_key, metadata, created_at, sent_at
            "#,
        )
        .bind(delivery.id)
        .bind(delivery.tenant_id)
        .bind(delivery.scope.as_str())
        .bind(delivery.channel.as_str())
        .bind(delivery.target_tenant_id)
        .bind(delivery.provider.as_str())
        .bind(&delivery.from_email)
        .bind(&delivery.to_emails)
        .bind(&delivery.cc_emails)
        .bind(&delivery.bcc_emails)
        .bind(&delivery.reply_to)
        .bind(&delivery.subject)
        .bind(&delivery.template_key)
        .bind(delivery.status.as_str())
        .bind(&delivery.provider_message_id)
        .bind(&delivery.error_message)
        .bind(&delivery.idempotency_key)
        .bind(&delivery.metadata)
        .bind(delivery.created_at)
        .bind(delivery.sent_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to insert email delivery: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.try_into()
    }

    async fn update_result(
        &self,
        tenant_id: Uuid,
        delivery_id: Uuid,
        status: DeliveryStatus,
        provider_message_id: Option<String>,
        error_message: Option<String>,
        sent_at: Option<DateTime<Utc>>,
    ) -> Result<EmailDelivery, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, DeliveryRow>(
            r#"
            UPDATE email_deliveries
            SET status = $3,
                provider_message_id = $4,
                error_message = $5,
                sent_at = $6
            WHERE tenant_id = $1 AND id = $2
            RETURNING id, tenant_id, scope, channel, target_tenant_id, provider,
                      from_email, to_emails, cc_emails, bcc_emails, reply_to,
                      subject, template_key, status, provider_message_id, error_message,
                      idempotency_key, metadata, created_at, sent_at
            "#,
        )
        .bind(tenant_id)
        .bind(delivery_id)
        .bind(status.as_str())
        .bind(provider_message_id)
        .bind(error_message)
        .bind(sent_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to update email delivery: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.try_into()
    }

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        id: Uuid,
    ) -> Result<Option<EmailDelivery>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, DeliveryRow>(
            r#"
            SELECT id, tenant_id, scope, channel, target_tenant_id, provider,
                   from_email, to_emails, cc_emails, bcc_emails, reply_to,
                   subject, template_key, status, provider_message_id, error_message,
                   idempotency_key, metadata, created_at, sent_at
            FROM email_deliveries
            WHERE tenant_id = $1 AND scope = $2 AND id = $3
            "#,
        )
        .bind(tenant_id)
        .bind(scope.as_str())
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to fetch email delivery: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn search(
        &self,
        tenant_id: Uuid,
        scope: NotificationScope,
        criteria: &Criteria,
    ) -> Result<(Vec<EmailDelivery>, i64), AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;

        let mut count_qb: QueryBuilder<'_, Postgres> =
            QueryBuilder::new("SELECT COUNT(*) FROM email_deliveries WHERE tenant_id = ");
        count_qb.push_bind(tenant_id);
        count_qb.push(" AND scope = ");
        count_qb.push_bind(scope.as_str());

        if let Some(ref filter) = criteria.filter {
            count_qb.push(" AND ");
            append_delivery_filter(&mut count_qb, filter)?;
        }

        let total: i64 = count_qb
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to count email deliveries: {e}"))
            })?;

        let mut data_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
            "SELECT id, tenant_id, scope, channel, target_tenant_id, provider, \
             from_email, to_emails, cc_emails, bcc_emails, reply_to, \
             subject, template_key, status, provider_message_id, error_message, \
             idempotency_key, metadata, created_at, sent_at \
             FROM email_deliveries WHERE tenant_id = ",
        );
        data_qb.push_bind(tenant_id);
        data_qb.push(" AND scope = ");
        data_qb.push_bind(scope.as_str());

        if let Some(ref filter) = criteria.filter {
            data_qb.push(" AND ");
            append_delivery_filter(&mut data_qb, filter)?;
        }

        append_delivery_order_by(&mut data_qb, criteria.order_by.as_deref().unwrap_or(&[]))?;

        let pagination = criteria.pagination.unwrap_or_default();
        let limit = pagination.limit as i64;
        let offset = pagination.offset() as i64;
        data_qb.push(" LIMIT ");
        data_qb.push_bind(limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(offset);

        let rows = data_qb
            .build_query_as::<DeliveryRow>()
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to search email deliveries: {e}"))
            })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Failed to commit transaction: {e}")))?;

        let deliveries = rows
            .into_iter()
            .map(TryInto::try_into)
            .collect::<Result<Vec<_>, _>>()?;

        Ok((deliveries, total))
    }
}
