import { Check, Copy, ExternalLink, HardDrive, ImagePlus, Trash2, Upload } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { BffApiError, bffClient } from '../api/bffClient';
import { usePermissions } from '../auth/permissions';
import { MediaDropzone } from '../components/shared/MediaDropzone';
import type { AuthUser, MediaAsset, MediaContext, MediaQuotaUsage } from '../types/api';
import {
  Button,
  EmptyState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  useModal,
  useToast,
} from '../ui';
import { formatMediaBytes } from '../utils/mediaProcessor';
import { sanitizeExternalHref } from '../utils/url';
import {
  filterDroppedFiles,
  uploadPreparedMediaFile,
  type MediaUploadStage,
} from '../utils/mediaUpload';

const CONTEXT_LABELS: Record<MediaContext | '', string> = {
  '': 'Todos',
  general: 'General',
  branding: 'Branding',
  catalog: 'Catálogo',
  content: 'Blog / Contenido',
  avatars: 'Avatares',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface MediaViewProps {
  user: AuthUser;
}

export function MediaView({ user }: MediaViewProps) {
  const { toast } = useToast();
  const { confirm, openModal } = useModal();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const { isAdmin: isTenantAdmin, can } = usePermissions(user);
  const canWrite = can('media:write');
  const canDelete = can('media:delete');

  const [contextFilter, setContextFilter] = useState<MediaContext | ''>('');
  const [uploadContext, setUploadContext] = useState<MediaContext>('general');
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [quota, setQuota] = useState<MediaQuotaUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<MediaUploadStage | null>(null);
  const [uploadFailures, setUploadFailures] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingAltId, setEditingAltId] = useState<string | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [busyRowAction, setBusyRowAction] = useState<'soft' | 'purge' | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, quotaRes] = await Promise.all([
        bffClient.listMediaAssets({ context: contextFilter, page: 1, page_size: 48 }),
        bffClient.getMediaQuota(),
      ]);
      setAssets(listRes.data);
      setQuota(quotaRes);
    } catch {
      // handled globally
    } finally {
      setLoading(false);
    }
  }, [contextFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const canUploadToActiveContext =
    canWrite && (uploadContext !== 'branding' || isTenantAdmin);

  const processUploadFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0 || !canUploadToActiveContext || uploading) return;

    const filtered = filterDroppedFiles(rawFiles, {
      multiple: true,
      maxFiles: 20,
      disabled: !canUploadToActiveContext,
      isUploading: uploading,
    });

    if (filtered.ignoredExtraCount > 0) {
      toast.info('Se subirán las primeras 20 imágenes del lote.');
    }

    if (filtered.accepted.length === 0) {
      const msg = filtered.rejected[0]?.reason ?? 'No se seleccionó ninguna imagen válida.';
      toast.error(msg, { title: 'Formato no soportado' });
      return;
    }

    const maxFile = quota?.max_file_size_bytes ?? 5 * 1024 * 1024;
    const failures: string[] = filtered.rejected.map((r) => r.reason);
    let uploadedCount = 0;
    let totalOriginalBytes = 0;
    let totalProcessedBytes = 0;
    let totalSavedBytes = 0;

    setUploading(true);
    setUploadFailures([]);
    try {
      for (const file of filtered.accepted) {
        try {
          const result = await uploadPreparedMediaFile(file, uploadContext, {
            maxFileSizeBytes: maxFile,
            onStageChange: setUploadStage,
          });
          uploadedCount += 1;
          totalOriginalBytes += result.prepared.originalSizeBytes;
          totalProcessedBytes += result.prepared.processedSizeBytes;
          totalSavedBytes += result.savedBytes;
        } catch (err) {
          if (!(err instanceof BffApiError && err.notified)) {
            failures.push(err instanceof Error ? err.message : `${file.name}: error inesperado.`);
          } else {
            failures.push(err.message);
          }
        }
      }

      if (uploadedCount > 0) {
        if (uploadedCount === 1 && totalSavedBytes > 0) {
          toast.success(
            `Imagen optimizada y agregada (${formatMediaBytes(totalOriginalBytes)} → ${formatMediaBytes(totalProcessedBytes)})`,
          );
        } else if (uploadedCount === 1) {
          toast.success('Imagen agregada a la Biblioteca de Medios');
        } else {
          const savedSuffix =
            totalSavedBytes > 0 ? ` (${formatMediaBytes(totalSavedBytes)} ahorrados)` : '';
          toast.success(`${uploadedCount} imágenes agregadas a la Biblioteca de Medios${savedSuffix}.`);
        }
        await loadAll();
      }

      if (failures.length > 0) {
        setUploadFailures(failures);
        if (uploadedCount === 0) {
          toast.error(failures[0], { title: 'No se pudo subir la imagen' });
        } else {
          toast.info(`Se subieron ${uploadedCount} imágenes con ${failures.length} aviso(s).`);
        }
      }
    } finally {
      setUploading(false);
      setUploadStage(null);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    void processUploadFiles(files);
  };

  const handleDropzoneTriggerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!canUploadToActiveContext || uploading) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  };

  const handleCopyUrl = async (asset: MediaAsset) => {
    await navigator.clipboard.writeText(asset.public_url).catch(() => {});
    setCopiedId(asset.id);
    toast.info('URL copiada al portapapeles');
    setTimeout(() => setCopiedId((prev) => (prev === asset.id ? null : prev)), 1500);
  };

  const handlePreviewAsset = (asset: MediaAsset) => {
    const dimensions =
      asset.width && asset.height ? `${asset.width} × ${asset.height} px` : null;
    const metaParts = [
      CONTEXT_LABELS[asset.context],
      formatBytes(asset.size_bytes),
      dimensions,
      asset.mime_type,
    ].filter(Boolean);

    openModal({
      title: asset.file_name,
      subtitle: metaParts.join(' · '),
      size: 'lg',
      content: (
        <div className="stack-md">
          <div className="media-lightbox-stage">
            <img
              src={asset.public_url}
              alt={asset.alt_text || asset.file_name}
              className="media-lightbox-img"
              referrerPolicy="no-referrer"
            />
          </div>
          {asset.alt_text && (
            <p className="text-sm text-muted">
              <strong>Texto alternativo:</strong> {asset.alt_text}
            </p>
          )}
          <div className="row-between row-wrap gap-sm">
            <span className="text-xs text-muted">
              {asset.storage_provider} · {asset.visibility}
            </span>
            <div className="row-xs row-wrap">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                icon={<Copy size={14} />}
                onClick={() => void handleCopyUrl(asset)}
              >
                Copiar URL
              </Button>
              {sanitizeExternalHref(asset.public_url) && (
                <a
                  href={sanitizeExternalHref(asset.public_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-ghost btn-sm"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  Abrir original
                </a>
              )}
            </div>
          </div>
        </div>
      ),
    });
  };

  const handleSaveAlt = async (asset: MediaAsset) => {
    setBusyRowId(asset.id);
    try {
      await bffClient.updateMediaAsset(asset.id, { alt_text: altDraft.trim() || null });
      setEditingAltId(null);
      toast.success('Texto alternativo actualizado');
      await loadAll();
    } catch {
      // handled
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (asset: MediaAsset, permanent: boolean) => {
    if (!canDelete) return;
    const ok = await confirm({
      title: permanent ? 'Eliminar permanentemente' : 'Ocultar de la galería',
      message: permanent
        ? `¿Eliminar definitivamente "${asset.file_name}" del almacenamiento? ADVERTENCIA: Cualquier artículo, producto o logo que referencie esta URL dejará de cargar la imagen.`
        : `¿Ocultar "${asset.file_name}" de la galería? Se mantiene un período de gracia en el almacenamiento para no romper referencias existentes.`,
      variant: 'danger',
      confirmLabel: permanent ? 'Purgar definitivamente' : 'Ocultar',
    });
    if (!ok) return;

    setBusyRowId(asset.id);
    setBusyRowAction(permanent ? 'purge' : 'soft');
    try {
      await bffClient.deleteMediaAsset(asset.id, permanent);
      toast.success(permanent ? 'Archivo purgado definitivamente' : 'Archivo ocultado de la galería');
      await loadAll();
    } catch {
      // handled
    } finally {
      setBusyRowId(null);
      setBusyRowAction(null);
    }
  };

  const uploadContexts: MediaContext[] = isTenantAdmin
    ? ['general', 'content', 'catalog', 'branding', 'avatars']
    : ['general', 'content', 'catalog', 'avatars'];

  return (
    <MediaDropzone
      variant="overlay"
      multiple
      disabled={!canUploadToActiveContext}
      isUploading={uploading}
      uploadingLabel={
        uploadStage === 'optimizing'
          ? 'Optimizando imágenes...'
          : 'Subiendo a la Biblioteca de Medios...'
      }
      overlayLabel={`Suelta aquí para subir a "${CONTEXT_LABELS[uploadContext]}"`}
      onFilesSelected={(files) => {
        void processUploadFiles(files);
      }}
    >
      <div className="stack-lg">
        <div className="page-header">
          <div>
            <h1 className="page-title">Biblioteca de Medios</h1>
            <p className="page-subtitle">
              Almacenamiento transversal multi-tenant para Blog, Catálogo, Branding y Avatares.
            </p>
          </div>

          {canWrite && (
            <div className="page-actions media-upload-controls">
              <Select
                value={uploadContext}
                onChange={(e) => setUploadContext(e.target.value as MediaContext)}
                aria-label="Contexto de subida"
              >
                {uploadContexts.map((ctx) => (
                  <option key={ctx} value={ctx}>
                    Subir a: {CONTEXT_LABELS[ctx]}
                  </option>
                ))}
              </Select>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/webp,image/jpeg,image/png,image/avif"
                multiple
                className="visually-hidden"
                onChange={handleFileChange}
              />
              <Button
                variant="primary"
                icon={<Upload size={15} />}
                disabled={uploading}
                isLoading={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading
                  ? uploadStage === 'optimizing'
                    ? 'Optimizando...'
                    : 'Subiendo...'
                  : 'Subir imagen'}
              </Button>
            </div>
          )}
        </div>

        {canUploadToActiveContext && (
          <div
            role="button"
            tabIndex={uploading ? -1 : 0}
            aria-disabled={uploading}
            aria-busy={uploading || undefined}
            className={`media-dropzone ${uploading ? 'is-uploading' : ''}`.trim()}
            onClick={() => {
              if (!uploading) fileInputRef.current?.click();
            }}
            onKeyDown={handleDropzoneTriggerKeyDown}
          >
            <span className="media-dropzone-icon" aria-hidden="true">
              <Upload size={18} />
            </span>
            <div className="media-dropzone-copy">
              <span className="media-dropzone-title">
                Arrastra una o más imágenes aquí o haz clic para subir a {CONTEXT_LABELS[uploadContext]}
              </span>
              <span className="media-dropzone-hint">
                WebP, JPEG, PNG o AVIF · Limpieza EXIF y compresión automática
              </span>
            </div>
          </div>
        )}

        {uploadFailures.length > 0 && (
          <div className="media-upload-errors" role="alert">
            <strong className="text-xs">
              Algunas imágenes no se pudieron subir ({uploadFailures.length}):
            </strong>
            <ul className="media-upload-errors-list">
              {uploadFailures.map((msg, idx) => (
                <li key={idx}>{msg}</li>
              ))}
            </ul>
          </div>
        )}

      {/* Quota Card */}
      {quota && (
        <div className="card">
          <div className="row-between row-wrap quota-header">
            <div className="row-sm">
              <HardDrive size={16} />
              <strong className="text-sm">Cuota de almacenamiento del tenant</strong>
              <StatusBadge label={`${quota.asset_count} archivos`} tone="blue" />
            </div>
            <span className="text-sm text-muted">
              {formatBytes(quota.used_bytes)} / {formatBytes(quota.max_bytes)} ({quota.usage_percent}%)
            </span>
          </div>
          <progress
            className={`quota-progress ${quota.usage_percent > 85 ? 'is-danger' : ''}`}
            value={Math.min(100, quota.usage_percent)}
            max={100}
            aria-label="Uso de cuota de almacenamiento"
          />
        </div>
      )}

      {/* Context filter pills (Kropy standard) */}
      <div className="filter-pills">
        {(['', 'general', 'content', 'catalog', 'branding', 'avatars'] as const).map((ctx) => (
          <button
            key={ctx || 'ALL'}
            type="button"
            className={`pill-btn ${contextFilter === ctx ? 'active' : ''}`}
            onClick={() => setContextFilter(ctx)}
          >
            {CONTEXT_LABELS[ctx]}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="media-grid">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="media-card">
              <div className="media-card-preview">
                <Skeleton variant="card" />
              </div>
              <div className="media-card-body stack-xs">
                <Skeleton variant="line" />
                <Skeleton variant="line-sm" />
              </div>
            </div>
          ))}
        </div>
      ) : assets.length === 0 ? (
        <EmptyState
          icon={<ImagePlus size={28} />}
          title="No hay archivos en esta vista"
          description={
            canWrite
              ? 'Sube tu primera imagen para utilizarla en tus artículos, catálogo o branding.'
              : 'Aún no hay archivos multimedia disponibles en esta categoría.'
          }
        />
      ) : (
        <div className="media-grid">
          {assets.map((asset) => {
            const canEditAsset = canWrite && (asset.context !== 'branding' || isTenantAdmin);
            const isBusy = busyRowId === asset.id;
            return (
              <div key={asset.id} className="media-card">
                <button
                  type="button"
                  className="media-card-preview media-card-preview-btn"
                  onClick={() => handlePreviewAsset(asset)}
                  aria-label={`Ver ${asset.file_name} en grande`}
                  title="Ver imagen en grande"
                >
                  <img
                    src={asset.public_url}
                    alt={asset.alt_text || asset.file_name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                </button>
                <div className="media-card-body stack-xs">
                  <div className="row-between gap-xs">
                    <strong className="text-sm truncate" title={asset.file_name}>
                      {asset.file_name}
                    </strong>
                    <StatusBadge label={asset.context} tone="gray" />
                  </div>
                  <span className="text-xs text-muted">
                    {asset.storage_provider} · {formatBytes(asset.size_bytes)}
                  </span>

                  {editingAltId === asset.id ? (
                    <div className="row-xs">
                      <Input
                        value={altDraft}
                        onChange={(e) => setAltDraft(e.target.value)}
                        placeholder="Texto alternativo (alt)"
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={isBusy}
                        isLoading={isBusy}
                        onClick={() => handleSaveAlt(asset)}
                      >
                        OK
                      </Button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="media-alt-btn"
                      disabled={!canEditAsset}
                      onClick={() => {
                        if (!canEditAsset) return;
                        setEditingAltId(asset.id);
                        setAltDraft(asset.alt_text ?? '');
                      }}
                    >
                      Alt: {asset.alt_text || (canEditAsset ? 'Agregar descripción...' : 'Solo admin')}
                    </button>
                  )}

                  <div className="row-between">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={copiedId === asset.id ? <Check size={13} /> : <Copy size={13} />}
                      onClick={() => handleCopyUrl(asset)}
                    >
                      Copiar URL
                    </Button>
                    {canDelete && (asset.context !== 'branding' || isTenantAdmin) && (
                      <div className="row-xs">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 size={13} />}
                          disabled={isBusy}
                          isLoading={isBusy && busyRowAction === 'soft'}
                          onClick={() => handleDelete(asset, false)}
                          title="Ocultar (Soft Delete)"
                          aria-label={`Ocultar ${asset.file_name}`}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          isLoading={isBusy && busyRowAction === 'purge'}
                          onClick={() => handleDelete(asset, true)}
                          title="Purgar definitivamente de almacenamiento"
                        >
                          Purgar
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      </div>
    </MediaDropzone>
  );
}
