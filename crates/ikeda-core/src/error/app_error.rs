use crate::response::ApiResponse;
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use utoipa::ToSchema;

/// Granular detail for field-level validation errors (e.g. 422 Unprocessable Entity).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ValidationErrorDetail {
    /// Name or path of the field that failed validation.
    pub field: String,
    /// Explanation of the validation failure.
    pub message: String,
    /// Optional machine-readable validation code (e.g. "email_invalid", "min_length").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl ValidationErrorDetail {
    /// Creates a new validation error detail.
    pub fn new(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            field: field.into(),
            message: message.into(),
            code: None,
        }
    }

    /// Attaches an error code to the validation detail.
    #[must_use]
    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }
}

/// Centralized application errors mapped directly to HTTP status codes and uniform API responses.
#[derive(Debug, Error)]
pub enum AppError {
    /// 400 Bad Request: Malformed request syntax or invalid input parameters.
    #[error("Bad request: {0}")]
    BadRequest(String),

    /// 401 Unauthorized: Authentication is missing or invalid.
    #[error("Unauthorized: {0}")]
    Unauthorized(String),

    /// 403 Forbidden: Authenticated user lacks necessary permissions.
    #[error("Forbidden: {0}")]
    Forbidden(String),

    /// 403 Forbidden (`MODULE_DISABLED`): Commercial module/feature is disabled for this tenant.
    #[error("Module disabled: {0}")]
    ModuleDisabled(String),

    /// 404 Not Found: The requested resource does not exist.
    #[error("Not found: {0}")]
    NotFound(String),

    /// 409 Conflict: Request conflicts with current resource state (e.g. duplicate key, overlap).
    #[error("Conflict: {0}")]
    Conflict(String),

    /// 409 Conflict with a machine-readable error code and structured details payload.
    #[error("Conflict ({code}): {message}")]
    ConflictWithCode {
        /// Machine-readable conflict error code (e.g. `"OFFER_PRICE_CHANGED"`).
        code: String,
        /// Human-readable message explaining the conflict.
        message: String,
        /// Structured JSON details payload for programmatic client handling.
        details: serde_json::Value,
    },

    /// 413 Payload Too Large: Request body or uploaded object exceeds configured size/quota limits.
    #[error("Payload too large: {0}")]
    PayloadTooLarge(String),

    /// 422 Unprocessable Entity: Syntactically correct but semantically invalid payload.
    #[error("Unprocessable entity: {message}")]
    UnprocessableEntity {
        /// Overview message for the validation failure.
        message: String,
        /// List of specific field-level validation errors.
        errors: Vec<ValidationErrorDetail>,
    },

    /// 429 Too Many Requests: Rate limit exceeded.
    #[error("Too many requests: {0}")]
    TooManyRequests(String),

    /// 500 Internal Server Error: Unexpected server-side failure.
    #[error("Internal server error: {0}")]
    InternalServerError(String),

    /// 500 Internal Server Error wrapping database failures safely without leaking internals.
    #[error("Database error")]
    DatabaseError(String),
}

impl AppError {
    /// Maps the error variant to its corresponding HTTP `StatusCode`.
    #[must_use]
    pub fn status_code(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden(_) | Self::ModuleDisabled(_) => StatusCode::FORBIDDEN,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict(_) | Self::ConflictWithCode { .. } => StatusCode::CONFLICT,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::UnprocessableEntity { .. } => StatusCode::UNPROCESSABLE_ENTITY,
            Self::TooManyRequests(_) => StatusCode::TOO_MANY_REQUESTS,
            Self::InternalServerError(_) | Self::DatabaseError(_) => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
        }
    }

    /// Returns the client-safe error message.
    #[must_use]
    pub fn client_message(&self) -> String {
        match self {
            Self::BadRequest(msg)
            | Self::Unauthorized(msg)
            | Self::Forbidden(msg)
            | Self::ModuleDisabled(msg)
            | Self::NotFound(msg)
            | Self::Conflict(msg)
            | Self::PayloadTooLarge(msg)
            | Self::TooManyRequests(msg) => msg.clone(),
            Self::UnprocessableEntity { message, .. } | Self::ConflictWithCode { message, .. } => {
                message.clone()
            }
            Self::InternalServerError(_) | Self::DatabaseError(_) => {
                "An unexpected internal error occurred. Please try again later.".to_string()
            }
        }
    }

    /// Creates an UnprocessableEntity error from field details.
    pub fn validation(
        message: impl Into<String>,
        errors: impl IntoIterator<Item = ValidationErrorDetail>,
    ) -> Self {
        Self::UnprocessableEntity {
            message: message.into(),
            errors: errors.into_iter().collect(),
        }
    }

    /// Creates a 409 Conflict error with a machine-readable error code and structured details.
    pub fn conflict_with_code(
        code: impl Into<String>,
        message: impl Into<String>,
        details: serde_json::Value,
    ) -> Self {
        Self::ConflictWithCode {
            code: code.into(),
            message: message.into(),
            details,
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = self.status_code();
        let message = self.client_message();

        // Trace server-side errors with high priority, client errors with warn/debug
        match &self {
            Self::InternalServerError(err) => {
                tracing::error!(status = %status, error = %err, "Internal server error occurred");
            }
            Self::DatabaseError(err) => {
                tracing::error!(status = %status, db_error = %err, "Database error occurred");
            }
            Self::UnprocessableEntity { errors, .. } => {
                tracing::warn!(status = %status, ?errors, "Validation failed");
            }
            client_err => {
                tracing::debug!(status = %status, error = %client_err, "Client error returned");
            }
        }

        let body = match self {
            Self::UnprocessableEntity { errors, .. } => {
                let error_payload = match serde_json::to_value(errors) {
                    Ok(val) => val,
                    Err(_) => serde_json::Value::Null,
                };
                ApiResponse::error_with_data(message, error_payload)
            }
            Self::ModuleDisabled(_) => {
                ApiResponse::error_with_code("MODULE_DISABLED", message, serde_json::Value::Null)
            }
            Self::ConflictWithCode { code, details, .. } => {
                ApiResponse::error_with_code(code, message, details)
            }
            _ => ApiResponse::error_with_data(message, serde_json::Value::Null),
        };

        (status, Json(body)).into_response()
    }
}

#[cfg(feature = "sqlx")]
impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        if let sqlx::Error::Database(ref db_err) = err {
            if let Some(code) = db_err.code() {
                if code == "22021" {
                    return Self::BadRequest(
                        "Invalid character encoding or NUL byte in input".to_string(),
                    );
                }
            }
        }
        Self::DatabaseError(err.to_string())
    }
}
