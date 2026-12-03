use crate::domain::models::RateLimitDecision;
use crate::domain::services::AuthRateLimiterPort;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const MAX_TRACKED_KEYS: usize = 10_000;

/// Configuration for the in-memory login rate limiter.
#[derive(Debug, Clone, Copy)]
pub struct RateLimiterConfig {
    pub ip_max_attempts: usize,
    pub ip_window: Duration,
    pub email_max_failures: usize,
    pub email_window: Duration,
}

impl Default for RateLimiterConfig {
    fn default() -> Self {
        Self {
            ip_max_attempts: 20,
            ip_window: Duration::from_secs(60),
            email_max_failures: 5,
            email_window: Duration::from_secs(15 * 60),
        }
    }
}

#[derive(Default)]
struct LimiterState {
    ip_hits: HashMap<String, VecDeque<Instant>>,
    email_failures: HashMap<String, VecDeque<Instant>>,
}

/// Bounded in-memory sliding-window rate limiter keyed by client IP and normalized email.
pub struct InMemoryAuthRateLimiter {
    config: RateLimiterConfig,
    state: Mutex<LimiterState>,
}

impl InMemoryAuthRateLimiter {
    /// Creates a new rate limiter with the provided window configuration.
    #[must_use]
    pub fn new(config: RateLimiterConfig) -> Self {
        Self {
            config,
            state: Mutex::new(LimiterState::default()),
        }
    }

    fn prune_queue(queue: &mut VecDeque<Instant>, now: Instant, window: Duration) {
        while let Some(&oldest) = queue.front() {
            if now.duration_since(oldest) >= window {
                queue.pop_front();
            } else {
                break;
            }
        }
    }

    fn evict_if_full(map: &mut HashMap<String, VecDeque<Instant>>, now: Instant, window: Duration) {
        if map.len() < MAX_TRACKED_KEYS {
            return;
        }
        map.retain(|_, q| {
            Self::prune_queue(q, now, window);
            !q.is_empty()
        });
        if map.len() >= MAX_TRACKED_KEYS {
            // Drop the entry with the oldest most-recent activity to preserve strict memory bound
            if let Some(key) = map
                .iter()
                .min_by_key(|(_, q)| q.back().copied().unwrap_or(now))
                .map(|(k, _)| k.clone())
            {
                map.remove(&key);
            }
        }
    }
}

impl Default for InMemoryAuthRateLimiter {
    fn default() -> Self {
        Self::new(RateLimiterConfig::default())
    }
}

impl AuthRateLimiterPort for InMemoryAuthRateLimiter {
    fn check(&self, ip: &str, normalized_email: &str) -> RateLimitDecision {
        let now = Instant::now();
        let Ok(mut guard) = self.state.lock() else {
            return RateLimitDecision::Allowed;
        };

        // 1. Check email-scoped failures
        if !normalized_email.is_empty() {
            if let Some(q) = guard.email_failures.get_mut(normalized_email) {
                Self::prune_queue(q, now, self.config.email_window);
                if q.len() >= self.config.email_max_failures {
                    if let Some(&oldest) = q.front() {
                        let remaining = self
                            .config
                            .email_window
                            .saturating_sub(now.duration_since(oldest));
                        return RateLimitDecision::Limited {
                            retry_after_secs: remaining.as_secs().max(1),
                        };
                    }
                }
            }
        }

        // 2. Check and record IP-scoped attempts
        if !ip.is_empty() {
            Self::evict_if_full(&mut guard.ip_hits, now, self.config.ip_window);
            let q = guard.ip_hits.entry(ip.to_string()).or_default();
            Self::prune_queue(q, now, self.config.ip_window);
            if q.len() >= self.config.ip_max_attempts {
                if let Some(&oldest) = q.front() {
                    let remaining = self
                        .config
                        .ip_window
                        .saturating_sub(now.duration_since(oldest));
                    return RateLimitDecision::Limited {
                        retry_after_secs: remaining.as_secs().max(1),
                    };
                }
            }
            q.push_back(now);
        }

        RateLimitDecision::Allowed
    }

    fn record_failure(&self, _ip: &str, normalized_email: &str) {
        if normalized_email.is_empty() {
            return;
        }
        let now = Instant::now();
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        Self::evict_if_full(&mut guard.email_failures, now, self.config.email_window);
        let q = guard
            .email_failures
            .entry(normalized_email.to_string())
            .or_default();
        Self::prune_queue(q, now, self.config.email_window);
        q.push_back(now);
    }

    fn record_success(&self, normalized_email: &str) {
        if normalized_email.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.state.lock() {
            guard.email_failures.remove(normalized_email);
        }
    }
}
