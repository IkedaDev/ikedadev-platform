use crate::application::rbac::{require_notifications_read, require_platform_admin};
use crate::domain::models::{EmailDelivery, NotificationScope};
use crate::domain::ports::EmailDeliveryRepository;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use std::sync::Arc;
use uuid::Uuid;

pub async fn search_email_deliveries(
    ctx: &TenantContext,
    scope: NotificationScope,
    criteria: Criteria,
    repo: &Arc<dyn EmailDeliveryRepository>,
) -> Result<(Vec<EmailDelivery>, i64), AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_read(ctx)?,
    }
    repo.search(ctx.tenant_id, scope, &criteria).await
}

pub async fn get_email_delivery(
    ctx: &TenantContext,
    scope: NotificationScope,
    id: Uuid,
    repo: &Arc<dyn EmailDeliveryRepository>,
) -> Result<EmailDelivery, AppError> {
    match scope {
        NotificationScope::Platform => require_platform_admin(ctx)?,
        NotificationScope::Tenant => require_notifications_read(ctx)?,
    }
    repo.find_by_id(ctx.tenant_id, scope, id)
        .await?
        .ok_or_else(|| AppError::NotFound("Email delivery not found".to_string()))
}
