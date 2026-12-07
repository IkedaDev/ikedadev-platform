import { History, Mail, Send, Settings2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import type {
  AuthUser,
  DeliveryStatus,
  EmailDelivery,
  EmailProviderConfig,
  EmailProviderType,
  SmtpTlsMode,
  UpsertEmailProviderConfigPayload,
} from '../types/api';
import {
  Button,
  DataTable,
  Input,
  Select,
  StatusBadge,
  Textarea,
  formatDateTime,
  useModal,
  useToast,
  type DataTableColumn,
  type StatusTone,
} from '../ui';

export interface NotificationsViewProps {
  user: AuthUser;
  mode: 'tenant' | 'platform';
}

type ActiveTab = 'config' | 'send' | 'deliveries';

const PROVIDER_OPTIONS: Array<{ value: EmailProviderType; label: string }> = [
  { value: 'RESEND', label: 'Resend (API HTTP)' },
  { value: 'POSTMARK', label: 'Postmark (API HTTP)' },
  { value: 'SMTP', label: 'SMTP (STARTTLS / TLS)' },
];

const SMTP_TLS_OPTIONS: Array<{ value: SmtpTlsMode; label: string }> = [
  { value: 'STARTTLS', label: 'STARTTLS (Puerto 587 — Recomendado)' },
  { value: 'TLS', label: 'TLS implícito / SMTPS (Puerto 465)' },
  { value: 'NONE', label: 'Sin cifrado (Solo desarrollo local)' },
];

const DELIVERY_STATUS_META: Record<DeliveryStatus, { label: string; tone: StatusTone }> = {
  SENT: { label: 'Enviado', tone: 'emerald' },
  PENDING: { label: 'Pendiente', tone: 'blue' },
  FAILED: { label: 'Error', tone: 'red' },
};

export function NotificationsView({ user, mode }: NotificationsViewProps) {
  const { toast } = useToast();
  const { confirm } = useModal();
  const { can, isPlatformAdmin } = usePermissions(user);

  const isPlatform = mode === 'platform';
  const canEditConfig = isPlatform ? isPlatformAdmin : can('notifications:config:write');
  const canSend = isPlatform ? isPlatformAdmin : can('notifications:send');

  const [tab, setTab] = useState<ActiveTab>('config');
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [config, setConfig] = useState<EmailProviderConfig | null>(null);

  // Provider config form state
  const [provider, setProvider] = useState<EmailProviderType>('RESEND');
  const [fromEmail, setFromEmail] = useState('');
  const [fromName, setFromName] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [serverToken, setServerToken] = useState('');
  const [postmarkStream, setPostmarkStream] = useState('outbound');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpTlsMode, setSmtpTlsMode] = useState<SmtpTlsMode>('STARTTLS');
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [deletingConfig, setDeletingConfig] = useState(false);

  // Test email state
  const [testRecipient, setTestRecipient] = useState(user.email || '');
  const [sendingTest, setSendingTest] = useState(false);

  // Quick send form state
  const [sendTo, setSendTo] = useState('');
  const [sendSubject, setSendSubject] = useState('');
  const [sendBody, setSendBody] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);

  // Deliveries state
  const [deliveries, setDeliveries] = useState<EmailDelivery[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    try {
      const data = isPlatform
        ? await bffClient.getPlatformEmailConfig()
        : await bffClient.getEmailConfig();
      setConfig(data);
      if (data) {
        setProvider(data.provider);
        setFromEmail(data.from_email);
        setFromName(data.from_name ?? '');
        setReplyTo(data.reply_to ?? '');
        setPostmarkStream(data.config_public.postmark_message_stream ?? 'outbound');
        setSmtpHost(data.config_public.smtp_host ?? '');
        setSmtpPort(String(data.config_public.smtp_port ?? 587));
        setSmtpTlsMode(data.config_public.smtp_tls_mode ?? 'STARTTLS');
        setSmtpUsername(data.config_public.smtp_username ?? '');
      }
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la configuración de correo electrónico.',
        );
      }
    } finally {
      setLoadingConfig(false);
    }
  }, [isPlatform, toast]);

  const loadDeliveries = useCallback(async () => {
    setLoadingDeliveries(true);
    try {
      const res = isPlatform
        ? await bffClient.searchPlatformEmailDeliveries({ pagination: { page: 1, limit: 50 } })
        : await bffClient.searchEmailDeliveries({ pagination: { page: 1, limit: 50 } });
      setDeliveries(res.data ?? []);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo cargar el historial de envíos.',
        );
      }
    } finally {
      setLoadingDeliveries(false);
    }
  }, [isPlatform, toast]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (tab === 'deliveries') {
      void loadDeliveries();
    }
  }, [tab, loadDeliveries]);

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEditConfig || savingConfig) return;

    const payload: UpsertEmailProviderConfigPayload = {
      provider,
      from_email: fromEmail.trim(),
      from_name: fromName.trim() || null,
      reply_to: replyTo.trim() || null,
      is_active: true,
    };

    if (provider === 'RESEND') {
      if (apiKey.trim()) payload.api_key = apiKey.trim();
    } else if (provider === 'POSTMARK') {
      payload.postmark_message_stream = postmarkStream.trim() || 'outbound';
      if (serverToken.trim()) payload.server_token = serverToken.trim();
    } else if (provider === 'SMTP') {
      payload.smtp_host = smtpHost.trim();
      payload.smtp_port = Number.parseInt(smtpPort, 10) || 587;
      payload.smtp_tls_mode = smtpTlsMode;
      payload.smtp_username = smtpUsername.trim() || null;
      if (smtpPassword) payload.smtp_password = smtpPassword;
    }

    setSavingConfig(true);
    try {
      const saved = isPlatform
        ? await bffClient.upsertPlatformEmailConfig(payload)
        : await bffClient.upsertEmailConfig(payload);
      setConfig(saved);
      setApiKey('');
      setServerToken('');
      setSmtpPassword('');
      toast.success('Configuración de correo guardada de forma segura.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo guardar la configuración de correo.',
        );
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteConfig = async () => {
    if (!canEditConfig || deletingConfig) return;
    const ok = await confirm({
      title: 'Eliminar configuración de correo',
      message:
        'Se eliminarán las credenciales guardadas en base de datos para este canal. ¿Deseas continuar?',
      variant: 'danger',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setDeletingConfig(true);
    try {
      if (isPlatform) {
        await bffClient.deletePlatformEmailConfig();
      } else {
        await bffClient.deleteEmailConfig();
      }
      setConfig(null);
      setApiKey('');
      setServerToken('');
      setSmtpPassword('');
      toast.success('Configuración eliminada.');
      void loadConfig();
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo eliminar la configuración.');
      }
    } finally {
      setDeletingConfig(false);
    }
  };

  const handleSendTest = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEditConfig || sendingTest || !testRecipient.trim()) return;
    setSendingTest(true);
    try {
      if (isPlatform) {
        await bffClient.sendPlatformTestEmail(testRecipient.trim());
      } else {
        await bffClient.sendTestEmail(testRecipient.trim());
      }
      toast.success(`Correo de prueba enviado a ${testRecipient.trim()}.`);
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo enviar el correo de prueba.',
        );
      }
    } finally {
      setSendingTest(false);
    }
  };

  const handleSendQuickEmail = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSend || sendingEmail) return;
    const recipients = sendTo
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (recipients.length === 0) {
      toast.error('Ingresa al menos un correo destinatario.');
      return;
    }

    setSendingEmail(true);
    try {
      const payload = {
        to: recipients,
        subject: sendSubject.trim(),
        text: sendBody.trim(),
        html: `<div style="font-family:sans-serif;line-height:1.5;color:#0f172a">${sendBody
          .trim()
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('\n', '<br />')}</div>`,
      };
      if (isPlatform) {
        await bffClient.sendPlatformEmail(payload);
      } else {
        await bffClient.sendEmail(payload);
      }
      setSendTo('');
      setSendSubject('');
      setSendBody('');
      toast.success('Correo enviado correctamente.');
    } catch (err) {
      if (!(err instanceof BffApiError && err.notified)) {
        toast.error(err instanceof Error ? err.message : 'No se pudo enviar el correo.');
      }
    } finally {
      setSendingEmail(false);
    }
  };

  const deliveryColumns: DataTableColumn<EmailDelivery>[] = useMemo(
    () => [
      {
        key: 'created_at',
        header: 'Fecha',
        render: (row) => <span className="text-sm">{formatDateTime(row.created_at)}</span>,
      },
      {
        key: 'status',
        header: 'Estado',
        render: (row) => {
          const meta = DELIVERY_STATUS_META[row.status];
          return <StatusBadge label={meta.label} tone={meta.tone} />;
        },
      },
      {
        key: 'to_emails',
        header: 'Destinatarios',
        render: (row) => <span className="text-sm">{row.to_emails.join(', ')}</span>,
      },
      {
        key: 'subject',
        header: 'Asunto',
        render: (row) => (
          <div className="min-w-0">
            <div className="text-sm">{row.subject}</div>
            {row.error_message && (
              <div className="text-xs text-muted">{row.error_message}</div>
            )}
          </div>
        ),
      },
      {
        key: 'provider',
        header: 'Proveedor',
        render: (row) => <StatusBadge label={row.provider} tone="gray" />,
      },
    ],
    [],
  );

  return (
    <div className="stack-lg">
      <div className="page-header row-between row-wrap">
        <div>
          <h1 className="page-title">
            {isPlatform ? 'Notificaciones de Plataforma (Email)' : 'Correo y Notificaciones'}
          </h1>
          <p className="page-subtitle">
            {isPlatform
              ? 'Configura el proveedor de correo saliente para avisos de vencimiento, mora y suspensión hacia los negocios.'
              : 'Configura tu proveedor de correo (Resend, Postmark o SMTP) y gestiona los envíos a tu equipo o clientes.'}
          </p>
        </div>
        {config && (
          <StatusBadge
            label={`${config.provider} · ${config.source === 'environment' ? 'Variables de entorno' : 'Activo'}`}
            tone="emerald"
          />
        )}
      </div>

      <div className="platform-tabs" role="tablist" aria-label="Secciones de notificaciones">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'config'}
          className={`platform-tab-btn ${tab === 'config' ? 'is-active' : ''}`}
          onClick={() => setTab('config')}
        >
          <Settings2 size={14} />
          <span>Proveedor de Correo</span>
        </button>
        {canSend && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'send'}
            className={`platform-tab-btn ${tab === 'send' ? 'is-active' : ''}`}
            onClick={() => setTab('send')}
          >
            <Send size={14} />
            <span>Enviar Aviso</span>
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'deliveries'}
          className={`platform-tab-btn ${tab === 'deliveries' ? 'is-active' : ''}`}
          onClick={() => setTab('deliveries')}
        >
          <History size={14} />
          <span>Historial de Entregas</span>
        </button>
      </div>

      {tab === 'config' && (
        <div className="stack-lg">
          <form className="card stack-md" onSubmit={(e) => void handleSaveConfig(e)}>
            <div className="row-between row-wrap">
              <div>
                <h2 className="card-title">Proveedor de correo saliente</h2>
                <p className="text-sm text-muted">
                  Las credenciales se cifran en reposo (AES-256-GCM) y nunca se exponen tras
                  guardarse.
                </p>
              </div>
              {config?.has_credentials && config.credentials_hint && (
                <StatusBadge label={`Credencial: ${config.credentials_hint}`} tone="blue" />
              )}
            </div>

            <div className="form-grid-2">
              <Select
                label="Proveedor"
                value={provider}
                onChange={(e) => setProvider(e.target.value as EmailProviderType)}
                disabled={!canEditConfig || loadingConfig}
              >
                {PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>

              <Input
                label="Correo remitente (From)"
                type="email"
                required
                placeholder="avisos@tudominio.cl"
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                disabled={!canEditConfig || loadingConfig}
              />

              <Input
                label="Nombre remitente (opcional)"
                placeholder={isPlatform ? 'Kropy Plataforma' : 'Mi Negocio'}
                value={fromName}
                onChange={(e) => setFromName(e.target.value)}
                disabled={!canEditConfig || loadingConfig}
              />

              <Input
                label="Responder a / Reply-To (opcional)"
                type="email"
                placeholder="soporte@tudominio.cl"
                value={replyTo}
                onChange={(e) => setReplyTo(e.target.value)}
                disabled={!canEditConfig || loadingConfig}
              />
            </div>

            {provider === 'RESEND' && (
              <Input
                label={config?.has_credentials ? 'Nueva API Key de Resend (dejar vacío para conservar)' : 'API Key de Resend'}
                type="password"
                placeholder="re_..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                disabled={!canEditConfig || loadingConfig}
              />
            )}

            {provider === 'POSTMARK' && (
              <div className="form-grid-2">
                <Input
                  label={
                    config?.has_credentials
                      ? 'Nuevo Server Token (dejar vacío para conservar)'
                      : 'Postmark Server Token'
                  }
                  type="password"
                  placeholder="pm_..."
                  value={serverToken}
                  onChange={(e) => setServerToken(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
                <Input
                  label="Message Stream"
                  placeholder="outbound"
                  value={postmarkStream}
                  onChange={(e) => setPostmarkStream(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
              </div>
            )}

            {provider === 'SMTP' && (
              <div className="form-grid-2">
                <Input
                  label="Servidor SMTP (Host)"
                  required
                  placeholder="smtp.sendgrid.net"
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
                <Input
                  label="Puerto SMTP"
                  type="number"
                  required
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
                <Select
                  label="Seguridad TLS"
                  value={smtpTlsMode}
                  onChange={(e) => setSmtpTlsMode(e.target.value as SmtpTlsMode)}
                  disabled={!canEditConfig || loadingConfig}
                >
                  {SMTP_TLS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                <Input
                  label="Usuario SMTP (opcional)"
                  value={smtpUsername}
                  onChange={(e) => setSmtpUsername(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
                <Input
                  label={
                    config?.has_credentials
                      ? 'Nueva contraseña SMTP (dejar vacío para conservar)'
                      : 'Contraseña SMTP'
                  }
                  type="password"
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  disabled={!canEditConfig || loadingConfig}
                />
              </div>
            )}

            {canEditConfig && (
              <div className="row-between row-wrap">
                <div>
                  {config && config.source === 'database' && (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      icon={<Trash2 size={14} />}
                      isLoading={deletingConfig}
                      onClick={() => void handleDeleteConfig()}
                    >
                      Eliminar configuración
                    </Button>
                  )}
                </div>
                <Button type="submit" variant="primary" isLoading={savingConfig}>
                  Guardar configuración
                </Button>
              </div>
            )}
          </form>

          {canEditConfig && (
            <form className="card stack-md" onSubmit={(e) => void handleSendTest(e)}>
              <div>
                <h2 className="card-title">Enviar correo de prueba</h2>
                <p className="text-sm text-muted">
                  Verifica que las credenciales y el remitente configurado entreguen correos
                  correctamente.
                </p>
              </div>
              <div className="input-action-row">
                <Input
                  label="Correo destinatario de prueba"
                  type="email"
                  required
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                  placeholder="tu-correo@ejemplo.cl"
                />
                <Button
                  type="submit"
                  variant="secondary"
                  icon={<Mail size={15} />}
                  isLoading={sendingTest}
                >
                  Enviar prueba
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {tab === 'send' && canSend && (
        <form className="card stack-md" onSubmit={(e) => void handleSendQuickEmail(e)}>
          <div>
            <h2 className="card-title">
              {isPlatform ? 'Enviar aviso operativo por correo' : 'Enviar correo electrónico'}
            </h2>
            <p className="text-sm text-muted">
              Puedes ingresar múltiples destinatarios separados por coma.
            </p>
          </div>
          <Input
            label="Destinatarios (Para)"
            required
            placeholder="admin@negocio.cl, contacto@negocio.cl"
            value={sendTo}
            onChange={(e) => setSendTo(e.target.value)}
          />
          <Input
            label="Asunto"
            required
            placeholder="Aviso importante sobre tu cuenta"
            value={sendSubject}
            onChange={(e) => setSendSubject(e.target.value)}
          />
          <Textarea
            label="Mensaje"
            required
            rows={6}
            placeholder="Escribe el contenido del correo..."
            value={sendBody}
            onChange={(e) => setSendBody(e.target.value)}
          />
          <div className="row-end">
            <Button
              type="submit"
              variant="primary"
              icon={<Send size={15} />}
              isLoading={sendingEmail}
            >
              Enviar correo
            </Button>
          </div>
        </form>
      )}

      {tab === 'deliveries' && (
        <DataTable
          columns={deliveryColumns}
          data={deliveries}
          rowKey={(row) => row.id}
          isLoading={loadingDeliveries}
          emptyTitle="Sin entregas registradas"
          emptyDescription="Los correos enviados desde este módulo aparecerán registrados aquí."
          emptyIcon={<Mail size={28} />}
        />
      )}
    </div>
  );
}
