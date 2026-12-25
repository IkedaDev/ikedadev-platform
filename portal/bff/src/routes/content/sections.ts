import { Hono } from 'hono';
import {
  canPublishSections,
  canReadSections,
  canWriteSections,
  forbiddenResponse,
  isPlatformAdmin,
} from '../../auth/permissions.js';
import { contentClient } from '../../clients/contentClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { getAuthRequestContext as getCtx } from '../../middleware/auth.js';
import type { SectionStatus } from '../../types/platform.js';
import { isValidUuid } from '../../utils/validation.js';
import {
  createSectionSchema,
  importSectionsBlueprintSchema,
  patchSiteSettingsBody,
  putSiteSettingsSchemaBody,
  updateSectionSchema,
  updateSectionStatusSchema,
} from './schemas.js';

export const sectionsRoutes = new Hono();

// ============================================================================
// Site Sections (Dynamic Website Sections)
// ============================================================================

sectionsRoutes.get('/sections', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver las secciones del sitio web.');
  }
  const rawStatus = c.req.query('status')?.trim().toUpperCase();
  if (rawStatus && rawStatus !== 'DRAFT' && rawStatus !== 'PUBLISHED') {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'status debe ser DRAFT o PUBLISHED',
      },
      422,
    );
  }
  const data = await contentClient.listSections(rawStatus as SectionStatus | undefined, ctx);
  return c.json({ success: true, data });
});

sectionsRoutes.get('/sections/export', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede exportar blueprints de secciones.',
    );
  }
  const rawInclude = c.req.query('include_content')?.trim().toLowerCase();
  const includeContent = rawInclude !== 'false' && rawInclude !== '0';
  const blueprint = await contentClient.exportSections(includeContent, ctx);
  return c.json({ success: true, data: blueprint });
});

sectionsRoutes.post('/sections/import', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede importar blueprints de secciones.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = importSectionsBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Blueprint de secciones inválido.',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const schemaVersion = parsed.data.schema_version ?? parsed.data.schemaVersion ?? 1;
  const payload = {
    schema_version: schemaVersion,
    ...(parsed.data.template ? { template: parsed.data.template } : {}),
    mode: parsed.data.mode,
    include_content: parsed.data.include_content,
    overwrite_existing_content: parsed.data.overwrite_existing_content,
    sections: parsed.data.sections,
    ...(parsed.data.settings ? { settings: parsed.data.settings } : {}),
  };

  const result = await contentClient.importSections(payload, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.sections.blueprint_imported',
      resource_type: 'site_section',
      properties: {
        mode: payload.mode,
        template: payload.template ?? null,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: result });
});

sectionsRoutes.get('/sections/by-key/:key', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar secciones del sitio web.');
  }
  const key = c.req.param('key').trim();
  if (!key) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'key es obligatorio' },
      422,
    );
  }
  const data = await contentClient.getSectionByKey(key, ctx);
  return c.json({ success: true, data });
});

sectionsRoutes.get('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para consultar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const data = await contentClient.getSection(id, ctx);
  return c.json({ success: true, data });
});

sectionsRoutes.post('/sections', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para crear secciones del sitio web.');
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = createSectionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de sección inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }
  if (parsed.data.is_structure_locked === true && !isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede bloquear la estructura de una sección.',
    );
  }
  const section = await contentClient.createSection(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.section.created',
      resource_type: 'site_section',
      resource_id: section.id,
      properties: {
        section_key: section.section_key,
        title: section.title,
        is_structure_locked: section.is_structure_locked,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: section }, 201);
});

sectionsRoutes.patch('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canWriteSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para editar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateSectionSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Datos de actualización de sección inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const touchesAdminMetadata =
    parsed.data.section_key !== undefined ||
    parsed.data.title !== undefined ||
    parsed.data.description !== undefined ||
    parsed.data.display_order !== undefined ||
    parsed.data.fields_schema !== undefined ||
    parsed.data.is_structure_locked !== undefined;

  if (touchesAdminMetadata && !canPublishSections(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para modificar la estructura o configuración de una sección.',
    );
  }
  if (parsed.data.is_structure_locked !== undefined && !isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede modificar el bloqueo de estructura.',
    );
  }

  const section = await contentClient.updateSection(id, parsed.data, ctx);
  return c.json({ success: true, data: section });
});

sectionsRoutes.patch('/sections/:id/status', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para publicar o despublicar secciones.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = updateSectionStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Estado de sección inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const section = await contentClient.updateSectionStatus(
    id,
    { status: parsed.data.status },
    ctx,
  );

  telemetryClient.emitAuditEventAsync(
    {
      event_name:
        section.status === 'PUBLISHED'
          ? 'content.section.published'
          : 'content.section.unpublished',
      resource_type: 'site_section',
      resource_id: section.id,
      properties: {
        section_key: section.section_key,
        title: section.title,
        status: section.status,
      },
    },
    ctx,
  );

  return c.json({ success: true, data: section });
});

sectionsRoutes.delete('/sections/:id', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para eliminar secciones del sitio web.');
  }
  const id = c.req.param('id');
  if (!isValidUuid(id)) {
    return c.json(
      { success: false, code: 'VALIDATION_ERROR', message: 'ID de sección inválido' },
      422,
    );
  }
  await contentClient.deleteSection(id, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.section.deleted',
      resource_type: 'site_section',
      resource_id: id,
    },
    ctx,
  );

  return c.json({ success: true });
});

// ============================================================================
// Site Settings (Schema-Driven Template Design Configuration)
// ============================================================================

sectionsRoutes.get('/site-settings', async (c) => {
  const ctx = getCtx(c);
  if (!canReadSections(ctx.roles)) {
    return forbiddenResponse(c, 'No tienes permisos para ver la configuración de diseño del sitio.');
  }
  const data = await contentClient.getSiteSettings(ctx);
  return c.json({ success: true, data });
});

sectionsRoutes.put('/site-settings/schema', async (c) => {
  const ctx = getCtx(c);
  if (!isPlatformAdmin(ctx.roles)) {
    return forbiddenResponse(
      c,
      'Solo un administrador de plataforma puede modificar el esquema de diseño de la plantilla.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = putSiteSettingsSchemaBody.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Esquema de diseño de plantilla inválido',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const data = await contentClient.putSiteSettingsSchema(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.site_settings.schema_updated',
      resource_type: 'site_settings',
      properties: {
        template_id: data.template_id,
        schema_version: data.schema_version,
        fields_count: data.settings_schema.length,
      },
    },
    ctx,
  );

  return c.json({ success: true, data });
});

sectionsRoutes.patch('/site-settings', async (c) => {
  const ctx = getCtx(c);
  if (!canPublishSections(ctx.roles)) {
    return forbiddenResponse(
      c,
      'No tienes permisos para modificar el diseño publicado del sitio web.',
    );
  }
  const raw = await c.req.json().catch(() => null);
  const parsed = patchSiteSettingsBody.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Valores de diseño inválidos',
        details: parsed.error.flatten().fieldErrors,
      },
      422,
    );
  }

  const data = await contentClient.updateSiteSettings(parsed.data, ctx);

  telemetryClient.emitAuditEventAsync(
    {
      event_name: 'content.site_settings.updated',
      resource_type: 'site_settings',
      properties: {
        template_id: data.template_id,
        updated_keys: Object.keys(parsed.data.values),
      },
    },
    ctx,
  );

  return c.json({ success: true, data });
});
