use serde_json::Value;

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
}
