import type { BookingStatus, ClientCustomField, CustomFieldType, TagTone } from '../../types/api';
import type { StatusTone } from '../../ui';

export const CUSTOM_FIELD_TYPE_OPTIONS: Array<{ value: CustomFieldType; label: string }> = [
  { value: 'text', label: 'Texto' },
  { value: 'number', label: 'Número' },
  { value: 'date', label: 'Fecha' },
  { value: 'boolean', label: 'Sí / No' },
  { value: 'select', label: 'Lista desplegable' },
];

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Texto',
  number: 'Número',
  date: 'Fecha',
  boolean: 'Sí / No',
  select: 'Lista',
};

export const TAG_TONE_OPTIONS: Array<{ value: TagTone; label: string }> = [
  { value: 'gray', label: 'Gris (neutro)' },
  { value: 'blue', label: 'Azul' },
  { value: 'green', label: 'Verde' },
  { value: 'amber', label: 'Ámbar' },
  { value: 'red', label: 'Rojo' },
];

export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: 'Pendiente',
  SCHEDULED: 'Agendada',
  IN_PROGRESS: 'En curso',
  COMPLETED: 'Completada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

export function bookingStatusTone(status: BookingStatus): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'green';
    case 'SCHEDULED':
    case 'IN_PROGRESS':
      return 'blue';
    case 'PENDING':
      return 'amber';
    case 'CANCELLED':
    case 'NO_SHOW':
      return 'red';
  }
}

const EVENT_LABELS: Record<string, string> = {
  'page.viewed': 'Vista visitada',
  'client.created': 'Cliente registrado',
  'client.updated': 'Ficha actualizada',
  'client.deleted': 'Cliente eliminado',
  'booking.created': 'Reserva creada',
  'booking.updated': 'Reserva actualizada',
  'booking.cancelled': 'Reserva cancelada',
  'booking.completed': 'Reserva completada',
  'booking.deleted': 'Reserva eliminada',
};

export function humanEventLabel(name: string): string {
  return (
    EVENT_LABELS[name] ??
    name
      .replace(/[._-]+/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase())
  );
}

export function formatCustomFieldDisplayValue(value: unknown, def?: ClientCustomField): string {
  if (def?.field_type === 'boolean') {
    if (value === true || value === 'true') return 'Sí';
    if (value === false || value === 'false') return 'No';
  }
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

export function toWhatsAppUrl(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return `https://wa.me/${digits}`;
}

export function isPresentMetadataValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

export function resolveTagTone(tagName: string, tagToneMap: Map<string, TagTone>): StatusTone {
  return tagToneMap.get(tagName.trim().toLowerCase()) ?? 'gray';
}

export function buildInitialCustomValues(
  customFields: ClientCustomField[],
  metadata?: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {};
  const meta = metadata ?? {};
  for (const def of customFields) {
    const raw = meta[def.key];
    if (raw === undefined || raw === null) {
      result[def.key] = '';
    } else if (def.field_type === 'boolean') {
      result[def.key] =
        raw === true || raw === 'true'
          ? 'true'
          : raw === false || raw === 'false'
            ? 'false'
            : '';
    } else if (typeof raw === 'object') {
      result[def.key] = JSON.stringify(raw);
    } else {
      result[def.key] = String(raw);
    }
  }
  return result;
}
