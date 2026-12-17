import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { hasTransferFiles } from '../utils/mediaUpload';

export interface UseFileDropOptions {
  disabled?: boolean;
  isBusy?: boolean;
  onFilesDropped: (files: File[]) => void;
}

export interface UseFileDropResult {
  isDragging: boolean;
  dragHandlers: {
    onDragEnter: (e: DragEvent<HTMLElement>) => void;
    onDragOver: (e: DragEvent<HTMLElement>) => void;
    onDragLeave: (e: DragEvent<HTMLElement>) => void;
    onDrop: (e: DragEvent<HTMLElement>) => void;
  };
}

/**
 * Reusable Drag & Drop hook immune to child-node flicker (`dragDepth` counter),
 * ignoring non-file drags and blocking drops when disabled or busy.
 */
export function useFileDrop({
  disabled = false,
  isBusy = false,
  onFilesDropped,
}: UseFileDropOptions): UseFileDropResult {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const inactive = disabled || isBusy;

  useEffect(() => {
    if (inactive) {
      dragDepthRef.current = 0;
      setIsDragging(false);
    }
  }, [inactive]);

  const onDragEnter = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!hasTransferFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (inactive) return;
      e.stopPropagation();
      dragDepthRef.current += 1;
      if (dragDepthRef.current === 1) {
        setIsDragging(true);
      }
    },
    [inactive],
  );

  const onDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!hasTransferFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (inactive) {
        e.dataTransfer.dropEffect = 'none';
        return;
      }
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    },
    [inactive],
  );

  const onDragLeave = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!hasTransferFiles(e.dataTransfer?.types)) return;
      if (inactive) return;
      e.stopPropagation();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragging(false);
      }
    },
    [inactive],
  );

  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!hasTransferFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDragging(false);
      if (inactive) return;
      e.stopPropagation();

      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) {
        onFilesDropped(files);
      }
    },
    [inactive, onFilesDropped],
  );

  return {
    isDragging,
    dragHandlers: {
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
  };
}
