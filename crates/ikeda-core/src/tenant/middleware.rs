use super::context::TenantContext;
use super::jwt::JwtValidator;
use super::validator::ApiKeyValidator;
use crate::error::AppError;
use axum::{
    body::Body,
    extract::{FromRef, FromRequestParts, State},
    http::Request,
    middleware::{from_fn_with_state, Next},
    response::Response,
};
use std::sync::Arc;

/// Feature requirement enforced by [`FeatureGuardState`].
#[derive(Debug, Clone, Copy)]
pub enum FeatureRequirement {
    /// Requires a single commercial feature key to be enabled (e.g. `"crm"`).
    Single(&'static str),
    /// Requires at least one of the listed commercial feature keys to be enabled.
    Any(&'static [&'static str]),
}

/// Lightweight state cloned into Axum's feature-enforcement middleware.
///
/// Extracts `Arc<dyn ApiKeyValidator>` and `Option<Arc<dyn JwtValidator>>` from any
/// service `AppState` via `FromRef`, reusing the exact same authentication stack as
/// [`TenantContext`].
#[derive(Clone)]
pub struct FeatureGuardState {
    api_key_validator: Arc<dyn ApiKeyValidator>,
    jwt_validator: Option<Arc<dyn JwtValidator>>,
    requirement: FeatureRequirement,
}

impl FeatureGuardState {
    /// Builds a guard state requiring a single commercial module/feature.
    #[must_use]
    pub fn single<S>(state: &S, feature: &'static str) -> Self
    where
        Arc<dyn ApiKeyValidator>: FromRef<S>,
        Option<Arc<dyn JwtValidator>>: FromRef<S>,
    {
        Self {
            api_key_validator: Arc::<dyn ApiKeyValidator>::from_ref(state),
            jwt_validator: Option::<Arc<dyn JwtValidator>>::from_ref(state),
            requirement: FeatureRequirement::Single(feature),
        }
    }

    /// Builds a guard state requiring at least one of `features` to be enabled.
    #[must_use]
    pub fn any<S>(state: &S, features: &'static [&'static str]) -> Self
    where
        Arc<dyn ApiKeyValidator>: FromRef<S>,
        Option<Arc<dyn JwtValidator>>: FromRef<S>,
    {
        Self {
            api_key_validator: Arc::<dyn ApiKeyValidator>::from_ref(state),
            jwt_validator: Option::<Arc<dyn JwtValidator>>::from_ref(state),
            requirement: FeatureRequirement::Any(features),
        }
    }
}

impl FromRef<FeatureGuardState> for Arc<dyn ApiKeyValidator> {
    fn from_ref(state: &FeatureGuardState) -> Self {
        state.api_key_validator.clone()
    }
}

impl FromRef<FeatureGuardState> for Option<Arc<dyn JwtValidator>> {
    fn from_ref(state: &FeatureGuardState) -> Self {
        state.jwt_validator.clone()
    }
}

/// Axum middleware that resolves [`TenantContext`] once, enforces the required commercial
/// feature(s) (returning `403 MODULE_DISABLED` before any handler or DB transaction runs),
/// and caches the resolved [`TenantContext`] in `req.extensions_mut()` so downstream
/// handler extractors do not re-validate JWT or `X-Api-Key`.
pub async fn enforce_feature_middleware(
    State(guard): State<FeatureGuardState>,
    req: Request<Body>,
    next: Next,
) -> Result<Response, AppError> {
    let (mut parts, body) = req.into_parts();
    let ctx = TenantContext::from_request_parts(&mut parts, &guard).await?;

    match guard.requirement {
        FeatureRequirement::Single(feature) => ctx.require_feature(feature)?,
        FeatureRequirement::Any(features) => ctx.require_any_feature(features)?,
    }

    parts.extensions.insert(ctx);
    let req = Request::from_parts(parts, body);
    Ok(next.run(req).await)
}

/// Returns an Axum middleware layer enforcing that commercial module `feature` is active
type BoxFeatureFuture =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<Response, AppError>> + Send>>;

type FeatureGuardFn = fn(State<FeatureGuardState>, Request<Body>, Next) -> BoxFeatureFuture;

/// Axum middleware layer enforcing a commercial module feature requirement.
pub type FeatureGuardLayer = axum::middleware::FromFnLayer<
    FeatureGuardFn,
    FeatureGuardState,
    (State<FeatureGuardState>, Request<Body>),
>;

fn enforce_feature_boxed(
    state: State<FeatureGuardState>,
    req: Request<Body>,
    next: Next,
) -> BoxFeatureFuture {
    Box::pin(enforce_feature_middleware(state, req, next))
}

/// Returns an Axum middleware layer enforcing that commercial module `feature` is active
/// for the authenticated tenant (`403 MODULE_DISABLED` otherwise).
///
/// Mount on protected `/v1/*` sub-routers while keeping `/health`, `/openapi.json`,
/// `/swagger-ui`, internal signed callbacks (`/v1/internal/qstash/*`), and explicit
/// public routes outside this layer.
pub fn require_feature_layer<S>(state: &S, feature: &'static str) -> FeatureGuardLayer
where
    Arc<dyn ApiKeyValidator>: FromRef<S>,
    Option<Arc<dyn JwtValidator>>: FromRef<S>,
{
    let guard = FeatureGuardState::single(state, feature);
    from_fn_with_state(guard, enforce_feature_boxed as FeatureGuardFn)
}

/// Returns an Axum middleware layer enforcing that at least one of `features` is active
/// for the authenticated tenant (`403 MODULE_DISABLED` otherwise).
pub fn require_any_feature_layer<S>(
    state: &S,
    features: &'static [&'static str],
) -> FeatureGuardLayer
where
    Arc<dyn ApiKeyValidator>: FromRef<S>,
    Option<Arc<dyn JwtValidator>>: FromRef<S>,
{
    let guard = FeatureGuardState::any(state, features);
    from_fn_with_state(guard, enforce_feature_boxed as FeatureGuardFn)
}
