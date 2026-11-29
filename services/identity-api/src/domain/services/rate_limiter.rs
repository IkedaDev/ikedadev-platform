use crate::domain::models::RateLimitDecision;

/// Port for authentication rate limiting (in-memory bounded window by default; Redis-ready).
pub trait AuthRateLimiterPort: Send + Sync {
    /// Checks whether a login attempt from `ip` for `normalized_email` is permitted.
    fn check(&self, ip: &str, normalized_email: &str) -> RateLimitDecision;

    /// Records a failed login attempt for `ip` and `normalized_email`.
    fn record_failure(&self, ip: &str, normalized_email: &str);

    /// Clears email-scoped failure counters after a successful login.
    fn record_success(&self, normalized_email: &str);
}
