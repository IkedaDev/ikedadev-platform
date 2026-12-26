use ammonia::Builder;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Escapes HTML special characters to prevent XSS injection when interpolating
/// untrusted variables into HTML email templates.
#[must_use]
pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Returns `true` if `raw` is a valid placeholder identifier (`[a-zA-Z0-9_.-]+`).
fn is_valid_placeholder_ident(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 100
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// Parses an exact standalone placeholder value like `{{reset_url}}` or `{{ reset_url }}`
/// and returns the canonical `{{reset_url}}` token if valid.
/// Rejects anything with extra text (e.g. `javascript:{{reset_url}}`).
fn parse_standalone_placeholder(attr_value: &str) -> Option<String> {
    let trimmed = attr_value.trim();
    let inner = trimmed.strip_prefix("{{")?.strip_suffix("}}")?.trim();
    if is_valid_placeholder_ident(inner) {
        Some(format!("{{{{{inner}}}}}"))
    } else {
        None
    }
}

/// Protects `href="{{valid_var}}"` (double- or single-quoted) by substituting a unique
/// `https://` sentinel URL prior to `ammonia` sanitization, so `ammonia` does not strip
/// legitimate transactional link placeholders (e.g. `<a href="{{reset_url}}">`).
///
/// Only replaces when the *entire* `href` attribute value is a standalone `{{ident}}`
/// placeholder. Mixed or malicious values like `href="javascript:{{reset_url}}"` are
/// left untouched so `ammonia` strips them.
fn protect_href_placeholders(html: &str, sentinel_host: &str) -> (String, Vec<(String, String)>) {
    let mut out = String::with_capacity(html.len());
    let mut replacements: Vec<(String, String)> = Vec::new();
    let bytes = html.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // Look for ASCII case-insensitive `href` preceded by whitespace or `<`
        if i + 4 <= len
            && bytes[i..i + 4].eq_ignore_ascii_case(b"href")
            && (i == 0
                || bytes[i - 1].is_ascii_whitespace()
                || bytes[i - 1] == b'<'
                || bytes[i - 1] == b'"'
                || bytes[i - 1] == b'\'')
        {
            let mut j = i + 4;
            while j < len && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < len && bytes[j] == b'=' {
                j += 1;
                while j < len && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < len && (bytes[j] == b'"' || bytes[j] == b'\'') {
                    let quote = bytes[j];
                    let val_start = j + 1;
                    if let Some(rel_end) = html[val_start..].find(quote as char) {
                        let val_end = val_start + rel_end;
                        let attr_val = &html[val_start..val_end];
                        if let Some(canonical_placeholder) = parse_standalone_placeholder(attr_val)
                        {
                            let sentinel =
                                format!("https://{sentinel_host}/p{}", replacements.len());
                            out.push_str(&html[i..val_start]);
                            out.push_str(&sentinel);
                            out.push(quote as char);
                            replacements.push((sentinel, canonical_placeholder));
                            i = val_end + 1;
                            continue;
                        }
                    }
                }
            }
        }

        // Advance one UTF-8 character safely
        let Some(ch) = html[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    (out, replacements)
}

/// Sanitizes HTML email templates using `ammonia` with a strict email-safe allowlist.
///
/// - Blocks `<script>`, `<iframe>`, `<object>`, `<embed>`, `<style>`, `on*` event handlers,
///   and `javascript:` / `data:` URLs.
/// - Preserves legitimate standalone placeholder links such as `<a href="{{reset_url}}">`.
#[must_use]
pub fn sanitize_email_html(raw_html: &str) -> String {
    let sentinel_host = format!("tpl-{}.invalid", Uuid::new_v4().simple());
    let (protected, replacements) = protect_href_placeholders(raw_html, &sentinel_host);

    let tags: HashSet<&str> = [
        "p",
        "br",
        "div",
        "span",
        "h1",
        "h2",
        "h3",
        "h4",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "a",
        "ul",
        "ol",
        "li",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "hr",
        "img",
        "blockquote",
        "code",
        "pre",
    ]
    .into_iter()
    .collect();

    let mut tag_attributes: HashMap<&str, HashSet<&str>> = HashMap::new();
    tag_attributes.insert("a", ["href", "title", "target"].into_iter().collect());
    tag_attributes.insert(
        "img",
        ["src", "alt", "title", "width", "height"]
            .into_iter()
            .collect(),
    );
    tag_attributes.insert(
        "table",
        ["width", "align", "cellpadding", "cellspacing", "border"]
            .into_iter()
            .collect(),
    );
    tag_attributes.insert(
        "td",
        ["width", "height", "align", "valign", "colspan", "rowspan"]
            .into_iter()
            .collect(),
    );
    tag_attributes.insert(
        "th",
        ["width", "height", "align", "valign", "colspan", "rowspan"]
            .into_iter()
            .collect(),
    );
    tag_attributes.insert("tr", ["align", "valign"].into_iter().collect());
    tag_attributes.insert("p", ["align"].into_iter().collect());
    tag_attributes.insert("div", ["align"].into_iter().collect());

    let url_schemes: HashSet<&str> = ["http", "https", "mailto"].into_iter().collect();

    let mut cleaned = Builder::empty()
        .tags(tags)
        .tag_attributes(tag_attributes)
        .url_schemes(url_schemes)
        .link_rel(Some("noopener noreferrer"))
        .clean(&protected)
        .to_string();

    for (sentinel, placeholder) in replacements {
        cleaned = cleaned.replace(&sentinel, &placeholder);
    }

    cleaned
}

/// Extracts all `{{variable}}` placeholder names found inside a template string.
#[must_use]
pub fn extract_template_variables(template: &str) -> HashSet<String> {
    let mut vars = HashSet::new();
    let mut rest = template;

    while let Some(start) = rest.find("{{") {
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            break;
        };
        let key = after_open[..end].trim();
        if is_valid_placeholder_ident(key) {
            vars.insert(key.to_string());
        }
        rest = &after_open[end + 2..];
    }

    vars
}

/// Generates a readable plain-text fallback from sanitized HTML when `text_body` is omitted.
#[must_use]
pub fn html_to_plain_text(html: &str) -> String {
    // Insert line breaks for common block/line-break tags before stripping tags
    let with_breaks = html
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("</p>", "\n\n")
        .replace("</div>", "\n")
        .replace("</li>", "\n")
        .replace("</h1>", "\n\n")
        .replace("</h2>", "\n\n")
        .replace("</h3>", "\n\n")
        .replace("</h4>", "\n\n");

    let mut text = String::with_capacity(with_breaks.len());
    let mut in_tag = false;
    for ch in with_breaks.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => text.push(ch),
            _ => {}
        }
    }

    let decoded = text
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");

    // Normalize consecutive blank lines while trimming each line
    let mut lines = Vec::new();
    let mut prev_empty = false;
    for line in decoded.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !prev_empty && !lines.is_empty() {
                lines.push(String::new());
                prev_empty = true;
            }
        } else {
            lines.push(trimmed.to_string());
            prev_empty = false;
        }
    }
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines.join("\n")
}

/// Resolves a dotted variable path (e.g. `tenant.name` or `amount`) from a JSON object.
fn resolve_var(vars: &Value, path: &str) -> Option<String> {
    let mut current = vars;
    for segment in path.split('.') {
        current = current.get(segment)?;
    }
    match current {
        Value::Null => Some(String::new()),
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Array(_) | Value::Object(_) => Some(current.to_string()),
    }
}

/// Interpolates `{{key}}` placeholders inside a template string.
///
/// When `escape_for_html` is `true`, every substituted value is HTML-escaped.
/// Unknown keys are replaced with an empty string so raw `{{...}}` tokens do not leak.
#[must_use]
pub fn render_template(template: &str, vars: &Value, escape_for_html: bool) -> String {
    let mut output = String::with_capacity(template.len());
    let mut rest = template;

    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            output.push_str(&rest[start..]);
            return output;
        };
        let key = after_open[..end].trim();
        if !key.is_empty() {
            if let Some(val) = resolve_var(vars, key) {
                if escape_for_html {
                    output.push_str(&escape_html(&val));
                } else {
                    output.push_str(&val);
                }
            }
        }
        rest = &after_open[end + 2..];
    }

    output.push_str(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn renders_html_with_xss_escaping() {
        let tpl = "<p>Hola {{user.name}}, monto: {{amount}}</p>";
        let vars = json!({
            "user": { "name": "<script>alert(1)</script>" },
            "amount": "$15.000"
        });
        let rendered = render_template(tpl, &vars, true);
        assert_eq!(
            rendered,
            "<p>Hola &lt;script&gt;alert(1)&lt;/script&gt;, monto: $15.000</p>"
        );
    }

    #[test]
    fn renders_plain_text_without_html_escaping() {
        let tpl = "Hola {{name}} & equipo {{missing}}";
        let vars = json!({ "name": "Ana & Luis" });
        let rendered = render_template(tpl, &vars, false);
        assert_eq!(rendered, "Hola Ana & Luis & equipo ");
    }

    #[test]
    fn sanitizes_xss_while_preserving_placeholder_hrefs() {
        let dirty = r#"
            <div>
                <p>Hola {{customer_name}}</p>
                <a href="{{reset_url}}" onclick="alert(1)">Restablecer</a>
                <a href="javascript:alert(1)">Malicioso</a>
                <a href="javascript:{{reset_url}}">Mixto malicioso</a>
                <img src="https://cdn.example.com/logo.png" onerror="alert(2)" alt="Logo">
                <script>alert('xss')</script>
                <iframe src="https://evil.example.com"></iframe>
            </div>
        "#;

        let clean = sanitize_email_html(dirty);
        assert!(
            clean.contains(r#"href="{{reset_url}}""#),
            "Expected placeholder href to be preserved, got: {clean}"
        );
        assert!(!clean.contains("<script"));
        assert!(!clean.contains("<iframe"));
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("onerror"));
        assert!(!clean.contains("javascript:"));
        assert!(clean.contains(r#"src="https://cdn.example.com/logo.png""#));
    }

    #[test]
    fn extracts_template_variables_accurately() {
        let vars = extract_template_variables(
            "Hola {{ customer_name }}, abre <a href=\"{{reset_url}}\">aquí</a> ({{expires_in_minutes}} min)",
        );
        assert!(vars.contains("customer_name"));
        assert!(vars.contains("reset_url"));
        assert!(vars.contains("expires_in_minutes"));
        assert_eq!(vars.len(), 3);
    }

    #[test]
    fn sanitizes_spanish_utf8_and_emojis_at_all_byte_offsets_before_href() {
        // Regression [BUG-02]: slicing `html[i..i+4]` panicked when `i+4` fell inside a multibyte char.
        for pad in ["", "a", "ab", "abc"] {
            let raw = format!(
                r#"<div><p>{pad}Tu código de acceso para {{{{tenant_name}}}} es: <strong>{{{{otp_code}}}}</strong> ¡ÁÉÍÓÚñ¿ 🔐</p><a href="{{{{reset_url}}}}">Restablecer contraseña</a></div>"#
            );
            let clean = sanitize_email_html(&raw);
            assert!(
                clean.contains("código"),
                "Expected UTF-8 Spanish text preserved for pad='{pad}', got: {clean}"
            );
            assert!(
                clean.contains(r#"href="{{reset_url}}""#),
                "Expected placeholder href preserved for pad='{pad}', got: {clean}"
            );
        }
    }
}
