import { ChevronDown, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui';

export interface ExportMenuButtonProps {
  /** Called with the chosen export format. */
  onExport: (format: 'xlsx' | 'csv') => Promise<void> | void;
  /** Disables the trigger while an export is already running. */
  isLoading?: boolean;
  /** Accessible label for the menu. */
  label?: string;
}

export function ExportMenuButton({
  onExport,
  isLoading = false,
  label = 'Exportar',
}: ExportMenuButtonProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = (format: 'xlsx' | 'csv') => {
    setOpen(false);
    void onExport(format);
  };

  return (
    <div className="export-menu" ref={containerRef}>
      <Button
        variant="secondary"
        icon={<Download size={15} />}
        isLoading={isLoading}
        disabled={isLoading}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </Button>
      {open && (
        <div className="export-menu-popover" role="menu" aria-label="Formato de exportación">
          <button
            type="button"
            role="menuitem"
            className="export-menu-item"
            onClick={() => handleSelect('xlsx')}
          >
            <FileSpreadsheet size={15} aria-hidden="true" />
            <span>Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="export-menu-item"
            onClick={() => handleSelect('csv')}
          >
            <FileText size={15} aria-hidden="true" />
            <span>CSV (.csv UTF-8)</span>
          </button>
        </div>
      )}
    </div>
  );
}
