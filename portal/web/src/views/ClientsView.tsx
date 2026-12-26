import {
  Eye,
  Pencil,
  Plus,
  SlidersHorizontal,
  Tag,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { resolveEffectiveFeatures, usePermissions } from '../auth/permissions';
import { Client360Drawer } from '../components/clients/Client360Drawer';
import { ClientDrawerForm } from '../components/clients/ClientDrawerForm';
import { CustomizeClientSchemaDrawer } from '../components/clients/ClientSchemaDrawer';
import {
  formatCustomFieldDisplayValue,
  isPresentMetadataValue,
  resolveTagTone,
} from '../components/clients/clientHelpers';
import { ExcelImportDrawer } from '../components/shared/ExcelImportDrawer';
import { ExportMenuButton } from '../components/shared/ExportMenuButton';
import { useTheme } from '../context/ThemeProvider';
import { downloadSpreadsheet, type ImportFieldDefinition } from '../utils/spreadsheet';
import type {
  AuthUser,
  BffHealth,
  BulkClientInput,
  Client,
  ClientCustomField,
  ClientTag,
  Criteria,
  PaginationMeta,
  TagTone,
} from '../types/api';
import {
  Button,
  DataTable,
  Input,
  Select,
  StatusBadge,
  formatDateTime,
  useDrawer,
  useModal,
  useToast,
  type DataTableColumn,
} from '../ui';

// ============================================================================
// Main View
// ============================================================================

export interface ClientsViewProps {
  user: AuthUser;
  health?: BffHealth | null;
  onScheduleBooking?: (client: Client) => void;
}

export function ClientsView({ user, health, onScheduleBooking }: ClientsViewProps) {
  const { settings } = useTheme();
  const { can, isAdmin } = usePermissions(user);
  const canWrite = can('crm:write');
  const canRead = can('crm:read');
  const effectiveFeatures = resolveEffectiveFeatures(settings.features, health);
  const canExport = effectiveFeatures.crm && canRead;
  const canImport = effectiveFeatures.crm && canWrite;
  const canViewActivity = effectiveFeatures.telemetry && can('telemetry:read');
  const canViewBookings = effectiveFeatures.bookings && can('bookings:read');
  const canScheduleBooking =
    effectiveFeatures.bookings && can('bookings:write') && can('events:write');

  const { openDrawer, closeDrawer } = useDrawer();
  const { confirm } = useModal();
  const { toast } = useToast();

  const [clients, setClients] = useState<Client[]>([]);
  const [customFields, setCustomFields] = useState<ClientCustomField[]>([]);
  const [clientTags, setClientTags] = useState<ClientTag[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dirtyRef = useRef(false);

  const tagToneMap = useMemo(() => {
    const map = new Map<string, TagTone>();
    for (const t of clientTags) {
      map.set(t.name.trim().toLowerCase(), t.tone);
    }
    return map;
  }, [clientTags]);

  const loadSchemaCatalogs = useCallback(async () => {
    const [fieldsRes, tagsRes] = await Promise.allSettled([
      bffClient.listClientCustomFields({ silent: true }),
      bffClient.listClientTags({ silent: true }),
    ]);
    if (fieldsRes.status === 'fulfilled') {
      setCustomFields(fieldsRes.value);
    }
    if (tagsRes.status === 'fulfilled') {
      setClientTags(tagsRes.value);
    }
  }, []);

  useEffect(() => {
    void loadSchemaCatalogs();
  }, [loadSchemaCatalogs]);

  const loadClients = useCallback(
    async (query: string, tagFilter: string, targetPage: number) => {
      setLoading(true);
      setError(null);
      try {
        const trimmed = query.trim();
        const criteria: Criteria = {
          orderBy: [{ field: 'created_at', direction: 'desc' }],
          pagination: { page: targetPage, limit: 10 },
        };

        const andRules: Array<
          { field: string; operator: string; value?: unknown } | Record<string, unknown>
        > = [];
        if (trimmed) {
          andRules.push({
            or: [
              { field: 'full_name', operator: 'contains', value: trimmed },
              { field: 'email', operator: 'contains', value: trimmed },
              { field: 'tax_id', operator: 'contains', value: trimmed },
            ],
          });
        }
        if (tagFilter) {
          andRules.push({ field: 'tags', operator: 'contains', value: tagFilter });
        }

        if (andRules.length > 0) {
          criteria.filter = { and: andRules };
        }

        const res = await bffClient.searchClients(criteria);
        setClients(res.data);
        setPagination(res.pagination);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No pudimos cargar la lista de clientes.');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadClients(searchTerm, selectedTag, page);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchTerm, selectedTag, page, loadClients]);

  const openCustomizeDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Personalizar ficha',
      subtitle:
        'Administra los campos personalizados y el catálogo de etiquetas compartidos por todo tu equipo.',
      size: 'md',
      content: (
        <CustomizeClientSchemaDrawer
          initialFields={customFields}
          initialTags={clientTags}
          onFieldsUpdated={(next) => setCustomFields(next)}
          onTagsUpdated={(next, renamed) => {
            setClientTags(next);
            if (renamed) {
              setSelectedTag('');
              void loadClients(searchTerm, '', page);
            }
          }}
        />
      ),
    });
  }, [openDrawer, customFields, clientTags, loadClients, searchTerm, page]);

  const openClientDrawer = useCallback(
    (client: Client | null) => {
      dirtyRef.current = false;
      openDrawer({
        title: client ? 'Editar cliente' : 'Nuevo cliente',
        subtitle: client ? client.full_name : 'Registra los datos de contacto del cliente.',
        size: 'md',
        hasUnsavedChanges: () => dirtyRef.current,
        content: (
          <ClientDrawerForm
            initialClient={client}
            customFields={customFields}
            clientTags={clientTags}
            isAdmin={isAdmin}
            onDirtyChange={(dirty) => {
              dirtyRef.current = dirty;
            }}
            onCancel={() => closeDrawer(false)}
            onSaved={() => {
              closeDrawer(true);
              void loadClients(searchTerm, selectedTag, page);
            }}
          />
        ),
      });
    },
    [
      openDrawer,
      closeDrawer,
      customFields,
      clientTags,
      isAdmin,
      loadClients,
      searchTerm,
      selectedTag,
      page,
    ],
  );

  const openClientProfile = useCallback(
    (client: Client) => {
      dirtyRef.current = false;
      openDrawer({
        title: 'Ficha del cliente',
        subtitle: client.full_name,
        size: 'md',
        content: (
          <Client360Drawer
            client={client}
            customFields={customFields}
            tagToneMap={tagToneMap}
            showActivity={canViewActivity}
            showBookings={canViewBookings}
            canScheduleBooking={canScheduleBooking}
            effectiveFeatures={effectiveFeatures}
            can={can}
            onEdit={canWrite ? () => openClientDrawer(client) : undefined}
            onScheduleBooking={onScheduleBooking}
          />
        ),
      });
    },
    [
      openDrawer,
      customFields,
      tagToneMap,
      canViewActivity,
      canViewBookings,
      canScheduleBooking,
      effectiveFeatures,
      can,
      canWrite,
      openClientDrawer,
      onScheduleBooking,
    ],
  );

  const handleDelete = useCallback(
    async (client: Client) => {
      if (busyClientId === client.id) return;
      const ok = await confirm({
        title: 'Eliminar cliente',
        message: `¿Estás seguro de eliminar a "${client.full_name}"? Esta acción no se puede deshacer.`,
        variant: 'danger',
        confirmLabel: 'Eliminar',
      });
      if (!ok) return;

      setBusyClientId(client.id);
      try {
        await bffClient.deleteClient(client.id);
        toast.success(`Cliente "${client.full_name}" eliminado.`);
        await loadClients(searchTerm, selectedTag, page);
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'Error eliminando cliente');
        }
      } finally {
        setBusyClientId((prev) => (prev === client.id ? null : prev));
      }
    },
    [busyClientId, confirm, toast, loadClients, searchTerm, selectedTag, page],
  );

  const columns = useMemo<DataTableColumn<Client>[]>(
    () => [
      {
        key: 'full_name',
        header: 'Nombre',
        sortable: true,
        sortValue: (c) => c.full_name,
        render: (c) => (
          <div className="stack-xs">
            <span className="font-semibold">{c.full_name}</span>
            {c.address && <span className="text-xs text-muted">{c.address}</span>}
          </div>
        ),
      },
      {
        key: 'tax_id',
        header: 'RUT / Documento',
        sortable: true,
        sortValue: (c) => c.tax_id ?? '',
        render: (c) => c.tax_id ?? '—',
      },
      {
        key: 'contact',
        header: 'Contacto',
        render: (c) => (
          <div className="stack-xs">
            <span>{c.email ?? '—'}</span>
            {c.phone && <span className="text-xs text-muted">{c.phone}</span>}
          </div>
        ),
      },
      {
        key: 'tags',
        header: 'Etiquetas',
        hideOnMobile: true,
        render: (c) => {
          const tags = c.tags ?? [];
          if (tags.length === 0) {
            return <span className="text-muted">—</span>;
          }
          return (
            <div className="chip-list">
              {tags.map((tag) => (
                <StatusBadge key={tag} label={tag} tone={resolveTagTone(tag, tagToneMap)} />
              ))}
            </div>
          );
        },
      },
      {
        key: 'status',
        header: 'Estado',
        sortable: true,
        sortValue: (c) => (c.is_active ? 'Activo' : 'Inactivo'),
        render: (c) => (
          <StatusBadge
            label={c.is_active ? 'Activo' : 'Inactivo'}
            tone={c.is_active ? 'green' : 'gray'}
          />
        ),
      },
      {
        key: 'actions',
        header: 'Acciones',
        align: 'right',
        render: (c) => (
          <div className="row-end">
            <Button
              variant="ghost"
              size="sm"
              icon={<Eye size={14} />}
              onClick={() => openClientProfile(c)}
              aria-label={`Ver ficha de ${c.full_name}`}
              title="Ver ficha"
            />
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Pencil size={13} />}
                  onClick={() => openClientDrawer(c)}
                  aria-label={`Editar ${c.full_name}`}
                  title="Editar"
                />
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Trash2 size={13} />}
                  onClick={() => handleDelete(c)}
                  disabled={busyClientId === c.id}
                  isLoading={busyClientId === c.id}
                  aria-label={`Eliminar ${c.full_name}`}
                  title="Eliminar"
                />
              </>
            )}
          </div>
        ),
      },
    ],
    [busyClientId, canWrite, tagToneMap, openClientProfile, openClientDrawer, handleDelete],
  );

  const clientImportFields = useMemo<ImportFieldDefinition[]>(() => {
    const base: ImportFieldDefinition[] = [
      {
        key: 'full_name',
        label: 'Nombre completo',
        required: true,
        example: 'Sofía González',
        aliases: ['nombre', 'nombre completo', 'full_name', 'full name', 'name', 'cliente'],
      },
      {
        key: 'email',
        label: 'Correo electrónico',
        example: 'sofia@ejemplo.cl',
        aliases: ['correo', 'email', 'e-mail', 'correo electronico', 'mail'],
      },
      {
        key: 'tax_id',
        label: 'RUT / Tax ID',
        example: '12.345.678-9',
        aliases: ['rut', 'tax_id', 'tax id', 'dni', 'nit', 'cuit', 'identificacion'],
      },
      {
        key: 'phone',
        label: 'Teléfono',
        example: '+56912345678',
        aliases: ['telefono', 'phone', 'celular', 'movil', 'whatsapp'],
      },
      {
        key: 'address',
        label: 'Dirección',
        example: 'Av. Providencia 1234',
        aliases: ['direccion', 'address', 'domicilio'],
      },
      {
        key: 'tags',
        label: 'Etiquetas',
        hint: 'Separadas por coma (deben existir en el catálogo de etiquetas)',
        example: clientTags[0]?.name ?? 'VIP',
        aliases: ['etiquetas', 'tags', 'tag', 'etiqueta'],
      },
      {
        key: 'notes',
        label: 'Notas',
        example: 'Cliente preferencial',
        aliases: ['notas', 'notes', 'observaciones', 'comentarios'],
      },
      {
        key: 'is_active',
        label: 'Activo',
        hint: 'Sí / No (por defecto Sí)',
        example: 'Sí',
        aliases: ['activo', 'is_active', 'estado', 'active'],
      },
    ];

    const dynamicFields: ImportFieldDefinition[] = customFields.map((cf) => ({
      key: `cf:${cf.key}`,
      label: cf.label,
      required: cf.is_required,
      hint:
        cf.field_type === 'select' && cf.options.length > 0
          ? `Opciones: ${cf.options.join(', ')}`
          : cf.field_type === 'date'
            ? 'Formato YYYY-MM-DD'
            : undefined,
      example:
        cf.field_type === 'select'
          ? (cf.options[0] ?? '')
          : cf.field_type === 'boolean'
            ? 'Sí'
            : cf.field_type === 'date'
              ? '2026-01-15'
              : cf.field_type === 'number'
                ? '10'
                : (cf.placeholder ?? ''),
      aliases: [cf.key, cf.label],
    }));

    return [...base, ...dynamicFields];
  }, [customFields, clientTags]);

  const openImportDrawer = useCallback(() => {
    dirtyRef.current = false;
    openDrawer({
      title: 'Importar clientes desde Excel / CSV',
      subtitle: 'Sube una planilla para crear o actualizar clientes en lotes de hasta 200 filas.',
      size: 'lg',
      hasUnsavedChanges: () => dirtyRef.current,
      content: (
        <ExcelImportDrawer<BulkClientInput>
          entityLabel="clientes"
          templateFileName="plantilla-clientes"
          templateSheetName="Clientes"
          fields={clientImportFields}
          duplicateKeyHint="Los duplicados se detectan dentro de tu cuenta por Correo electrónico o RUT/Tax ID. Las filas sin correo ni RUT siempre crean un cliente nuevo."
          buildRowPayload={(values, rowNumber) => {
            const fullName = (values.full_name ?? '').trim();
            if (!fullName) {
              return { error: { field: 'full_name', message: 'El nombre completo es obligatorio.' } };
            }

            const email = (values.email ?? '').trim() || null;
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
              return { error: { field: 'email', message: `Correo inválido: ${email}` } };
            }

            const rawActive = (values.is_active ?? '').trim().toLowerCase();
            let isActive: boolean | undefined;
            if (rawActive) {
              if (['si', 'sí', 'true', '1', 'activo', 'yes'].includes(rawActive)) {
                isActive = true;
              } else if (['no', 'false', '0', 'inactivo'].includes(rawActive)) {
                isActive = false;
              } else {
                return {
                  error: { field: 'is_active', message: 'Estado Activo debe ser Sí o No.' },
                };
              }
            }

            const rawTags = (values.tags ?? '').trim();
            const tags = rawTags
              ? rawTags
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined;

            const cfObj: Record<string, unknown> = {};
            for (const cf of customFields) {
              const rawVal = (values[`cf:${cf.key}`] ?? '').trim();
              if (!rawVal) continue;
              cfObj[cf.key] = rawVal;
            }

            return {
              payload: {
                row_number: rowNumber,
                full_name: fullName,
                email,
                tax_id: (values.tax_id ?? '').trim() || null,
                phone: (values.phone ?? '').trim() || null,
                address: (values.address ?? '').trim() || null,
                notes: (values.notes ?? '').trim() || null,
                is_active: isActive,
                tags,
                custom_fields: Object.keys(cfObj).length > 0 ? cfObj : undefined,
              },
            };
          }}
          submitChunk={(chunk, duplicateMode) =>
            bffClient.bulkImportClients({ duplicate_mode: duplicateMode, items: chunk })
          }
          onDirtyChange={(dirty) => {
            dirtyRef.current = dirty;
          }}
          onCompleted={() => {
            void loadClients(searchTerm, selectedTag, 1);
          }}
          onClose={() => closeDrawer(true)}
        />
      ),
    });
  }, [openDrawer, closeDrawer, clientImportFields, customFields, loadClients, searchTerm, selectedTag]);

  const handleExportClients = useCallback(
    async (format: 'xlsx' | 'csv') => {
      if (exporting) return;
      setExporting(true);
      try {
        const res = await bffClient.exportClients({
          search: searchTerm,
          tag: selectedTag,
        });
        const headers = [
          'Nombre completo',
          'Correo electrónico',
          'RUT / Tax ID',
          'Teléfono',
          'Dirección',
          'Etiquetas',
          'Notas',
          'Estado',
          ...customFields.map((cf) => cf.label),
        ];
        const rows = res.data.map((client) => [
          client.full_name,
          client.email ?? '',
          client.tax_id ?? '',
          client.phone ?? '',
          client.address ?? '',
          (client.tags ?? []).join(', '),
          client.notes ?? '',
          client.is_active ? 'Activo' : 'Inactivo',
          ...customFields.map((cf) => {
            const val = client.metadata?.[cf.key];
            if (!isPresentMetadataValue(val)) return '';
            return formatCustomFieldDisplayValue(val, cf);
          }),
        ]);
        const dateStamp = new Date().toISOString().slice(0, 10);
        await downloadSpreadsheet({
          fileName: `clientes-${dateStamp}`,
          format,
          sheetName: 'Clientes',
          headers,
          rows,
        });

        if (res.truncated) {
          toast.warning(
            `Se exportaron los primeros ${res.data.length.toLocaleString('es-CL')} clientes de ${res.total_available.toLocaleString('es-CL')}. Aplica filtros para exportar el resto.`,
            {
              title: `Exportación limitada a ${res.max_rows.toLocaleString('es-CL')} registros`,
            },
          );
        } else {
          toast.success(
            `Se descargaron ${res.data.length.toLocaleString('es-CL')} clientes en formato .${format}.`,
            { title: 'Exportación completada' },
          );
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo completar la exportación.',
          { title: 'Error al exportar clientes' },
        );
      } finally {
        setExporting(false);
      }
    },
    [exporting, searchTerm, selectedTag, customFields, toast],
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Clientes</h1>
          <p className="page-subtitle">
            {canViewActivity
              ? 'Administra tu cartera de clientes, datos de contacto e historial de actividad.'
              : 'Administra tu cartera de clientes y sus datos de contacto.'}
          </p>
        </div>
        {(isAdmin || canWrite || canExport) && (
          <div className="page-actions row-wrap">
            {canExport && (
              <ExportMenuButton onExport={handleExportClients} isLoading={exporting} />
            )}
            {canImport && (
              <Button
                variant="secondary"
                icon={<Upload size={15} />}
                onClick={openImportDrawer}
              >
                Importar
              </Button>
            )}
            {isAdmin && (
              <Button
                variant="secondary"
                icon={<SlidersHorizontal size={15} />}
                onClick={openCustomizeDrawer}
              >
                Personalizar ficha
              </Button>
            )}
            {canWrite && (
              <Button
                variant="primary"
                icon={<Plus size={15} />}
                onClick={() => openClientDrawer(null)}
              >
                Nuevo cliente
              </Button>
            )}
          </div>
        )}
      </div>

      {clientTags.length > 0 && (
        <div className="client-tag-filter-bar" role="group" aria-label="Filtrar por etiqueta">
          <span className="text-xs font-semibold text-muted">Etiqueta:</span>
          <div className="filter-pills">
            <button
              type="button"
              className={`pill-btn ${selectedTag === '' ? 'active' : ''}`}
              onClick={() => {
                setSelectedTag('');
                setPage(1);
              }}
            >
              Todas
            </button>
            {clientTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className={`pill-btn ${selectedTag === tag.name ? 'active' : ''}`}
                onClick={() => {
                  setSelectedTag(tag.name);
                  setPage(1);
                }}
              >
                {tag.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{error}</div>
        </div>
      )}

      <DataTable<Client>
        columns={columns}
        data={clients}
        rowKey={(c) => c.id}
        isLoading={loading}
        searchValue={searchTerm}
        onSearchChange={(val) => {
          setSearchTerm(val);
          setPage(1);
        }}
        searchPlaceholder="Buscar por nombre, correo o RUT..."
        page={pagination?.page ?? page}
        totalPages={pagination?.total_pages ?? 1}
        total={pagination?.total_items}
        onPageChange={setPage}
        emptyTitle="No se encontraron clientes"
        emptyDescription={
          selectedTag
            ? `No hay clientes con la etiqueta "${selectedTag}".`
            : canWrite
              ? 'Prueba con otro término de búsqueda o agrega tu primer cliente.'
              : 'No hay clientes registrados que coincidan con tu búsqueda.'
        }
        emptyIcon={<Users size={22} />}
        emptyAction={
          selectedTag ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSelectedTag('');
                setPage(1);
              }}
            >
              Limpiar filtro
            </Button>
          ) : canWrite ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => openClientDrawer(null)}
            >
              Nuevo cliente
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
