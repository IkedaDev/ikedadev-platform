import { ChevronDown, ChevronRight, Eye, EyeOff, KeyRound, Sparkles, Wand2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { ApiKeyScopeCatalog, OnboardTenantResult, TenantFeatures } from '../../types/api';
import { Button, Checkbox, Input, Select, useToast } from '../../ui';
import { ApiKeyScopeSelector, isScopeAllowedForFeatures } from '../identity/ApiKeyScopeSelector';
import {
  CURRENCY_OPTIONS,
  DEFAULT_BRAND_ACCENT,
  DEFAULT_BRAND_PRIMARY,
  LANGUAGE_OPTIONS,
  MODULE_OPTIONS,
  PLAN_PRESETS,
  TIMEZONE_OPTIONS,
  generateSecurePassword,
  slugifyBusinessName,
  type ExplicitTenantFeatures,
  type FeatureKey,
} from './platformHelpers';

export interface OnboardTenantDrawerProps {
  onDirtyChange: (dirty: boolean) => void;
  onCreated: (result: OnboardTenantResult, suppliedPassword?: string) => void;
  onCancel: () => void;
}

export function OnboardTenantDrawer({
  onDirtyChange,
  onCreated,
  onCancel,
}: OnboardTenantDrawerProps) {
  const { toast } = useToast();

  // Block 1: Business data
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [currency, setCurrency] = useState('CLP');
  const [timezone, setTimezone] = useState('America/Santiago');
  const [language, setLanguage] = useState<'es' | 'en'>('es');

  // Block 2: Modules / Plan
  const [features, setFeatures] = useState<ExplicitTenantFeatures>({
    ...PLAN_PRESETS[2].features,
  });

  // Block 3: Branding
  const [primaryColor, setPrimaryColor] = useState(DEFAULT_BRAND_PRIMARY);
  const [accentColor, setAccentColor] = useState(DEFAULT_BRAND_ACCENT);

  // Block 4: Initial Admin (enabled by default)
  const [createAdmin, setCreateAdmin] = useState(true);
  const [adminFullName, setAdminFullName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState(() => generateSecurePassword(16));
  const [showPassword, setShowPassword] = useState(false);

  // Block 5: Optional M2M API Key (collapsible)
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [createApiKey, setCreateApiKey] = useState(false);
  const [apiKeyName, setApiKeyName] = useState('Integración Principal');
  const [apiKeyScopes, setApiKeyScopes] = useState<string[]>(['content:sections:read']);
  const [scopeCatalog, setScopeCatalog] = useState<ApiKeyScopeCatalog | null>(null);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void bffClient
      .listApiKeyScopes()
      .then((catalog) => {
        if (active) setScopeCatalog(catalog);
      })
      .catch(() => {
        // Fallback catalog built into ApiKeyScopeSelector
      });
    return () => {
      active = false;
    };
  }, []);

  const markDirty = () => onDirtyChange(true);

  const handleNameChange = (value: string) => {
    setName(value);
    markDirty();
    if (!slugTouched) {
      setSlug(slugifyBusinessName(value));
    }
  };

  const toggleFeature = (key: FeatureKey) => {
    setFeatures((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      setApiKeyScopes((curr) => curr.filter((s) => isScopeAllowedForFeatures(s, next)));
      return next;
    });
    markDirty();
  };

  const applyPreset = (presetFeatures: ExplicitTenantFeatures) => {
    const next = { ...presetFeatures };
    setFeatures(next);
    setApiKeyScopes((curr) => curr.filter((s) => isScopeAllowedForFeatures(s, next)));
    markDirty();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedSlug = slug.trim().toLowerCase();
    if (!trimmedName || !trimmedSlug) {
      setFormError('El nombre y el slug del negocio son obligatorios.');
      return;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmedSlug)) {
      setFormError('El slug solo puede contener minúsculas, números y guiones.');
      return;
    }

    if (createAdmin) {
      if (!adminFullName.trim() || !adminEmail.trim()) {
        setFormError('Completa el nombre y correo del administrador inicial.');
        return;
      }
      if (adminPassword.trim().length > 0 && adminPassword.trim().length < 8) {
        setFormError('La contraseña temporal debe tener al menos 8 caracteres.');
        return;
      }
    }

    if (createApiKey) {
      if (!apiKeyName.trim()) {
        setFormError('Indica un nombre para la API Key inicial.');
        return;
      }
      if (apiKeyScopes.length === 0) {
        setFormError('Selecciona al menos un permiso para la API Key inicial.');
        return;
      }
    }

    setSaving(true);
    try {
      const suppliedPassword = createAdmin ? adminPassword.trim() || undefined : undefined;
      const result = await bffClient.onboardPlatformTenant({
        name: trimmedName,
        slug: trimmedSlug,
        locale: { currency, timezone, language },
        branding: {
          displayName: trimmedName,
          primaryColor,
          accentColor,
          themeMode: 'light',
        },
        features,
        initialAdmin: createAdmin
          ? {
              email: adminEmail.trim(),
              fullName: adminFullName.trim(),
              password: suppliedPassword,
            }
          : undefined,
        initialApiKey: createApiKey
          ? {
              name: apiKeyName.trim(),
              scopes: apiKeyScopes,
            }
          : undefined,
      });

      onDirtyChange(false);
      toast.success(`Negocio "${result.tenant.name}" creado correctamente.`);
      onCreated(result, suppliedPassword);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo crear el negocio.';
      setFormError(msg);
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="stack-lg" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      {/* Block 1: Business Data */}
      <section className="platform-form-section">
        <h3 className="platform-section-title">1. Datos del negocio</h3>
        <div className="form-grid-2">
          <Input
            label="Nombre del negocio"
            required
            placeholder="Ej. Clínica Anami"
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
          />
          <Input
            label="Slug (identificador URL)"
            required
            placeholder="clinica-anami"
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase());
              markDirty();
            }}
          />
        </div>
        <div className="form-grid-3">
          <Select
            label="Moneda"
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              markDirty();
            }}
          >
            {CURRENCY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Select
            label="Zona horaria"
            value={timezone}
            onChange={(e) => {
              setTimezone(e.target.value);
              markDirty();
            }}
          >
            {TIMEZONE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Select
            label="Idioma"
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value as 'es' | 'en');
              markDirty();
            }}
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
      </section>

      {/* Block 2: Modules & Plan Presets */}
      <section className="platform-form-section">
        <div className="row-between row-wrap">
          <h3 className="platform-section-title">2. Módulos y plan</h3>
          <div className="platform-preset-bar">
            {PLAN_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="secondary"
                size="sm"
                icon={<Sparkles size={13} />}
                onClick={() => applyPreset(preset.features)}
                title={preset.description}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
        <div className="platform-toggle-grid">
          {MODULE_OPTIONS.map((mod) => (
            <Checkbox
              key={mod.key}
              wrapperClassName="platform-toggle-card"
              checked={features[mod.key]}
              onChange={() => toggleFeature(mod.key)}
            >
              <span className="platform-toggle-meta">
                <span className="platform-toggle-title">{mod.label}</span>
                <span className="text-xs text-muted">{mod.description}</span>
              </span>
            </Checkbox>
          ))}
        </div>
      </section>

      {/* Block 3: Initial Branding */}
      <section className="platform-form-section">
        <h3 className="platform-section-title">3. Branding inicial</h3>
        <div className="form-grid-2">
          <div className="stack-xs">
            <label className="field-label" htmlFor="onboard-primary-color">
              Color primario
            </label>
            <div className="platform-color-row">
              <input
                id="onboard-primary-color"
                type="color"
                className="platform-color-picker"
                value={primaryColor}
                onChange={(e) => {
                  setPrimaryColor(e.target.value);
                  markDirty();
                }}
              />
              <Input
                value={primaryColor}
                onChange={(e) => {
                  setPrimaryColor(e.target.value);
                  markDirty();
                }}
                aria-label="Código hexadecimal de color primario"
              />
            </div>
          </div>

          <div className="stack-xs">
            <label className="field-label" htmlFor="onboard-accent-color">
              Color de acento
            </label>
            <div className="platform-color-row">
              <input
                id="onboard-accent-color"
                type="color"
                className="platform-color-picker"
                value={accentColor}
                onChange={(e) => {
                  setAccentColor(e.target.value);
                  markDirty();
                }}
              />
              <Input
                value={accentColor}
                onChange={(e) => {
                  setAccentColor(e.target.value);
                  markDirty();
                }}
                aria-label="Código hexadecimal de color de acento"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Block 4: Initial Admin */}
      <section className="platform-form-section">
        <Checkbox
          wrapperClassName="platform-section-checkbox"
          checked={createAdmin}
          onChange={(e) => {
            setCreateAdmin(e.target.checked);
            markDirty();
          }}
          label={<span className="platform-section-title">4. Crear primer administrador (recomendado)</span>}
        />

        {createAdmin && (
          <div className="stack-sm">
            <div className="form-grid-2">
              <Input
                label="Nombre completo"
                required
                placeholder="Ej. María González"
                value={adminFullName}
                onChange={(e) => {
                  setAdminFullName(e.target.value);
                  markDirty();
                }}
              />
              <Input
                label="Correo electrónico"
                type="email"
                required
                placeholder="admin@negocio.cl"
                value={adminEmail}
                onChange={(e) => {
                  setAdminEmail(e.target.value);
                  markDirty();
                }}
              />
            </div>

            <div className="stack-xs">
              <div className="input-action-row">
                <Input
                  label="Contraseña temporal"
                  type={showPassword ? 'text' : 'password'}
                  value={adminPassword}
                  onChange={(e) => {
                    setAdminPassword(e.target.value);
                    markDirty();
                  }}
                  hint="El usuario deberá cambiarla al iniciar sesión por primera vez."
                />
                <div className="row-xs platform-pwd-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    title={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<Wand2 size={14} />}
                    onClick={() => {
                      setAdminPassword(generateSecurePassword(16));
                      setShowPassword(true);
                      markDirty();
                    }}
                  >
                    Generar segura
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Block 5: Optional M2M API Key (Collapsible) */}
      <section className="platform-form-section platform-collapsible">
        <button
          type="button"
          className="platform-collapsible-trigger"
          onClick={() => setApiKeyOpen((prev) => !prev)}
          aria-expanded={apiKeyOpen}
        >
          <span className="row-xs">
            {apiKeyOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <KeyRound size={15} />
            <span className="platform-section-title">5. API Key M2M inicial (opcional)</span>
          </span>
          <span className="text-xs text-muted">{createApiKey ? 'Activada' : 'Opcional'}</span>
        </button>

        {apiKeyOpen && (
          <div className="stack-sm">
            <Checkbox
              wrapperClassName="platform-section-checkbox"
              checked={createApiKey}
              onChange={(e) => {
                setCreateApiKey(e.target.checked);
                markDirty();
              }}
              label={<span className="text-sm">Generar API Key M2M junto con el alta</span>}
            />

            {createApiKey && (
              <>
                <Input
                  label="Nombre de la API Key"
                  required
                  value={apiKeyName}
                  onChange={(e) => {
                    setApiKeyName(e.target.value);
                    markDirty();
                  }}
                />
                <ApiKeyScopeSelector
                  catalog={scopeCatalog}
                  selectedScopes={apiKeyScopes}
                  onChange={(next) => {
                    setApiKeyScopes(next);
                    markDirty();
                  }}
                  tenantFeatures={features}
                  disabled={saving}
                />
              </>
            )}
          </div>
        )}
      </section>

      <div className="drawer-footer-actions">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={saving}>
          Crear negocio
        </Button>
      </div>
    </form>
  );
}
