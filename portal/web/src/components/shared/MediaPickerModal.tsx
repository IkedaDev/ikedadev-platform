import { Check, Image as ImageIcon, Link2, Upload } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { BffApiError, bffClient } from '../../api/bffClient';
import type { MediaAsset, MediaContext } from '../../types/api';
import { Button, EmptyState, Input, Skeleton, useModal, useToast } from '../../ui';
import { formatMediaBytes } from '../../utils/mediaProcessor';
import {
  filterDroppedFiles,
  uploadPreparedMediaFile,
  type MediaUploadStage,
} from '../../utils/mediaUpload';
import { sanitizeImageUrl } from '../../utils/url';
import { MediaDropzone } from './MediaDropzone';

const MAX_BATCH_SELECT = 50;

export interface SelectedMediaItem {
  url: string;
  asset?: MediaAsset;
}

export function isSafeMediaUrl(raw: string): boolean {
  return Boolean(sanitizeImageUrl(raw));
}

interface MediaPickerBodyProps {
  context: MediaContext;
  allowUpload: boolean;
  multiple: boolean;
  onSelect?: (url: string, asset?: MediaAsset) => void;
  onSelectMultiple?: (items: SelectedMediaItem[]) => void;
  onClose: () => void;
}

function MediaPickerBody({
  context,
  allowUpload,
  multiple,
  onSelect,
  onSelectMultiple,
  onClose,
}: MediaPickerBodyProps) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [scopeFilter, setScopeFilter] = useState<'context' | 'all'>('context');
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<MediaUploadStage | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [uploadFailures, setUploadFailures] = useState<string[]>([]);
  const [externalUrl, setExternalUrl] = useState('');
  const [selectedMap, setSelectedMap] = useState<Record<string, MediaAsset>>({});

  const selectedItems = Object.values(selectedMap);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await bffClient.listMediaAssets({
        context: scopeFilter === 'context' ? context : '',
        page: 1,
        page_size: 48,
      });
      setAssets(res.data);
    } catch {
      // handled globally
    } finally {
      setLoading(false);
    }
  }, [context, scopeFilter]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const processFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0 || !allowUpload || uploading) return;

    const filtered = filterDroppedFiles(rawFiles, {
      multiple,
      maxFiles: multiple ? MAX_BATCH_SELECT : 1,
      disabled: !allowUpload,
      isUploading: uploading,
    });

    if (filtered.ignoredExtraCount > 0) {
      toast.info(
        multiple
          ? `Se subirán las primeras ${MAX_BATCH_SELECT} imágenes del lote.`
          : 'Solo se puede subir 1 imagen a la vez; se procesará la primera imagen válida.',
      );
    }

    if (filtered.accepted.length === 0) {
      const firstError = filtered.rejected[0]?.reason ?? 'No se seleccionó ninguna imagen válida.';
      toast.error(firstError);
      if (filtered.rejected.length > 1) {
        setUploadFailures(filtered.rejected.map((r) => r.reason));
      }
      return;
    }

    if (!multiple) {
      const file = filtered.accepted[0];
      setUploading(true);
      setUploadFailures([]);
      try {
        const result = await uploadPreparedMediaFile(file, context, {
          onStageChange: setUploadStage,
        });
        const message =
          result.savedBytes > 0
            ? `Imagen optimizada y seleccionada (${formatMediaBytes(result.prepared.originalSizeBytes)} → ${formatMediaBytes(result.prepared.processedSizeBytes)})`
            : 'Imagen subida y seleccionada';
        toast.success(message);
        onSelect?.(result.asset.public_url, result.asset);
        onClose();
      } catch (err) {
        if (!(err instanceof BffApiError && err.notified)) {
          toast.error(err instanceof Error ? err.message : 'No se pudo subir la imagen');
        }
      } finally {
        setUploading(false);
        setUploadStage(null);
      }
      return;
    }

    const batch = filtered.accepted;
    const failures: string[] = filtered.rejected.map((r) => r.reason);

    setUploading(true);
    setUploadFailures([]);
    setUploadProgress({ done: 0, total: batch.length });

    const uploaded: MediaAsset[] = [];
    let totalSavedBytes = 0;

    for (let i = 0; i < batch.length; i += 1) {
      const file = batch[i];
      try {
        const result = await uploadPreparedMediaFile(file, context, {
          onStageChange: setUploadStage,
        });
        uploaded.push(result.asset);
        totalSavedBytes += result.savedBytes;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : `${file.name}: no se pudo subir la imagen.`;
        failures.push(message);
      } finally {
        setUploadProgress({ done: i + 1, total: batch.length });
      }
    }

    setUploading(false);
    setUploadStage(null);
    setUploadProgress(null);

    if (uploaded.length > 0) {
      setAssets((prev) => [...uploaded, ...prev]);
      setSelectedMap((prev) => {
        const next = { ...prev };
        for (const asset of uploaded) {
          if (Object.keys(next).length < MAX_BATCH_SELECT) {
            next[asset.id] = asset;
          }
        }
        return next;
      });
    }

    if (failures.length === 0 && uploaded.length > 0) {
      const savedSuffix =
        totalSavedBytes > 0 ? ` (${formatMediaBytes(totalSavedBytes)} ahorrados)` : '';
      toast.success(
        uploaded.length === 1
          ? `1 imagen subida y agregada${savedSuffix}.`
          : `${uploaded.length} imágenes subidas y agregadas${savedSuffix}.`,
      );
      onSelectMultiple?.(uploaded.map((asset) => ({ url: asset.public_url, asset })));
      onClose();
      return;
    }

    setUploadFailures(failures);
    if (uploaded.length > 0) {
      toast.info(
        `Se subieron ${uploaded.length} de ${batch.length} imágenes. Revisa los avisos y confirma para agregarlas.`,
      );
    } else {
      toast.error('No se pudo subir ninguna imagen del lote.');
    }
  };

  const handleUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    void processFiles(fileList);
  };

  const handleTriggerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!allowUpload || uploading) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  };

  const handleUseExternalUrl = () => {
    const trimmed = externalUrl.trim();
    if (!isSafeMediaUrl(trimmed)) {
      toast.error('Ingresa una URL https:// válida');
      return;
    }
    if (multiple) {
      onSelectMultiple?.([{ url: trimmed }]);
    } else {
      onSelect?.(trimmed);
    }
    onClose();
  };

  const toggleAssetSelection = (asset: MediaAsset) => {
    setSelectedMap((prev) => {
      if (prev[asset.id]) {
        const next = { ...prev };
        delete next[asset.id];
        return next;
      }
      if (Object.keys(prev).length >= MAX_BATCH_SELECT) {
        toast.info(`Puedes seleccionar hasta ${MAX_BATCH_SELECT} imágenes a la vez.`);
        return prev;
      }
      return { ...prev, [asset.id]: asset };
    });
  };

  const handleConfirmMultiple = () => {
    if (selectedItems.length === 0) return;
    onSelectMultiple?.(selectedItems.map((asset) => ({ url: asset.public_url, asset })));
    onClose();
  };

  return (
    <MediaDropzone
      variant="overlay"
      multiple={multiple}
      disabled={!allowUpload}
      isUploading={uploading}
      uploadingLabel={
        uploadStage === 'optimizing'
          ? 'Optimizando imagen...'
          : 'Subiendo a la biblioteca...'
      }
      overlayLabel={
        multiple
          ? 'Suelta las imágenes aquí para subirlas'
          : 'Suelta la imagen aquí para subirla y seleccionarla'
      }
      onFilesSelected={(files) => {
        void processFiles(files);
      }}
    >
      <div className="stack-md">
        {allowUpload && (
          <div
            role="button"
            tabIndex={uploading ? -1 : 0}
            aria-disabled={uploading}
            aria-busy={uploading || undefined}
            className={`media-dropzone ${uploading ? 'is-uploading' : ''}`.trim()}
            onClick={() => {
              if (!uploading) fileInputRef.current?.click();
            }}
            onKeyDown={handleTriggerKeyDown}
          >
            <span className="media-dropzone-icon" aria-hidden="true">
              <Upload size={18} />
            </span>
            <div className="media-dropzone-copy">
              <span className="media-dropzone-title">
                {uploading
                  ? uploadStage === 'optimizing'
                    ? 'Optimizando imagen...'
                    : 'Subiendo imagen...'
                  : multiple
                    ? 'Arrastra imágenes aquí o haz clic para subirlas'
                    : 'Arrastra una imagen aquí o haz clic para subirla'}
              </span>
              <span className="media-dropzone-hint">
                WebP, JPEG, PNG o AVIF · Se optimizan automáticamente antes de subir
              </span>
            </div>
          </div>
        )}

        {/* External URL */}
      <div className="row-sm">
        <Input
          placeholder="Pegar URL externa (https://...)"
          value={externalUrl}
          onChange={(e) => setExternalUrl(e.target.value)}
        />
        <Button
          type="button"
          size="md"
          variant="secondary"
          icon={<Link2 size={14} />}
          disabled={!isSafeMediaUrl(externalUrl) || uploading}
          onClick={handleUseExternalUrl}
        >
          Usar URL
        </Button>
      </div>

      {/* Filter + Upload */}
      <div className="row-between row-wrap gap-sm">
        <div className="filter-pills">
          <button
            type="button"
            className={`pill-btn ${scopeFilter === 'context' ? 'active' : ''}`}
            onClick={() => setScopeFilter('context')}
            disabled={uploading}
          >
            Contexto: {context}
          </button>
          <button
            type="button"
            className={`pill-btn ${scopeFilter === 'all' ? 'active' : ''}`}
            onClick={() => setScopeFilter('all')}
            disabled={uploading}
          >
            Toda la galería
          </button>
        </div>

        {allowUpload && (
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/webp,image/jpeg,image/png,image/avif"
              multiple={multiple}
              className="visually-hidden"
              onChange={handleUpload}
            />
            <Button
              type="button"
              size="sm"
              variant="primary"
              icon={<Upload size={14} />}
              disabled={uploading}
              isLoading={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading
                ? uploadStage === 'optimizing'
                  ? 'Optimizando...'
                  : 'Subiendo...'
                : multiple
                  ? 'Subir imágenes'
                  : 'Subir nueva'}
            </Button>
          </div>
        )}
      </div>

      {/* Upload progress */}
      {uploadProgress && (
        <div className="media-upload-progress" role="status" aria-live="polite">
          <span className="text-xs font-medium">
            {uploadStage === 'optimizing' ? 'Optimizando y subiendo' : 'Subiendo'}{' '}
            {uploadProgress.done} de {uploadProgress.total} imágenes...
          </span>
          <progress
            className="media-upload-progress-bar"
            value={uploadProgress.done}
            max={uploadProgress.total}
          />
        </div>
      )}

      {/* Resilient batch failures */}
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

      {/* Assets Grid */}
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
          icon={<ImageIcon size={24} />}
          title="No hay imágenes en este contexto"
          description={
            allowUpload
              ? 'Sube una o más imágenes nuevas, o pega una URL externa arriba.'
              : 'No hay imágenes disponibles en este contexto.'
          }
        />
      ) : (
        <div className="media-grid">
          {assets.map((asset) => {
            const isSelected = Boolean(selectedMap[asset.id]);
            return (
              <button
                key={asset.id}
                type="button"
                aria-pressed={multiple ? isSelected : undefined}
                className={`media-card media-card-selectable ${isSelected ? 'is-selected' : ''}`}
                disabled={uploading}
                onClick={() => {
                  if (multiple) {
                    toggleAssetSelection(asset);
                  } else {
                    onSelect?.(asset.public_url, asset);
                    onClose();
                  }
                }}
              >
                <div className="media-card-preview">
                  <img
                    src={asset.public_url}
                    alt={asset.alt_text || asset.file_name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  {multiple && (
                    <span
                      className={`media-card-check ${isSelected ? 'is-selected' : ''}`}
                      aria-hidden="true"
                    >
                      {isSelected && <Check size={13} />}
                    </span>
                  )}
                </div>
                <div className="media-card-body">
                  <div className="text-xs truncate">
                    <strong>{asset.file_name}</strong>
                  </div>
                  <span className="text-xs text-muted">
                    {asset.context} · {(asset.size_bytes / 1024).toFixed(0)} KB
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Multi-select confirmation footer */}
      {multiple && (
        <div className="media-picker-footer">
          <span className="text-xs text-muted">
            {selectedItems.length === 0
              ? 'Haz clic en las imágenes que deseas agregar o sube archivos nuevos.'
              : `${selectedItems.length} ${selectedItems.length === 1 ? 'imagen seleccionada' : 'imágenes seleccionadas'}`}
          </span>
          <div className="row-xs">
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={uploading}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={selectedItems.length === 0 || uploading}
              onClick={handleConfirmMultiple}
            >
              {selectedItems.length === 0
                ? 'Agregar seleccionadas'
                : `Agregar ${selectedItems.length} ${selectedItems.length === 1 ? 'imagen' : 'imágenes'}`}
            </Button>
          </div>
        </div>
      )}
      </div>
    </MediaDropzone>
  );
}

/**
 * Hook that opens the transversal MediaPicker inside `ModalProvider`,
 * guaranteeing automatic cleanup on logout / HTTP 401 via `clearModals()`.
 */
export function useMediaPicker() {
  const { openModal, closeModal } = useModal();

  const openMediaPicker = useCallback(
    (options: {
      context: MediaContext;
      title?: string;
      allowUpload?: boolean;
      multiple?: boolean;
      onSelect?: (url: string, asset?: MediaAsset) => void;
      onSelectMultiple?: (items: SelectedMediaItem[]) => void;
    }) => {
      const isMultiple = Boolean(options.multiple);
      const modalId = openModal({
        title:
          options.title ??
          (isMultiple ? 'Seleccionar o subir imágenes' : 'Seleccionar o subir imagen'),
        subtitle: `Biblioteca de Medios (contexto: ${options.context})`,
        size: 'lg',
        content: (
          <MediaPickerBody
            context={options.context}
            allowUpload={options.allowUpload ?? true}
            multiple={isMultiple}
            onSelect={options.onSelect}
            onSelectMultiple={options.onSelectMultiple}
            onClose={() => closeModal(modalId)}
          />
        ),
      });
    },
    [openModal, closeModal],
  );

  return { openMediaPicker };
}
