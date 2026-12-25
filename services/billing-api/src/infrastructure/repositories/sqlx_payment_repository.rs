use crate::domain::models::{
    GatewayProvider, PaymentRefund, PaymentSource, PaymentTransaction, PaymentTransactionStatus,
    RefundStatus,
};
use crate::domain::repositories::PaymentRepository;
use crate::infrastructure::database::begin_tenant_tx;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{FromRow, PgPool};
use std::str::FromStr;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct PaymentTxRow {
    id: Uuid,
    tenant_id: Uuid,
    invoice_id: Uuid,
    gateway_provider: String,
    payment_source: String,
    external_payment_id: Option<String>,
    external_preference_id: Option<String>,
    checkout_url: Option<String>,
    status: String,
    amount: i64,
    currency: String,
    minor_unit_decimals: i16,
    payment_method_type: Option<String>,
    reference: Option<String>,
    failure_code: Option<String>,
    failure_message: Option<String>,
    raw_provider_payload: serde_json::Value,
    processed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<PaymentTxRow> for PaymentTransaction {
    type Error = AppError;

    fn try_from(r: PaymentTxRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            invoice_id: r.invoice_id,
            gateway_provider: GatewayProvider::from_str(&r.gateway_provider)?,
            payment_source: PaymentSource::from_str(&r.payment_source)?,
            external_payment_id: r.external_payment_id,
            external_preference_id: r.external_preference_id,
            checkout_url: r.checkout_url,
            status: PaymentTransactionStatus::from_str(&r.status)?,
            amount: r.amount,
            currency: r.currency,
            minor_unit_decimals: r.minor_unit_decimals,
            payment_method_type: r.payment_method_type,
            reference: r.reference,
            failure_code: r.failure_code,
            failure_message: r.failure_message,
            raw_provider_payload: r.raw_provider_payload,
            processed_at: r.processed_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    }
}

#[derive(Debug, FromRow)]
struct RefundRow {
    id: Uuid,
    tenant_id: Uuid,
    payment_transaction_id: Uuid,
    external_refund_id: Option<String>,
    amount: i64,
    currency: String,
    minor_unit_decimals: i16,
    reason: Option<String>,
    status: String,
    created_at: DateTime<Utc>,
}

impl TryFrom<RefundRow> for PaymentRefund {
    type Error = AppError;

    fn try_from(r: RefundRow) -> Result<Self, Self::Error> {
        Ok(Self {
            id: r.id,
            tenant_id: r.tenant_id,
            payment_transaction_id: r.payment_transaction_id,
            external_refund_id: r.external_refund_id,
            amount: r.amount,
            currency: r.currency,
            minor_unit_decimals: r.minor_unit_decimals,
            reason: r.reason,
            status: RefundStatus::from_str(&r.status)?,
            created_at: r.created_at,
        })
    }
}

pub struct SqlxPaymentRepository {
    pool: PgPool,
}

impl SqlxPaymentRepository {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

const TX_COLS: &str = "id, tenant_id, invoice_id, gateway_provider, payment_source, external_payment_id, external_preference_id, checkout_url, status, amount, currency, minor_unit_decimals, payment_method_type, reference, failure_code, failure_message, raw_provider_payload, processed_at, created_at, updated_at";

#[async_trait]
impl PaymentRepository for SqlxPaymentRepository {
    async fn create_transaction(
        &self,
        tenant_id: Uuid,
        tx_model: &PaymentTransaction,
    ) -> Result<PaymentTransaction, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "INSERT INTO payment_transactions (
                id, tenant_id, invoice_id, gateway_provider, payment_source, external_payment_id,
                external_preference_id, checkout_url, status, amount, currency,
                minor_unit_decimals, payment_method_type, reference, failure_code, failure_message,
                raw_provider_payload, processed_at, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
            RETURNING {TX_COLS}"
        ))
        .bind(tx_model.id)
        .bind(tenant_id)
        .bind(tx_model.invoice_id)
        .bind(tx_model.gateway_provider.as_str())
        .bind(tx_model.payment_source.as_str())
        .bind(&tx_model.external_payment_id)
        .bind(&tx_model.external_preference_id)
        .bind(&tx_model.checkout_url)
        .bind(tx_model.status.as_str())
        .bind(tx_model.amount)
        .bind(&tx_model.currency)
        .bind(tx_model.minor_unit_decimals)
        .bind(&tx_model.payment_method_type)
        .bind(&tx_model.reference)
        .bind(&tx_model.failure_code)
        .bind(&tx_model.failure_message)
        .bind(&tx_model.raw_provider_payload)
        .bind(tx_model.processed_at)
        .bind(tx_model.created_at)
        .bind(tx_model.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to create payment transaction: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn find_transaction_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "SELECT {TX_COLS} FROM payment_transactions WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch payment transaction: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_latest_transaction_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "SELECT {TX_COLS} FROM payment_transactions WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1"
        ))
        .bind(invoice_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to fetch latest payment transaction: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn find_transaction_by_external_id(
        &self,
        tenant_id: Uuid,
        provider: GatewayProvider,
        external_payment_id: &str,
    ) -> Result<Option<PaymentTransaction>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "SELECT {TX_COLS} FROM payment_transactions WHERE gateway_provider = $1 AND external_payment_id = $2 LIMIT 1"
        ))
        .bind(provider.as_str())
        .bind(external_payment_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!(
                "Failed to fetch payment transaction by external ID: {e}"
            ))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.map(TryInto::try_into).transpose()
    }

    async fn update_transaction_status(
        &self,
        tenant_id: Uuid,
        tx_id: Uuid,
        external_payment_id: Option<&str>,
        status: PaymentTransactionStatus,
        payment_method_type: Option<&str>,
        failure_code: Option<&str>,
        failure_message: Option<&str>,
        raw_payload: &serde_json::Value,
        processed_at: Option<DateTime<Utc>>,
    ) -> Result<PaymentTransaction, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "UPDATE payment_transactions
             SET external_payment_id = COALESCE($2, external_payment_id),
                 status = $3,
                 payment_method_type = COALESCE($4, payment_method_type),
                 failure_code = $5,
                 failure_message = $6,
                 raw_provider_payload = $7,
                 processed_at = COALESCE($8, processed_at),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {TX_COLS}"
        ))
        .bind(tx_id)
        .bind(external_payment_id)
        .bind(status.as_str())
        .bind(payment_method_type)
        .bind(failure_code)
        .bind(failure_message)
        .bind(raw_payload)
        .bind(processed_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to update payment transaction status: {e}"))
        })?
        .ok_or_else(|| AppError::NotFound("Payment transaction not found".to_string()))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn create_refund(
        &self,
        tenant_id: Uuid,
        refund: &PaymentRefund,
    ) -> Result<PaymentRefund, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let row = sqlx::query_as::<_, RefundRow>(
            r#"
            INSERT INTO payment_refunds (
                id, tenant_id, payment_transaction_id, external_refund_id,
                amount, currency, minor_unit_decimals, reason, status, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            RETURNING id, tenant_id, payment_transaction_id, external_refund_id,
                      amount, currency, minor_unit_decimals, reason, status, created_at
            "#,
        )
        .bind(refund.id)
        .bind(tenant_id)
        .bind(refund.payment_transaction_id)
        .bind(&refund.external_refund_id)
        .bind(refund.amount)
        .bind(&refund.currency)
        .bind(refund.minor_unit_decimals)
        .bind(&refund.reason)
        .bind(refund.status.as_str())
        .bind(refund.created_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to create payment refund: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        row.try_into()
    }

    async fn sum_approved_refunds_for_tx(
        &self,
        tenant_id: Uuid,
        payment_transaction_id: Uuid,
    ) -> Result<i64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount), 0)::BIGINT FROM payment_refunds WHERE payment_transaction_id = $1 AND status = 'APPROVED'",
        )
        .bind(payment_transaction_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to sum refunds: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(total)
    }

    async fn list_transactions_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<Vec<PaymentTransaction>, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let rows = sqlx::query_as::<_, PaymentTxRow>(&format!(
            "SELECT {TX_COLS} FROM payment_transactions WHERE invoice_id = $1 ORDER BY created_at ASC"
        ))
        .bind(invoice_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to list payment transactions for invoice: {e}"))
        })?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn sum_approved_refunds_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(pr.amount), 0)::BIGINT
             FROM payment_refunds pr
             JOIN payment_transactions pt ON pt.id = pr.payment_transaction_id
             WHERE pt.invoice_id = $1 AND pr.status = 'APPROVED'",
        )
        .bind(invoice_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to sum invoice refunds: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(total)
    }

    async fn sum_approved_payments_for_invoice(
        &self,
        tenant_id: Uuid,
        invoice_id: Uuid,
    ) -> Result<i64, AppError> {
        let mut tx = begin_tenant_tx(&self.pool, tenant_id).await?;
        let total: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount), 0)::BIGINT
             FROM payment_transactions
             WHERE invoice_id = $1 AND status = 'APPROVED'",
        )
        .bind(invoice_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to sum approved payments: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::DatabaseError(format!("Commit failed: {e}")))?;

        Ok(total)
    }
}
