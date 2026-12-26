use serde_json::{Map, Value};

/// Definition of a reserved platform system email template.
///
/// Tenants can customize any system template by saving an active override under
/// the same `key` in `email_templates` (resolved as `Tenant Override -> Platform Default`).
#[derive(Debug, Clone, Copy)]
pub struct SystemEmailTemplateDef {
    pub key: &'static str,
    pub channel: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub required_variables: &'static [&'static str],
    pub optional_variables: &'static [&'static str],
    pub sample_variables: &'static [(&'static str, &'static str)],
    pub default_subject: &'static str,
    pub default_body_html: &'static str,
    pub default_body_text: &'static str,
}

impl SystemEmailTemplateDef {
    /// Builds a JSON object of realistic sample variables for live previews.
    #[must_use]
    pub fn sample_variables_json(&self) -> Value {
        let mut map = Map::new();
        for &(k, v) in self.sample_variables {
            map.insert(k.to_string(), Value::String(v.to_string()));
        }
        Value::Object(map)
    }
}

pub const DEFAULT_EMAIL_CHANNEL: &str = "email";

static SYSTEM_EMAIL_TEMPLATES: &[SystemEmailTemplateDef] = &[
    SystemEmailTemplateDef {
        key: "auth.customer.welcome",
        channel: DEFAULT_EMAIL_CHANNEL,
        name: "Bienvenida de cliente",
        description: "Correo enviado automáticamente cuando un cliente final crea su cuenta.",
        required_variables: &["customer_name", "tenant_name"],
        optional_variables: &["login_url", "support_email"],
        sample_variables: &[
            ("customer_name", "Camila Rojas"),
            ("tenant_name", "Estudio Kropy"),
            ("login_url", "https://mi-negocio.example.com/ingresar"),
            ("support_email", "soporte@mi-negocio.example.com"),
        ],
        default_subject: "¡Bienvenido/a a {{tenant_name}}, {{customer_name}}!",
        default_body_html: "<div>\
            <h2>¡Hola {{customer_name}}!</h2>\
            <p>Gracias por crear tu cuenta en <strong>{{tenant_name}}</strong>. Ya puedes acceder a tu perfil y gestionar tus reservas o pedidos.</p>\
            <p><a href=\"{{login_url}}\">Ingresar a mi cuenta</a></p>\
            <p>Si necesitas ayuda, escríbenos a {{support_email}}.</p>\
            </div>",
        default_body_text: "Hola {{customer_name}},\n\nGracias por crear tu cuenta en {{tenant_name}}. Ya puedes ingresar en: {{login_url}}\n\nSi necesitas ayuda, escríbenos a {{support_email}}.",
    },
    SystemEmailTemplateDef {
        key: "auth.customer.verify_email",
        channel: DEFAULT_EMAIL_CHANNEL,
        name: "Verificación de correo",
        description: "Enlace de confirmación enviado para verificar la dirección de correo de un cliente.",
        required_variables: &["verify_url"],
        optional_variables: &["customer_name", "tenant_name", "expires_in_minutes"],
        sample_variables: &[
            ("customer_name", "Camila Rojas"),
            ("tenant_name", "Estudio Kropy"),
            (
                "verify_url",
                "https://mi-negocio.example.com/verificar?token=ejemplo123",
            ),
            ("expires_in_minutes", "30"),
        ],
        default_subject: "Verifica tu correo electrónico — {{tenant_name}}",
        default_body_html: "<div>\
            <h2>Confirma tu dirección de correo</h2>\
            <p>Hola {{customer_name}},</p>\
            <p>Para activar tu cuenta en <strong>{{tenant_name}}</strong>, haz clic en el siguiente enlace:</p>\
            <p><a href=\"{{verify_url}}\">Verificar mi correo</a></p>\
            <p>Este enlace expirará en {{expires_in_minutes}} minutos. Si no creaste esta cuenta, puedes ignorar este mensaje.</p>\
            </div>",
        default_body_text: "Hola {{customer_name}},\n\nPara verificar tu correo en {{tenant_name}}, abre este enlace (válido por {{expires_in_minutes}} minutos):\n{{verify_url}}\n\nSi no creaste esta cuenta, ignora este mensaje.",
    },
    SystemEmailTemplateDef {
        key: "auth.customer.login_otp",
        channel: DEFAULT_EMAIL_CHANNEL,
        name: "Código de acceso (OTP)",
        description: "Código numérico de un solo uso para iniciar sesión sin contraseña.",
        required_variables: &["otp_code"],
        optional_variables: &["customer_name", "tenant_name", "expires_in_minutes"],
        sample_variables: &[
            ("customer_name", "Camila Rojas"),
            ("tenant_name", "Estudio Kropy"),
            ("otp_code", "482913"),
            ("expires_in_minutes", "10"),
        ],
        default_subject: "Tu código de acceso para {{tenant_name}}: {{otp_code}}",
        default_body_html: "<div>\
            <h2>Código de verificación</h2>\
            <p>Hola {{customer_name}},</p>\
            <p>Usa el siguiente código de un solo uso para ingresar a <strong>{{tenant_name}}</strong>:</p>\
            <p><strong>{{otp_code}}</strong></p>\
            <p>Este código es válido por {{expires_in_minutes}} minutos. No lo compartas con nadie.</p>\
            </div>",
        default_body_text: "Hola {{customer_name}},\n\nTu código de acceso para {{tenant_name}} es: {{otp_code}}\n\nVálido por {{expires_in_minutes}} minutos. No lo compartas con nadie.",
    },
    SystemEmailTemplateDef {
        key: "auth.customer.reset_password",
        channel: DEFAULT_EMAIL_CHANNEL,
        name: "Restablecer contraseña",
        description: "Enlace seguro de un solo uso para que el cliente cree una nueva contraseña.",
        required_variables: &["reset_url"],
        optional_variables: &["customer_name", "tenant_name", "expires_in_minutes"],
        sample_variables: &[
            ("customer_name", "Camila Rojas"),
            ("tenant_name", "Estudio Kropy"),
            (
                "reset_url",
                "https://mi-negocio.example.com/restablecer?token=ejemplo456",
            ),
            ("expires_in_minutes", "45"),
        ],
        default_subject: "Restablece tu contraseña — {{tenant_name}}",
        default_body_html: "<div>\
            <h2>Recuperación de contraseña</h2>\
            <p>Hola {{customer_name}},</p>\
            <p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>{{tenant_name}}</strong>.</p>\
            <p><a href=\"{{reset_url}}\">Restablecer contraseña</a></p>\
            <p>Este enlace es de un solo uso y expirará en {{expires_in_minutes}} minutos. Si no solicitaste este cambio, puedes ignorar este correo.</p>\
            </div>",
        default_body_text: "Hola {{customer_name}},\n\nRecibimos una solicitud para restablecer tu contraseña en {{tenant_name}}.\n\nAbre este enlace (válido por {{expires_in_minutes}} minutos):\n{{reset_url}}\n\nSi no solicitaste este cambio, ignora este correo.",
    },
    SystemEmailTemplateDef {
        key: "billing.receipt",
        channel: DEFAULT_EMAIL_CHANNEL,
        name: "Comprobante de pago",
        description: "Confirmación y resumen de pago enviado al cliente al completarse un cobro.",
        required_variables: &["receipt_number", "amount_formatted", "tenant_name"],
        optional_variables: &["customer_name", "paid_at", "receipt_url"],
        sample_variables: &[
            ("customer_name", "Camila Rojas"),
            ("tenant_name", "Estudio Kropy"),
            ("receipt_number", "FAC-2026-0042"),
            ("amount_formatted", "$29.990 CLP"),
            ("paid_at", "25/12/2026 14:30"),
            (
                "receipt_url",
                "https://mi-negocio.example.com/comprobantes/FAC-2026-0042",
            ),
        ],
        default_subject: "Comprobante de pago {{receipt_number}} — {{tenant_name}}",
        default_body_html: "<div>\
            <h2>Pago confirmado</h2>\
            <p>Hola {{customer_name}},</p>\
            <p>Hemos recibido tu pago en <strong>{{tenant_name}}</strong>.</p>\
            <ul>\
            <li><strong>Comprobante:</strong> {{receipt_number}}</li>\
            <li><strong>Monto pagado:</strong> {{amount_formatted}}</li>\
            <li><strong>Fecha:</strong> {{paid_at}}</li>\
            </ul>\
            <p><a href=\"{{receipt_url}}\">Ver comprobante en línea</a></p>\
            </div>",
        default_body_text: "Hola {{customer_name}},\n\nHemos recibido tu pago en {{tenant_name}}.\n- Comprobante: {{receipt_number}}\n- Monto pagado: {{amount_formatted}}\n- Fecha: {{paid_at}}\n\nVer comprobante: {{receipt_url}}",
    },
];

/// Returns all reserved platform system email templates.
#[must_use]
pub fn system_email_templates() -> &'static [SystemEmailTemplateDef] {
    SYSTEM_EMAIL_TEMPLATES
}

/// Finds a reserved platform system email template by its exact `template_key`.
#[must_use]
pub fn find_system_email_template(key: &str) -> Option<&'static SystemEmailTemplateDef> {
    SYSTEM_EMAIL_TEMPLATES.iter().find(|def| def.key == key)
}
