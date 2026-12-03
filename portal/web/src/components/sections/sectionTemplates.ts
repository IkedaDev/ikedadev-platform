import type { SectionFieldDefinition, SectionFieldType } from '../../types/api';

export interface SectionTemplate {
  id: string;
  label: string;
  description: string;
  defaultKey: string;
  defaultTitle: string;
  fields: SectionFieldDefinition[];
}

export const FIELD_TYPE_OPTIONS: Array<{ value: SectionFieldType; label: string }> = [
  { value: 'text', label: 'Texto corto' },
  { value: 'textarea', label: 'Texto largo' },
  { value: 'richtext', label: 'Texto enriquecido (HTML)' },
  { value: 'image', label: 'Imagen (URL / Medios)' },
  { value: 'url', label: 'Enlace (URL)' },
  { value: 'email', label: 'Correo electrónico' },
  { value: 'phone', label: 'Teléfono' },
  { value: 'boolean', label: 'Interruptor (Sí / No)' },
  { value: 'number', label: 'Número' },
  { value: 'repeater', label: 'Lista repetible (Ítems)' },
];

export const SUBFIELD_TYPE_OPTIONS = FIELD_TYPE_OPTIONS.filter((opt) => opt.value !== 'repeater');

export function fieldTypeLabel(type: SectionFieldType): string {
  return FIELD_TYPE_OPTIONS.find((opt) => opt.value === type)?.label ?? type;
}

export function slugifySectionKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

export function slugifyFieldKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

export const SECTION_TEMPLATES: SectionTemplate[] = [
  {
    id: 'blank',
    label: 'En blanco',
    description: 'Empieza desde cero y agrega los campos que necesites.',
    defaultKey: '',
    defaultTitle: '',
    fields: [],
  },
  {
    id: 'hero',
    label: 'Portada / Hero',
    description: 'Encabezado principal con subtítulo, imagen destacada y botón de acción.',
    defaultKey: 'hero',
    defaultTitle: 'Portada principal',
    fields: [
      {
        key: 'headline',
        label: 'Titular principal',
        type: 'text',
        required: true,
        placeholder: 'Ej: Transforma tu negocio hoy',
      },
      {
        key: 'subheadline',
        label: 'Subtítulo',
        type: 'textarea',
        required: false,
        placeholder: 'Describe tu propuesta de valor en una o dos líneas.',
      },
      {
        key: 'hero_image',
        label: 'Imagen de portada',
        type: 'image',
        required: false,
      },
      {
        key: 'cta_label',
        label: 'Texto del botón',
        type: 'text',
        required: false,
        placeholder: 'Ej: Agendar cita',
      },
      {
        key: 'cta_url',
        label: 'URL del botón',
        type: 'url',
        required: false,
        placeholder: 'https://tu-sitio.com/contacto',
      },
    ],
  },
  {
    id: 'about',
    label: 'Sobre Nosotros',
    description: 'Historia de la marca, imagen institucional y equipo o valores.',
    defaultKey: 'nosotros',
    defaultTitle: 'Sobre Nosotros',
    fields: [
      {
        key: 'heading',
        label: 'Título de sección',
        type: 'text',
        required: true,
        placeholder: 'Nuestra historia',
      },
      {
        key: 'story',
        label: 'Descripción enriquecida',
        type: 'richtext',
        required: true,
      },
      {
        key: 'team_photo',
        label: 'Fotografía del equipo',
        type: 'image',
        required: false,
      },
      {
        key: 'highlights',
        label: 'Pilares o valores',
        type: 'repeater',
        required: false,
        fields: [
          { key: 'title', label: 'Título', type: 'text', required: true },
          { key: 'description', label: 'Detalle', type: 'textarea', required: false },
        ],
      },
    ],
  },
  {
    id: 'contact',
    label: 'Contacto y Horarios',
    description: 'Datos de contacto, dirección y horarios de atención.',
    defaultKey: 'contacto',
    defaultTitle: 'Contacto y Horarios',
    fields: [
      {
        key: 'email',
        label: 'Correo de contacto',
        type: 'email',
        required: true,
        placeholder: 'hola@negocio.com',
      },
      {
        key: 'phone',
        label: 'Teléfono / WhatsApp',
        type: 'phone',
        required: false,
        placeholder: '+56 9 1234 5678',
      },
      {
        key: 'address',
        label: 'Dirección física',
        type: 'textarea',
        required: false,
      },
      {
        key: 'schedules',
        label: 'Horarios de atención',
        type: 'repeater',
        required: false,
        fields: [
          {
            key: 'day',
            label: 'Día o rango',
            type: 'text',
            required: true,
            placeholder: 'Lunes a Viernes',
          },
          {
            key: 'hours',
            label: 'Horario',
            type: 'text',
            required: true,
            placeholder: '09:00 - 18:00',
          },
        ],
      },
    ],
  },
  {
    id: 'faq',
    label: 'Preguntas Frecuentes',
    description: 'Lista de preguntas y respuestas editables para el sitio web.',
    defaultKey: 'preguntas-frecuentes',
    defaultTitle: 'Preguntas Frecuentes',
    fields: [
      {
        key: 'intro',
        label: 'Texto introductorio',
        type: 'textarea',
        required: false,
        placeholder: 'Resolvemos las dudas más comunes de nuestros clientes.',
      },
      {
        key: 'items',
        label: 'Preguntas y respuestas',
        type: 'repeater',
        required: true,
        fields: [
          { key: 'question', label: 'Pregunta', type: 'text', required: true },
          { key: 'answer', label: 'Respuesta', type: 'richtext', required: true },
        ],
      },
    ],
  },
];
