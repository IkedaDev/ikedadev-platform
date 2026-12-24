pub mod postmark;
pub mod resend;
pub mod smtp;

pub use postmark::PostmarkEmailProvider;
pub use resend::ResendEmailProvider;
pub use smtp::SmtpEmailProvider;

/// Formats an RFC 5322 `From` header value from email and optional display name.
#[must_use]
pub(crate) fn format_from(email: &str, name: Option<&str>) -> String {
    match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(display) => format!("{display} <{email}>"),
        None => email.to_string(),
    }
}

/// Truncates a provider error body to at most `max_chars` Unicode scalar values (UTF-8 safe).
#[must_use]
pub(crate) fn truncate_error_for_log(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let mut chars = trimmed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}...")
    } else {
        prefix
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_error_for_log_is_utf8_safe_on_multibyte_boundaries() {
        // 300+ bytes with multibyte UTF-8 characters ('é', 'ñ', emoji)
        let input = "ñé🚀".repeat(120);
        let truncated = truncate_error_for_log(&input, 300);
        assert!(truncated.ends_with("..."));
        assert_eq!(truncated.chars().count(), 303);
    }
}
