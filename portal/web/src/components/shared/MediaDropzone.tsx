import { Loader2, Upload } from 'lucide-react';
import {
  useRef,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useFileDrop } from '../../hooks/useFileDrop';

export interface MediaDropzoneProps {
  /**
   * - `dropzone`: Standalone clickable + keyboard-accessible drop area with hidden `<input type="file">`.
   * - `overlay`: Wraps existing content (`children`) and displays a clean overlay when dragging files over it.
   */
  variant?: 'dropzone' | 'overlay';
  multiple?: boolean;
  disabled?: boolean;
  isUploading?: boolean;
  uploadingLabel?: string;
  label?: string;
  hint?: string;
  overlayLabel?: string;
  error?: string | null;
  accept?: string;
  className?: string;
  onFilesSelected: (files: File[]) => void;
  children?: ReactNode;
}

const DEFAULT_ACCEPT = 'image/webp,image/jpeg,image/png,image/avif';

export function MediaDropzone({
  variant = 'dropzone',
  multiple = false,
  disabled = false,
  isUploading = false,
  uploadingLabel = 'Optimizando y subiendo...',
  label,
  hint = 'WebP, JPEG, PNG o AVIF (se optimizan automáticamente)',
  overlayLabel,
  error = null,
  accept = DEFAULT_ACCEPT,
  className = '',
  onFilesSelected,
  children,
}: MediaDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { isDragging, dragHandlers } = useFileDrop({
    disabled,
    isBusy: isUploading,
    onFilesDropped: onFilesSelected,
  });

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length > 0 && !disabled && !isUploading) {
      onFilesSelected(files);
    }
  };

  const triggerFileDialog = () => {
    if (disabled || isUploading) return;
    inputRef.current?.click();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || isUploading) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerFileDialog();
    }
  };

  if (variant === 'overlay') {
    const resolvedOverlayLabel =
      overlayLabel ??
      (multiple ? 'Suelta las imágenes aquí para subirlas' : 'Suelta la imagen aquí para subirla');

    return (
      <div
        className={`media-drop-overlay-host ${isDragging ? 'is-dragging' : ''} ${
          isUploading ? 'is-uploading' : ''
        } ${className}`.trim()}
        aria-busy={isUploading || undefined}
        {...dragHandlers}
      >
        {children}

        {!disabled && (isDragging || isUploading) && (
          <div className="media-drop-overlay" role="status" aria-live="polite">
            <div className="media-drop-overlay-card">
              {isUploading ? (
                <Loader2 size={20} className="media-drop-spin" aria-hidden="true" />
              ) : (
                <Upload size={20} aria-hidden="true" />
              )}
              <span className="text-sm font-medium">
                {isUploading ? uploadingLabel : resolvedOverlayLabel}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  }

  const resolvedLabel =
    label ??
    (multiple
      ? 'Arrastra imágenes aquí o haz clic para seleccionar'
      : 'Arrastra una imagen aquí o haz clic para seleccionar');

  return (
    <div className={`stack-xs ${className}`.trim()}>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled || isUploading}
        className="visually-hidden"
        onChange={handleInputChange}
      />
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || isUploading}
        aria-busy={isUploading || undefined}
        className={`media-dropzone ${isDragging ? 'is-dragging' : ''} ${
          isUploading ? 'is-uploading' : ''
        } ${disabled ? 'is-disabled' : ''}`.trim()}
        onClick={triggerFileDialog}
        onKeyDown={handleKeyDown}
        {...dragHandlers}
      >
        <span className="media-dropzone-icon" aria-hidden="true">
          {isUploading ? <Loader2 size={18} className="media-drop-spin" /> : <Upload size={18} />}
        </span>
        <div className="media-dropzone-copy">
          <span className="media-dropzone-title">
            {isUploading
              ? uploadingLabel
              : isDragging
                ? multiple
                  ? 'Suelta las imágenes aquí para subirlas'
                  : 'Suelta la imagen aquí para subirla'
                : resolvedLabel}
          </span>
          {hint && !isUploading && <span className="media-dropzone-hint">{hint}</span>}
        </div>
      </div>
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
