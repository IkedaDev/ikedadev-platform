use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ikeda_core::error::AppError;
use jsonwebtoken::jwk::{
    AlgorithmParameters, CommonParameters, Jwk, JwkSet, KeyAlgorithm, PublicKeyUse,
    RSAKeyParameters, RSAKeyType,
};
use jsonwebtoken::EncodingKey;
use rsa::{
    pkcs1::{DecodeRsaPrivateKey, DecodeRsaPublicKey},
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, LineEnding},
    traits::PublicKeyParts,
    RsaPrivateKey, RsaPublicKey,
};
use std::path::Path;

/// Configuration for loading RS256 signing and verification keys (with zero-downtime `kid` rotation).
#[derive(Debug, Clone)]
pub struct KeyRingConfig {
    pub primary_kid: String,
    pub private_key_pem: Option<String>,
    pub private_key_file: Option<String>,
    pub previous_kid: Option<String>,
    pub previous_public_key_pem: Option<String>,
    pub previous_public_key_file: Option<String>,
    /// Allows generating an ephemeral in-memory 2048-bit RSA keypair in non-production environments.
    pub allow_dev_ephemeral_key: bool,
    /// Runtime environment name (`production` / `prod` forbids ephemeral keys).
    pub app_env: String,
}

impl Default for KeyRingConfig {
    fn default() -> Self {
        Self {
            primary_kid: "ikeda-key-1".to_string(),
            private_key_pem: None,
            private_key_file: None,
            previous_kid: None,
            previous_public_key_pem: None,
            previous_public_key_file: None,
            allow_dev_ephemeral_key: false,
            app_env: "development".to_string(),
        }
    }
}

impl KeyRingConfig {
    /// Loads `KeyRingConfig` from environment variables.
    #[must_use]
    pub fn from_env() -> Self {
        let primary_kid = std::env::var("JWT_KEY_ID")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "ikeda-key-1".to_string());
        let private_key_pem = std::env::var("JWT_PRIVATE_KEY_PEM")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.replace("\\n", "\n"));
        let private_key_file = std::env::var("JWT_PRIVATE_KEY_FILE")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let previous_kid = std::env::var("JWT_PREVIOUS_KEY_ID")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let previous_public_key_pem = std::env::var("JWT_PREVIOUS_PUBLIC_KEY_PEM")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.replace("\\n", "\n"));
        let previous_public_key_file = std::env::var("JWT_PREVIOUS_PUBLIC_KEY_FILE")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let allow_dev_ephemeral_key = std::env::var("JWT_DEV_EPHEMERAL_KEY")
            .ok()
            .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
        let app_env = std::env::var("APP_ENV")
            .or_else(|_| std::env::var("NODE_ENV"))
            .unwrap_or_else(|_| "development".to_string());

        Self {
            primary_kid,
            private_key_pem,
            private_key_file,
            previous_kid,
            previous_public_key_pem,
            previous_public_key_file,
            allow_dev_ephemeral_key,
            app_env,
        }
    }
}

/// Holds the active RS256 signing key and public JWKS set (active + optional previous key).
#[derive(Clone)]
pub struct RsaKeyRing {
    primary_kid: String,
    encoding_key: EncodingKey,
    jwk_set: JwkSet,
}

impl RsaKeyRing {
    /// Builds an `RsaKeyRing` from configuration (PEM string, PEM file, or dev ephemeral key).
    pub fn from_config(cfg: &KeyRingConfig) -> Result<Self, AppError> {
        let is_prod = cfg.app_env.eq_ignore_ascii_case("production")
            || cfg.app_env.eq_ignore_ascii_case("prod");

        let pem_opt = match (&cfg.private_key_pem, &cfg.private_key_file) {
            (Some(pem), _) => Some(pem.clone()),
            (None, Some(path)) => Some(read_pem_file(path)?),
            (None, None) => None,
        };

        let (primary_pem, primary_pub) = if let Some(pem) = pem_opt {
            let private_key = parse_rsa_private_key(&pem)?;
            let public_key = RsaPublicKey::from(&private_key);
            (pem, public_key)
        } else if cfg.allow_dev_ephemeral_key && !is_prod {
            tracing::warn!(
                kid = %cfg.primary_kid,
                "JWT_PRIVATE_KEY_PEM/FILE not configured and JWT_DEV_EPHEMERAL_KEY=true; generating ephemeral 2048-bit RSA keypair (NEVER use in production)."
            );
            let mut rng = rand::thread_rng();
            let private_key = RsaPrivateKey::new(&mut rng, 2048).map_err(|e| {
                AppError::InternalServerError(format!("Failed to generate ephemeral RSA key: {e}"))
            })?;
            let public_key = RsaPublicKey::from(&private_key);
            let pem = private_key
                .to_pkcs8_pem(LineEnding::LF)
                .map_err(|e| {
                    AppError::InternalServerError(format!(
                        "Failed to encode ephemeral RSA key: {e}"
                    ))
                })?
                .to_string();
            (pem, public_key)
        } else {
            return Err(AppError::InternalServerError(
                "Missing RS256 signing key: set JWT_PRIVATE_KEY_PEM or JWT_PRIVATE_KEY_FILE (ephemeral keys are disabled in production)".to_string(),
            ));
        };

        let encoding_key = EncodingKey::from_rsa_pem(primary_pem.as_bytes()).map_err(|e| {
            AppError::InternalServerError(format!("Failed to load RS256 encoding key: {e}"))
        })?;

        let mut keys = vec![rsa_public_key_to_jwk(&primary_pub, &cfg.primary_kid)];

        let prev_pem_opt = match (&cfg.previous_public_key_pem, &cfg.previous_public_key_file) {
            (Some(pem), _) => Some(pem.clone()),
            (None, Some(path)) => Some(read_pem_file(path)?),
            (None, None) => None,
        };

        if let Some(prev_pem) = prev_pem_opt {
            let prev_kid = cfg
                .previous_kid
                .clone()
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| {
                    AppError::InternalServerError(
                        "JWT_PREVIOUS_KEY_ID is required when JWT_PREVIOUS_PUBLIC_KEY_PEM/FILE is set".to_string(),
                    )
                })?;
            if prev_kid == cfg.primary_kid {
                return Err(AppError::InternalServerError(
                    "JWT_PREVIOUS_KEY_ID must differ from JWT_KEY_ID for zero-downtime key rotation"
                        .to_string(),
                ));
            }
            let prev_pub = parse_rsa_public_key(&prev_pem)?;
            keys.push(rsa_public_key_to_jwk(&prev_pub, &prev_kid));
        }

        Ok(Self {
            primary_kid: cfg.primary_kid.clone(),
            encoding_key,
            jwk_set: JwkSet { keys },
        })
    }

    /// Generates an ephemeral 2048-bit RSA keypair directly (for tests).
    pub fn generate_ephemeral(kid: impl Into<String>) -> Result<Self, AppError> {
        Self::from_config(&KeyRingConfig {
            primary_kid: kid.into(),
            allow_dev_ephemeral_key: true,
            app_env: "test".to_string(),
            ..Default::default()
        })
    }

    /// Returns the active signing Key ID (`kid`).
    #[must_use]
    pub fn primary_kid(&self) -> &str {
        &self.primary_kid
    }

    /// Returns the `jsonwebtoken` RS256 encoding key.
    #[must_use]
    pub fn encoding_key(&self) -> &EncodingKey {
        &self.encoding_key
    }

    /// Returns the public JWKS set (active key + optional previous key).
    #[must_use]
    pub fn jwk_set(&self) -> JwkSet {
        self.jwk_set.clone()
    }
}

fn read_pem_file(path: &str) -> Result<String, AppError> {
    std::fs::read_to_string(Path::new(path)).map_err(|e| {
        AppError::InternalServerError(format!("Failed to read PEM file '{path}': {e}"))
    })
}

fn parse_rsa_private_key(pem: &str) -> Result<RsaPrivateKey, AppError> {
    let key = RsaPrivateKey::from_pkcs8_pem(pem)
        .or_else(|_| RsaPrivateKey::from_pkcs1_pem(pem))
        .map_err(|e| {
            AppError::InternalServerError(format!(
                "Invalid RSA private key PEM (expected PKCS#8 or PKCS#1): {e}"
            ))
        })?;
    if key.size() * 8 < 2048 {
        return Err(AppError::InternalServerError(format!(
            "RSA private key size ({} bits) is below the minimum required 2048 bits",
            key.size() * 8
        )));
    }
    Ok(key)
}

fn parse_rsa_public_key(pem: &str) -> Result<RsaPublicKey, AppError> {
    let key = RsaPublicKey::from_public_key_pem(pem)
        .or_else(|_| RsaPublicKey::from_pkcs1_pem(pem))
        .map_err(|e| {
            AppError::InternalServerError(format!(
                "Invalid RSA public key PEM (expected SPKI or PKCS#1): {e}"
            ))
        })?;
    if key.size() * 8 < 2048 {
        return Err(AppError::InternalServerError(format!(
            "RSA public key size ({} bits) is below the minimum required 2048 bits",
            key.size() * 8
        )));
    }
    Ok(key)
}

fn rsa_public_key_to_jwk(public_key: &RsaPublicKey, kid: &str) -> Jwk {
    let n = URL_SAFE_NO_PAD.encode(public_key.n().to_bytes_be());
    let e = URL_SAFE_NO_PAD.encode(public_key.e().to_bytes_be());

    Jwk {
        common: CommonParameters {
            public_key_use: Some(PublicKeyUse::Signature),
            key_operations: None,
            key_algorithm: Some(KeyAlgorithm::RS256),
            key_id: Some(kid.to_string()),
            x509_url: None,
            x509_chain: None,
            x509_sha1_fingerprint: None,
            x509_sha256_fingerprint: None,
        },
        algorithm: AlgorithmParameters::RSA(RSAKeyParameters {
            key_type: RSAKeyType::RSA,
            n,
            e,
        }),
    }
}
