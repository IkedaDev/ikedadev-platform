use crate::application::rbac::{
    has_inventory_manage, has_inventory_read, has_inventory_write, require_inventory_manage,
    require_inventory_read, require_inventory_write,
};
use crate::application::use_cases::{
    BatchStockQueryCommand, CreateReservationCommand, CreateReservationUseCase,
    CreateWarehouseCommand, CreateWarehouseUseCase, GetStockBatchUseCase, RecordMovementCommand,
    RecordMovementUseCase, RecordTransferCommand, RecordTransferUseCase,
    UpdateStockSettingsCommand, UpdateStockSettingsUseCase, MAX_BATCH_STOCK_ITEMS,
};
use crate::domain::models::{
    ExpireReservationsResult, MovementType, ReservationStatus, StockBatchItemQuery,
    StockBatchItemResult, StockLevel, StockMovement, StockReservation, StockSummary,
    TransferMovementsResult, Warehouse,
};
use crate::domain::repositories::{
    CreateReservationData, CreateWarehouseData, ListMovementsFilter, ListReservationsFilter,
    ListStockFilter, MovementRepository, RecordMovementData, RecordTransferData,
    ReservationRepository, SearchStockFilters, StockRepository, UpdateStockSettingsData,
    UpdateWarehouseData, WarehouseRepository,
};
use async_trait::async_trait;
use chrono::{Duration, Utc};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use ikeda_core::tenant::TenantContext;
use std::sync::Arc;
use uuid::Uuid;

struct DummyWarehouseRepo;
#[async_trait]
impl WarehouseRepository for DummyWarehouseRepo {
    async fn list(&self, _t: Uuid) -> Result<Vec<Warehouse>, AppError> {
        Ok(Vec::new())
    }
    async fn find_by_id(&self, _t: Uuid, _id: Uuid) -> Result<Option<Warehouse>, AppError> {
        Ok(None)
    }
    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        let now = Utc::now();
        Ok(Warehouse {
            id: Uuid::new_v4(),
            tenant_id,
            name: data.name,
            code: data.code,
            is_default: data.is_default,
            is_active: data.is_active,
            metadata: data.metadata,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        })
    }
    async fn update(
        &self,
        _t: Uuid,
        _id: Uuid,
        _d: UpdateWarehouseData,
    ) -> Result<Warehouse, AppError> {
        Err(AppError::NotFound("not found".into()))
    }
    async fn soft_delete(&self, _t: Uuid, _id: Uuid) -> Result<bool, AppError> {
        Ok(false)
    }
}

struct DummyStockRepo;
#[async_trait]
impl StockRepository for DummyStockRepo {
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListStockFilter,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn search(
        &self,
        _t: Uuid,
        _c: &Criteria,
        _f: &SearchStockFilters,
    ) -> Result<(Vec<StockLevel>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn update_settings(
        &self,
        tenant_id: Uuid,
        stock_level_id: Uuid,
        data: UpdateStockSettingsData,
    ) -> Result<StockLevel, AppError> {
        Ok(StockLevel::from_parts(
            stock_level_id,
            tenant_id,
            Uuid::new_v4(),
            Uuid::new_v4(),
            None,
            10,
            0,
            data.reorder_point.unwrap_or(0),
            data.allow_backorder.unwrap_or(false),
            Utc::now(),
        ))
    }
    async fn batch_availability(
        &self,
        _t: Uuid,
        warehouse_id: Option<Uuid>,
        items: &[StockBatchItemQuery],
    ) -> Result<Vec<StockBatchItemResult>, AppError> {
        Ok(items
            .iter()
            .map(|i| StockBatchItemResult {
                catalog_item_id: i.catalog_item_id,
                variant_id: i.variant_id,
                warehouse_id,
                on_hand: 0,
                reserved: 0,
                available: 0,
                allow_backorder: false,
                in_stock: false,
            })
            .collect())
    }
    async fn summary(&self, _t: Uuid, _w: Option<Uuid>) -> Result<StockSummary, AppError> {
        Ok(StockSummary {
            tracked_items: 0,
            low_stock_count: 0,
            out_of_stock_count: 0,
            total_reserved_units: 0,
        })
    }
}

struct DummyMovementRepo;
#[async_trait]
impl MovementRepository for DummyMovementRepo {
    async fn record_movement(
        &self,
        tenant_id: Uuid,
        data: RecordMovementData,
    ) -> Result<(StockMovement, bool), AppError> {
        Ok((
            StockMovement {
                id: Uuid::new_v4(),
                tenant_id,
                warehouse_id: data.warehouse_id,
                catalog_item_id: data.catalog_item_id,
                variant_id: data.variant_id,
                movement_type: data.movement_type,
                quantity_delta: data.quantity_delta,
                balance_after: data.quantity_delta,
                reason: data.reason,
                reference_type: data.reference_type,
                reference_id: data.reference_id,
                actor_id: data.actor_id,
                idempotency_key: Some(data.idempotency_key),
                created_at: Utc::now(),
            },
            false,
        ))
    }
    async fn record_transfer(
        &self,
        tenant_id: Uuid,
        data: RecordTransferData,
    ) -> Result<(TransferMovementsResult, bool), AppError> {
        let now = Utc::now();
        Ok((
            TransferMovementsResult {
                out_movement: StockMovement {
                    id: Uuid::new_v4(),
                    tenant_id,
                    warehouse_id: data.from_warehouse_id,
                    catalog_item_id: data.catalog_item_id,
                    variant_id: data.variant_id,
                    movement_type: MovementType::TransferOut,
                    quantity_delta: -data.quantity,
                    balance_after: 0,
                    reason: data.reason.clone(),
                    reference_type: data.reference_type.clone(),
                    reference_id: data.reference_id,
                    actor_id: data.actor_id,
                    idempotency_key: Some(format!("{}:out", data.idempotency_key)),
                    created_at: now,
                },
                in_movement: StockMovement {
                    id: Uuid::new_v4(),
                    tenant_id,
                    warehouse_id: data.to_warehouse_id,
                    catalog_item_id: data.catalog_item_id,
                    variant_id: data.variant_id,
                    movement_type: MovementType::TransferIn,
                    quantity_delta: data.quantity,
                    balance_after: data.quantity,
                    reason: data.reason,
                    reference_type: data.reference_type,
                    reference_id: data.reference_id,
                    actor_id: data.actor_id,
                    idempotency_key: Some(format!("{}:in", data.idempotency_key)),
                    created_at: now,
                },
            },
            false,
        ))
    }
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListMovementsFilter,
    ) -> Result<(Vec<StockMovement>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn search(&self, _t: Uuid, _c: &Criteria) -> Result<(Vec<StockMovement>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
}

struct DummyReservationRepo;
#[async_trait]
impl ReservationRepository for DummyReservationRepo {
    async fn list(
        &self,
        _t: Uuid,
        _f: &ListReservationsFilter,
    ) -> Result<(Vec<StockReservation>, u64), AppError> {
        Ok((Vec::new(), 0))
    }
    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateReservationData,
    ) -> Result<(StockReservation, bool), AppError> {
        let now = Utc::now();
        Ok((
            StockReservation {
                id: Uuid::new_v4(),
                tenant_id,
                warehouse_id: data.warehouse_id,
                catalog_item_id: data.catalog_item_id,
                variant_id: data.variant_id,
                quantity: data.quantity,
                status: ReservationStatus::Active,
                reference_type: data.reference_type,
                reference_id: data.reference_id,
                idempotency_key: Some(data.idempotency_key),
                expires_at: data.expires_at,
                created_at: now,
                updated_at: now,
            },
            false,
        ))
    }
    async fn commit(
        &self,
        _t: Uuid,
        _id: Uuid,
        _a: Option<Uuid>,
    ) -> Result<StockReservation, AppError> {
        Err(AppError::NotFound("not found".into()))
    }
    async fn release(
        &self,
        _t: Uuid,
        _id: Uuid,
        _a: Option<Uuid>,
        _r: Option<String>,
    ) -> Result<StockReservation, AppError> {
        Err(AppError::NotFound("not found".into()))
    }
    async fn expire_overdue(&self, _t: Uuid) -> Result<ExpireReservationsResult, AppError> {
        Ok(ExpireReservationsResult {
            expired_count: 0,
            released_units: 0,
        })
    }
}

#[test]
fn test_rbac_hierarchy_read_write_manage() {
    let tid = Uuid::new_v4();

    let reader = TenantContext::new(tid).with_scopes(vec!["inventory:read".into()]);
    assert!(has_inventory_read(&reader));
    assert!(!has_inventory_write(&reader));
    assert!(!has_inventory_manage(&reader));
    assert!(require_inventory_read(&reader).is_ok());
    assert!(matches!(
        require_inventory_write(&reader),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        require_inventory_manage(&reader),
        Err(AppError::Forbidden(_))
    ));

    let writer = TenantContext::new(tid).with_scopes(vec!["inventory:write".into()]);
    assert!(has_inventory_read(&writer));
    assert!(has_inventory_write(&writer));
    assert!(!has_inventory_manage(&writer));
    assert!(matches!(
        require_inventory_manage(&writer),
        Err(AppError::Forbidden(_))
    ));

    let manager = TenantContext::new(tid).with_scopes(vec!["inventory:manage".into()]);
    assert!(has_inventory_read(&manager));
    assert!(has_inventory_write(&manager));
    assert!(has_inventory_manage(&manager));

    let admin = TenantContext::new(tid).with_scopes(vec!["tenant:admin".into()]);
    assert!(has_inventory_manage(&admin));
}

#[tokio::test]
async fn test_use_case_validations() {
    let tid = Uuid::new_v4();

    // Warehouse code normalization & validation
    let wh_uc = CreateWarehouseUseCase::new(Arc::new(DummyWarehouseRepo));
    let created = wh_uc
        .execute(
            tid,
            CreateWarehouseCommand {
                name: "  Bodega Central  ".into(),
                code: " bod-01 ".into(),
                is_default: true,
                is_active: true,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .unwrap();
    assert_eq!(created.name, "Bodega Central");
    assert_eq!(created.code, "BOD-01");

    let bad_wh = wh_uc
        .execute(
            tid,
            CreateWarehouseCommand {
                name: "Bad".into(),
                code: "bad code!".into(),
                is_default: false,
                is_active: true,
                metadata: serde_json::json!({}),
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_wh, AppError::UnprocessableEntity { .. }));

    // Batch max 200 items
    let batch_uc = GetStockBatchUseCase::new(Arc::new(DummyStockRepo));
    let too_many: Vec<StockBatchItemQuery> = (0..=MAX_BATCH_STOCK_ITEMS)
        .map(|_| StockBatchItemQuery {
            catalog_item_id: Uuid::new_v4(),
            variant_id: None,
        })
        .collect();
    let err = batch_uc
        .execute(
            tid,
            BatchStockQueryCommand {
                warehouse_id: None,
                items: too_many,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));

    // Negative reorder_point rejected
    let settings_uc = UpdateStockSettingsUseCase::new(Arc::new(DummyStockRepo));
    let err = settings_uc
        .execute(
            tid,
            Uuid::new_v4(),
            UpdateStockSettingsCommand {
                reorder_point: Some(-1),
                allow_backorder: None,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::UnprocessableEntity { .. }));

    // Movement sign conversion (OUT -> negative delta) & disallowed types
    let mov_uc = RecordMovementUseCase::new(Arc::new(DummyMovementRepo));
    let (out_mov, _) = mov_uc
        .execute(
            tid,
            None,
            "idem-out-1",
            RecordMovementCommand {
                warehouse_id: Uuid::new_v4(),
                catalog_item_id: Uuid::new_v4(),
                variant_id: None,
                movement_type: MovementType::Out,
                quantity: 4,
                reason: Some("Sale".into()),
                reference_type: None,
                reference_id: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(out_mov.quantity_delta, -4);

    let bad_type = mov_uc
        .execute(
            tid,
            None,
            "idem-res-1",
            RecordMovementCommand {
                warehouse_id: Uuid::new_v4(),
                catalog_item_id: Uuid::new_v4(),
                variant_id: None,
                movement_type: MovementType::Reserve,
                quantity: 2,
                reason: None,
                reference_type: None,
                reference_id: None,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(bad_type, AppError::UnprocessableEntity { .. }));

    // Transfer to same warehouse rejected
    let wh = Uuid::new_v4();
    let tr_uc = RecordTransferUseCase::new(Arc::new(DummyMovementRepo));
    let same_wh = tr_uc
        .execute(
            tid,
            None,
            "idem-tr-1",
            RecordTransferCommand {
                from_warehouse_id: wh,
                to_warehouse_id: wh,
                catalog_item_id: Uuid::new_v4(),
                variant_id: None,
                quantity: 3,
                reason: None,
                reference_type: None,
                reference_id: None,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(same_wh, AppError::UnprocessableEntity { .. }));

    // Past expires_at on reservation rejected
    let res_uc = CreateReservationUseCase::new(Arc::new(DummyReservationRepo));
    let past_err = res_uc
        .execute(
            tid,
            None,
            "idem-past-1",
            CreateReservationCommand {
                warehouse_id: wh,
                catalog_item_id: Uuid::new_v4(),
                variant_id: None,
                quantity: 1,
                expires_at: Some(Utc::now() - Duration::seconds(5)),
                ttl_seconds: None,
                reference_type: None,
                reference_id: None,
            },
        )
        .await
        .unwrap_err();
    assert!(matches!(past_err, AppError::UnprocessableEntity { .. }));
}
