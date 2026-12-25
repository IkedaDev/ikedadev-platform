import { AlertTriangle, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { Calendar, CatalogItem, Client } from '../../types/api';
import {
  Button,
  Checkbox,
  Input,
  SearchableSelect,
  Select,
  formatMoney,
  useToast,
  type SearchableOption,
} from '../../ui';
import {
  ITEM_TYPE_SHORT,
  clientToOption,
  toLocalDateTimeInputValue,
  type CatalogTypeFilter,
} from './bookingViewHelpers';

export interface BookingDrawerFormProps {
  calendars: Calendar[];
  clients: Client[];
  catalogItems: CatalogItem[];
  defaultCalendarId: string;
  defaultStartsAtLocal: string;
  defaultCurrency: string;
  defaultClient?: Client | null;
  canBookPast: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}

export function BookingDrawerForm({
  calendars,
  clients,
  catalogItems,
  defaultCalendarId,
  defaultStartsAtLocal,
  defaultCurrency,
  defaultClient,
  canBookPast,
  onDirtyChange,
  onSaved,
  onCancel,
}: BookingDrawerFormProps) {
  const { toast } = useToast();
  const [calendarId, setCalendarId] = useState(defaultCalendarId || calendars[0]?.id || '');
  const [clientId, setClientId] = useState(defaultClient?.id ?? '');
  const [selectedClientOption, setSelectedClientOption] = useState<SearchableOption | null>(
    defaultClient ? clientToOption(defaultClient) : null,
  );
  const [clientQuery, setClientQuery] = useState('');
  const [remoteClients, setRemoteClients] = useState<Client[] | null>(null);
  const [searchingClients, setSearchingClients] = useState(false);

  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [itemTypeFilter, setItemTypeFilter] = useState<CatalogTypeFilter>('ALL');

  const [startsAtLocal, setStartsAtLocal] = useState(defaultStartsAtLocal);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictAlert, setConflictAlert] = useState<string | null>(null);

  // Debounced remote client search so tenants with >100 clients can find any client cleanly
  useEffect(() => {
    const trimmed = clientQuery.trim();
    if (!trimmed) {
      setRemoteClients(null);
      setSearchingClients(false);
      return;
    }

    let cancelled = false;
    setSearchingClients(true);
    const timer = setTimeout(() => {
      bffClient
        .searchClients({
          filter: {
            or: [
              { field: 'full_name', operator: 'contains', value: trimmed },
              { field: 'tax_id', operator: 'contains', value: trimmed },
              { field: 'email', operator: 'contains', value: trimmed },
            ],
          },
          orderBy: [{ field: 'full_name', direction: 'asc' }],
          pagination: { page: 1, limit: 25 },
        })
        .then((res) => {
          if (!cancelled) setRemoteClients(res.data);
        })
        .catch(() => {
          if (!cancelled) setRemoteClients(null);
        })
        .finally(() => {
          if (!cancelled) setSearchingClients(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clientQuery]);

  const clientOptions = useMemo<SearchableOption[]>(() => {
    const q = clientQuery.trim().toLowerCase();
    const source =
      q && remoteClients !== null
        ? remoteClients
        : q
          ? clients.filter(
              (c) =>
                c.full_name.toLowerCase().includes(q) ||
                (c.tax_id?.toLowerCase().includes(q) ?? false) ||
                (c.email?.toLowerCase().includes(q) ?? false),
            )
          : clients;
    return source.map(clientToOption);
  }, [clientQuery, remoteClients, clients]);

  const catalogItemMap = useMemo(
    () => new Map<string, CatalogItem>(catalogItems.map((i) => [i.id, i])),
    [catalogItems],
  );

  const selectedItems = useMemo(
    () =>
      selectedItemIds
        .map((id) => catalogItemMap.get(id))
        .filter((i): i is CatalogItem => Boolean(i)),
    [selectedItemIds, catalogItemMap],
  );

  const filteredCatalogItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return catalogItems.filter((item) => {
      if (itemTypeFilter !== 'ALL' && item.item_type !== itemTypeFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.sku?.toLowerCase().includes(q) ?? false) ||
        (item.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [catalogItems, itemSearch, itemTypeFilter]);

  const toggleItem = (id: string) => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
    onDirtyChange(true);
  };

  const previewSummary = useMemo(() => {
    const totalPrice = selectedItems.reduce((sum, i) => sum + i.base_price, 0);
    const totalDuration = selectedItems.reduce(
      (sum, i) => sum + (i.item_type === 'SERVICE' ? (i.duration_minutes ?? 0) : 0),
      0,
    );
    const currency = selectedItems[0]?.currency ?? defaultCurrency ?? 'CLP';
    return {
      count: selectedItems.length,
      totalPrice,
      totalDuration: totalDuration || 30,
      currency,
    };
  }, [selectedItems, defaultCurrency]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setConflictAlert(null);

    if (!calendarId || !clientId || selectedItemIds.length === 0 || !startsAtLocal) {
      setFormError('Selecciona calendario, cliente, al menos un servicio y la fecha/hora.');
      return;
    }

    const parsedStart = new Date(startsAtLocal);
    if (Number.isNaN(parsedStart.getTime())) {
      setFormError('La fecha y hora de inicio no es válida.');
      return;
    }
    const PAST_TOLERANCE_MS = 5 * 60 * 1000;
    if (!canBookPast && parsedStart.getTime() < Date.now() - PAST_TOLERANCE_MS) {
      setFormError('No puedes agendar reservas en un horario anterior a la hora actual.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await bffClient.createBooking({
        calendarId,
        clientId,
        catalogItemIds: selectedItemIds,
        startsAt: new Date(startsAtLocal).toISOString(),
        notes: notes.trim() || undefined,
      });

      toast.success(
        `Reserva ${created.booking_code} creada (${formatMoney(created.total_price, created.currency)}).`,
      );
      onDirtyChange(false);
      onSaved();
    } catch (err) {
      if (err instanceof BffApiError && err.status === 409) {
        setConflictAlert('Horario no disponible: ya existe una reserva en ese horario.');
      } else {
        const msg = err instanceof Error ? err.message : 'No pudimos crear la reserva.';
        setFormError(msg);
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(msg);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      {formError && (
        <div className="alert-banner alert-banner-danger" role="alert">
          <div className="alert-banner-body">{formError}</div>
        </div>
      )}

      {conflictAlert && (
        <div className="alert-banner alert-banner-warning" role="alert">
          <AlertTriangle size={17} />
          <div className="alert-banner-body stack-xs">
            <strong>Horario no disponible</strong>
            <span>{conflictAlert}</span>
          </div>
        </div>
      )}

      <Select
        label="Calendario"
        required
        value={calendarId}
        onChange={(e) => {
          setCalendarId(e.target.value);
          onDirtyChange(true);
        }}
      >
        <option value="">Selecciona un calendario...</option>
        {calendars.map((cal) => (
          <option key={cal.id} value={cal.id}>
            {cal.name}
          </option>
        ))}
      </Select>

      <SearchableSelect
        label="Cliente"
        required
        value={clientId}
        selectedOption={selectedClientOption}
        options={clientOptions}
        isLoading={searchingClients}
        placeholder="Selecciona o busca un cliente..."
        searchPlaceholder="Buscar por nombre, RUT o correo..."
        emptyMessage="No se encontraron clientes."
        onSearchChange={setClientQuery}
        onChange={(nextId, opt) => {
          setClientId(nextId);
          setSelectedClientOption(opt);
          onDirtyChange(true);
        }}
      />

      <div className="field">
        <div className="row-between row-wrap">
          <span className="field-label">
            Servicios o productos <span className="field-required">*</span>
          </span>
          {selectedItems.length > 0 && (
            <span className="text-xs font-semibold text-muted">
              {selectedItems.length} seleccionado(s)
            </span>
          )}
        </div>

        {selectedItems.length > 0 && (
          <div className="booking-selected-chips">
            {selectedItems.map((item) => (
              <span key={item.id} className="booking-selected-chip">
                <span>{item.name}</span>
                <button
                  type="button"
                  className="booking-selected-chip-remove"
                  onClick={() => toggleItem(item.id)}
                  aria-label={`Quitar ${item.name}`}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="booking-catalog-picker">
          <div className="booking-catalog-controls">
            <Input
              icon={<Search size={14} />}
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Buscar servicio o producto por nombre o SKU..."
              aria-label="Buscar servicio o producto"
            />
            <div className="filter-pills">
              {(
                [
                  { id: 'ALL', label: 'Todos' },
                  { id: 'SERVICE', label: 'Servicios' },
                  { id: 'PRODUCT', label: 'Productos' },
                  { id: 'BUNDLE', label: 'Paquetes' },
                ] as Array<{ id: CatalogTypeFilter; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`pill-btn ${itemTypeFilter === opt.id ? 'active' : ''}`}
                  onClick={() => setItemTypeFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="booking-catalog-list">
            {catalogItems.length === 0 ? (
              <span className="text-sm text-muted">No hay servicios activos en el catálogo.</span>
            ) : filteredCatalogItems.length === 0 ? (
              <span className="text-sm text-muted">
                No hay ítems que coincidan con tu búsqueda.
              </span>
            ) : (
              filteredCatalogItems.map((item) => {
                const checked = selectedItemIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    className={`row-between booking-catalog-row ${checked ? 'is-checked' : ''}`}
                  >
                    <Checkbox
                      wrapperClassName="min-w-0 flex-1"
                      checked={checked}
                      onChange={() => toggleItem(item.id)}
                    >
                      <span className="booking-catalog-row-text">
                        <strong>{item.name}</strong>{' '}
                        <span className="text-xs text-muted">
                          ({ITEM_TYPE_SHORT[item.item_type] ?? item.item_type}
                          {item.item_type === 'SERVICE' ? ` · ${item.duration_minutes} min` : ''}
                          {item.sku ? ` · ${item.sku}` : ''})
                        </span>
                      </span>
                    </Checkbox>
                    <span className="text-xs font-semibold booking-catalog-row-price">
                      {formatMoney(item.base_price, item.currency)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <Input
        label="Fecha y hora de inicio"
        required
        type="datetime-local"
        min={!canBookPast ? toLocalDateTimeInputValue(new Date().toISOString()) : undefined}
        value={startsAtLocal}
        onChange={(e) => {
          setStartsAtLocal(e.target.value);
          onDirtyChange(true);
        }}
      />

      <Input
        label="Notas"
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          onDirtyChange(true);
        }}
        placeholder="Ej: Cliente solicita confirmación previa"
      />

      {previewSummary.count > 0 && (
        <div className="alert-banner alert-banner-info">
          <div className="alert-banner-body row-between">
            <span>
              <strong>{previewSummary.count} ítem(s)</strong> · Duración estimada:{' '}
              <strong>{previewSummary.totalDuration} min</strong>
            </span>
            <strong className="font-bold">
              {formatMoney(previewSummary.totalPrice, previewSummary.currency)}
            </strong>
          </div>
        </div>
      )}

      <div className="row-end">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={submitting}>
          Cancelar
        </Button>
        <Button
          variant="primary"
          type="submit"
          isLoading={submitting}
          disabled={selectedItemIds.length === 0 || !calendarId || !clientId}
        >
          Confirmar reserva
        </Button>
      </div>
    </form>
  );
}
