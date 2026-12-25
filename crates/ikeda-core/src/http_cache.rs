//! # HTTP Cache / ETag Helpers
//!
//! Deterministic strong ETag generation and RFC 7232 `If-None-Match` validation shared
//! across public/SSG read endpoints (`content-api`, `offers-api`, etc.).

use axum::http::{header, HeaderMap};
use sha2::{Digest, Sha256};

/// Builds a quoted strong ETag (`"<24 hex chars>"`) from an arbitrary cache key string.
#[must_use]
pub fn build_etag(input: &str) -> String {
    let hash = hex::encode(Sha256::digest(input.as_bytes()));
    format!("\"{}\"", &hash[..24])
}

/// Checks whether an `If-None-Match` header value matches `current_etag`
/// (supports `*`, comma-separated ETags, and weak `W/` prefixes per RFC 7232).
#[must_use]
pub fn etag_value_matches(if_none_match: &str, current_etag: &str) -> bool {
    let trimmed = if_none_match.trim();
    if trimmed == "*" {
        return true;
    }
    let normalized_current = current_etag.trim().trim_start_matches("W/");
    trimmed.split(',').any(|candidate| {
        let norm = candidate.trim().trim_start_matches("W/");
        norm == normalized_current
    })
}

/// Checks whether the incoming `If-None-Match` header in `headers` matches `etag_value`.
#[must_use]
pub fn etag_matches(headers: &HeaderMap, etag_value: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| etag_value_matches(v, etag_value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn generates_and_matches_etag() {
        let etag = build_etag("gallery:tenant-1:v2");
        assert!(etag.starts_with('"') && etag.ends_with('"'));
        assert_eq!(etag.len(), 26);

        let mut headers = HeaderMap::new();
        headers.insert(header::IF_NONE_MATCH, HeaderValue::from_str(&etag).unwrap());
        assert!(etag_matches(&headers, &etag));
        assert!(!etag_matches(&headers, "\"different\""));
        assert!(etag_value_matches("*", &etag));
        assert!(etag_value_matches(&format!("\"other\", W/{etag}"), &etag));
    }
}
