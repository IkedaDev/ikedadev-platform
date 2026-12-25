mod checked_writes;
mod queries;
mod rows;

use crate::domain::models::{Event, EventException, TimeRange};
use crate::domain::repositories::EventRepository;
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

/// PostgreSQL implementation of EventRepository using SQLx and RLS.
pub struct SqlxEventRepository {
    pub(super) pool: PgPool,
}

impl SqlxEventRepository {
    /// Constructs a repository backed by a PostgreSQL connection pool.
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl EventRepository for SqlxEventRepository {
    async fn create(&self, tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        self.create_event(tenant_id, event).await
    }

    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<Event>, AppError> {
        self.find_event_by_id(tenant_id, id).await
    }

    async fn find_in_range(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        range: &TimeRange,
    ) -> Result<Vec<Event>, AppError> {
        self.find_events_in_range(tenant_id, calendar_id, range)
            .await
    }

    async fn find_by_criteria(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        criteria: &Criteria,
    ) -> Result<Vec<Event>, AppError> {
        self.find_events_by_criteria(tenant_id, calendar_id, criteria)
            .await
    }

    async fn find_exceptions_batch(
        &self,
        tenant_id: Uuid,
        event_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, Vec<EventException>>, AppError> {
        self.find_event_exceptions_batch(tenant_id, event_ids).await
    }

    async fn find_exceptions(
        &self,
        tenant_id: Uuid,
        event_id: Uuid,
    ) -> Result<Vec<EventException>, AppError> {
        self.find_event_exceptions(tenant_id, event_id).await
    }

    async fn add_exception(
        &self,
        tenant_id: Uuid,
        exception: &EventException,
    ) -> Result<EventException, AppError> {
        self.add_event_exception(tenant_id, exception).await
    }

    async fn update(&self, tenant_id: Uuid, event: &Event) -> Result<Event, AppError> {
        self.update_event(tenant_id, event).await
    }

    async fn soft_delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError> {
        self.soft_delete_event(tenant_id, id).await
    }

    async fn create_checked(
        &self,
        tenant_id: Uuid,
        event: &Event,
        allow_overlaps: bool,
    ) -> Result<Event, AppError> {
        self.create_event_checked(tenant_id, event, allow_overlaps)
            .await
    }

    async fn update_checked(
        &self,
        tenant_id: Uuid,
        event: &Event,
        allow_overlaps: bool,
    ) -> Result<Event, AppError> {
        self.update_event_checked(tenant_id, event, allow_overlaps)
            .await
    }

    async fn add_exception_checked(
        &self,
        tenant_id: Uuid,
        calendar_id: Uuid,
        exception: &EventException,
        allow_overlaps: bool,
    ) -> Result<EventException, AppError> {
        self.add_event_exception_checked(tenant_id, calendar_id, exception, allow_overlaps)
            .await
    }
}
