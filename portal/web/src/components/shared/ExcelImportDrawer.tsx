import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import type { BulkImportResult, BulkRowError, DuplicateMode } from '../../types/api';
import { Button, Select, StatusBadge, useToast } from '../../ui';
import {
  MAX_SPREADSHEET_ROWS,
  autoMapColumns,
  downloadSpreadsheet,
  parseSpreadsheetFile,
  type ImportFieldDefinition,
  type ParsedSpreadsheet,
} from '../../utils/spreadsheet';

export interface RowBuildResult<T> {
  payload?: T;
  error?: { field?: string; message: string };
}

export interface ExcelImportDrawerProps<T> {
  /** Human-readable entity name in plural (e.g. "clientes", "ítems del catálogo"). */
  entityLabel: string;
  /** File base name for template and failed-rows CSV downloads. */
  templateFileName: string;
  /** Sheet name for the generated Excel template. */
  templateSheetName: string;
  /** Target fields available for mapping and template generation. */
  fields: ImportFieldDefinition[];
  /** Description of how duplicate detection works for this module. */
  duplicateKeyHint: string;
  /** Transforms a mapped spreadsheet row into the API DTO or returns an early validation error. */
  buildRowPayload: (
    values: Record<string, string>,
    rowNumber: number,
  ) => RowBuildResult<T>;
  /** Executes a single bulk chunk request (<= 200 items) against the BFF. */
  submitChunk: (
    chunk: T[],
    duplicateMode: DuplicateMode,
  ) => Promise<BulkImportResult>;
  /** Chunk size per request (defaults to 150, capped at 200). */
  chunkSize?: number;
  /** Notifies parent DrawerProvider whether there is unsaved progress. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Called once at least one record was created or updated. */
  onCompleted?: () => void;
  /** Closes the drawer. */
  onClose: () => void;
}

type ImportStep = 1 | 2 | 3;

interface FailedRowExportEntry {
  rowNumber: number;
  field: string;
  message: string;
  rawRow: string[];
}

export function ExcelImportDrawer<T>({
  entityLabel,
  templateFileName,
  templateSheetName,
  fields,
  duplicateKeyHint,
  buildRowPayload,
  submitChunk,
  chunkSize = 150,
  onDirtyChange,
  onCompleted,
  onClose,
}: ExcelImportDrawerProps<T>) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<ImportStep>(1);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedSpreadsheet | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [duplicateMode, setDuplicateMode] = useState<DuplicateMode>('SKIP');

  // Step 3 execution state
  const [running, setRunning] = useState(false);
  const [processedRows, setProcessedRows] = useState(0);
  const [totalRowsToProcess, setTotalRowsToProcess] = useState(0);
  const [summary, setSummary] = useState<BulkImportResult | null>(null);
  const [failedExportEntries, setFailedExportEntries] = useState<FailedRowExportEntry[]>([]);

  const effectiveChunkSize = Math.min(Math.max(chunkSize, 1), 200);

  const headerIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    if (parsed) {
      parsed.headers.forEach((h, idx) => map.set(h, idx));
    }
    return map;
  }, [parsed]);

  const missingRequiredFields = useMemo(
    () => fields.filter((f) => f.required && !mapping[f.key]),
    [fields, mapping],
  );

  const extractRowValues = (rawRow: string[]): Record<string, string> => {
    const values: Record<string, string> = {};
    for (const field of fields) {
      const colName = mapping[field.key];
      if (!colName) {
        values[field.key] = '';
        continue;
      }
      const colIdx = headerIndexMap.get(colName);
      values[field.key] = colIdx !== undefined ? (rawRow[colIdx] ?? '').trim() : '';
    }
    return values;
  };

  // Early client-side preview & validation summary
  const previewValidation = useMemo(() => {
    if (!parsed || step !== 2) return { validCount: 0, invalidCount: 0, sampleErrors: [] as BulkRowError[] };
    let validCount = 0;
    let invalidCount = 0;
    const sampleErrors: BulkRowError[] = [];

    for (let i = 0; i < parsed.rows.length; i += 1) {
      const excelRowNumber = i + 2; // Row 1 is headers
      const res = buildRowPayload(extractRowValues(parsed.rows[i]), excelRowNumber);
      if (res.error || !res.payload) {
        invalidCount += 1;
        if (sampleErrors.length < 5) {
          sampleErrors.push({
            row: excelRowNumber,
            field: res.error?.field,
            message: res.error?.message ?? 'Fila inválida',
          });
        }
      } else {
        validCount += 1;
      }
    }
    return { validCount, invalidCount, sampleErrors };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, mapping, step]);

  const handleFile = async (file: File) => {
    setParseError(null);
    setParsing(true);
    try {
      const sheet = await parseSpreadsheetFile(file);
      const autoMapped = autoMapColumns(sheet.headers, fields);
      setParsed(sheet);
      setFileName(file.name);
      setMapping(autoMapped);
      setStep(2);
      onDirtyChange?.(true);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'No se pudo leer el archivo.');
    } finally {
      setParsing(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFile(file);
    }
  };

  const handleDownloadTemplate = async () => {
    setDownloadingTemplate(true);
    try {
      const headers = fields.map((f) => f.label);
      const exampleRow = fields.map((f) => f.example ?? '');
      await downloadSpreadsheet({
        fileName: templateFileName,
        format: 'xlsx',
        sheetName: templateSheetName,
        headers,
        rows: [exampleRow],
      });
      toast.success('Completa las filas y vuelve a subir el archivo.', {
        title: 'Plantilla descargada',
      });
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'No se pudo generar el archivo Excel.',
        { title: 'Error al generar plantilla' },
      );
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleRunImport = async () => {
    if (!parsed || running) return;
    if (missingRequiredFields.length > 0) {
      toast.warning(
        `Asigna: ${missingRequiredFields.map((f) => f.label).join(', ')}.`,
        { title: 'Faltan columnas obligatorias' },
      );
      return;
    }

    setStep(3);
    setRunning(true);
    setProcessedRows(0);
    setTotalRowsToProcess(parsed.rows.length);
    setSummary(null);
    setFailedExportEntries([]);

    const validEntries: Array<{ rowNumber: number; payload: T; rawRow: string[] }> = [];
    const localErrors: BulkRowError[] = [];
    const failedMap = new Map<number, FailedRowExportEntry>();
    const rawRowByNumber = new Map<number, string[]>();

    for (let i = 0; i < parsed.rows.length; i += 1) {
      const rowNumber = i + 2;
      const rawRow = parsed.rows[i];
      rawRowByNumber.set(rowNumber, rawRow);
      const built = buildRowPayload(extractRowValues(rawRow), rowNumber);
      if (built.error || !built.payload) {
        const errObj: BulkRowError = {
          row: rowNumber,
          field: built.error?.field,
          message: built.error?.message ?? 'Fila inválida',
        };
        localErrors.push(errObj);
        failedMap.set(rowNumber, {
          rowNumber,
          field: errObj.field ?? '',
          message: errObj.message,
          rawRow,
        });
      } else {
        validEntries.push({ rowNumber, payload: built.payload, rawRow });
      }
    }

    let created = 0;
    let updated = 0;
    let skipped = 0;
    let failed = localErrors.length;
    const allErrors: BulkRowError[] = [...localErrors];
    let doneCount = localErrors.length;
    setProcessedRows(doneCount);

    for (let start = 0; start < validEntries.length; start += effectiveChunkSize) {
      const slice = validEntries.slice(start, start + effectiveChunkSize);
      try {
        const res = await submitChunk(
          slice.map((entry) => entry.payload),
          duplicateMode,
        );
        created += res.created;
        updated += res.updated;
        skipped += res.skipped;
        failed += res.failed;
        for (const err of res.errors) {
          allErrors.push(err);
          failedMap.set(err.row, {
            rowNumber: err.row,
            field: err.field ?? '',
            message: err.message,
            rawRow: rawRowByNumber.get(err.row) ?? [],
          });
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Error al procesar este lote en el servidor.';
        for (const entry of slice) {
          failed += 1;
          allErrors.push({ row: entry.rowNumber, message: msg });
          failedMap.set(entry.rowNumber, {
            rowNumber: entry.rowNumber,
            field: '',
            message: msg,
            rawRow: entry.rawRow,
          });
        }
      }

      doneCount += slice.length;
      setProcessedRows(doneCount);
    }

    allErrors.sort((a, b) => a.row - b.row);
    const failedList = Array.from(failedMap.values()).sort((a, b) => a.rowNumber - b.rowNumber);

    setSummary({ created, updated, skipped, failed, errors: allErrors });
    setFailedExportEntries(failedList);
    setRunning(false);
    onDirtyChange?.(false);

    if (created > 0 || updated > 0) {
      onCompleted?.();
    }
  };

  const handleDownloadErrorsCsv = async () => {
    if (!parsed || failedExportEntries.length === 0) return;
    try {
      const headers = ['Fila', 'Campo', 'Motivo del error', ...parsed.headers];
      const rows = failedExportEntries.map((entry) => [
        entry.rowNumber,
        entry.field,
        entry.message,
        ...parsed.headers.map((_, idx) => entry.rawRow[idx] ?? ''),
      ]);
      await downloadSpreadsheet({
        fileName: `${templateFileName}-errores`,
        format: 'csv',
        headers,
        rows,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Intenta nuevamente.', {
        title: 'No se pudo descargar el reporte de errores',
      });
    }
  };

  const resetWizard = () => {
    setStep(1);
    setParsed(null);
    setFileName('');
    setParseError(null);
    setSummary(null);
    setFailedExportEntries([]);
    setProcessedRows(0);
    setTotalRowsToProcess(0);
    onDirtyChange?.(false);
  };

  return (
    <div className="stack-lg">
      {/* Stepper indicator */}
      <div className="import-stepper" role="list" aria-label="Pasos de importación">
        <div className={`import-step-pill ${step === 1 ? 'is-active' : step > 1 ? 'is-done' : ''}`} role="listitem">
          <span className="import-step-num">1</span>
          <span>Archivo</span>
        </div>
        <div className={`import-step-pill ${step === 2 ? 'is-active' : step > 2 ? 'is-done' : ''}`} role="listitem">
          <span className="import-step-num">2</span>
          <span>Mapeo y vista previa</span>
        </div>
        <div className={`import-step-pill ${step === 3 ? 'is-active' : ''}`} role="listitem">
          <span className="import-step-num">3</span>
          <span>Resultado</span>
        </div>
      </div>

      {/* STEP 1: Upload & Template */}
      {step === 1 && (
        <div className="stack-md">
          <div className="import-template-card">
            <div className="stack-xs min-w-0">
              <strong className="text-sm">¿Primera vez importando {entityLabel}?</strong>
              <span className="text-xs text-muted">
                Descarga la plantilla Excel con las columnas recomendadas para tu cuenta (máximo{' '}
                {MAX_SPREADSHEET_ROWS.toLocaleString('es-CL')} filas y 5 MB por archivo).
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<Download size={15} />}
              isLoading={downloadingTemplate}
              onClick={() => void handleDownloadTemplate()}
            >
              Descargar plantilla Excel
            </Button>
          </div>

          <div
            className={`import-dropzone ${dragging ? 'is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            aria-label="Seleccionar archivo Excel o CSV"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv"
              className="visually-hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleFile(file);
              }}
            />
            <FileSpreadsheet size={32} className="import-dropzone-icon" aria-hidden="true" />
            <strong className="text-sm">
              {parsing ? 'Leyendo archivo...' : 'Arrastra tu archivo aquí o haz clic para seleccionar'}
            </strong>
            <span className="text-xs text-muted">
              Formatos aceptados: .xlsx y .csv (UTF-8). Máx. 5 MB y 2.000 filas.
            </span>
          </div>

          {parseError && (
            <div className="import-alert is-danger" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{parseError}</span>
            </div>
          )}

          <div className="row-end">
            <Button variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {/* STEP 2: Mapping & Preview */}
      {step === 2 && parsed && (
        <div className="stack-md">
          <div className="row-between row-wrap gap-sm">
            <div className="row-sm">
              <FileSpreadsheet size={16} aria-hidden="true" />
              <strong className="text-sm">{fileName}</strong>
              <StatusBadge tone="blue" label={`${parsed.rows.length} filas`} />
            </div>
            <Button variant="ghost" size="sm" onClick={resetWizard}>
              Cambiar archivo
            </Button>
          </div>

          <div className="import-duplicate-box">
            <Select
              label="Comportamiento ante duplicados"
              value={duplicateMode}
              onChange={(e) => setDuplicateMode(e.target.value as DuplicateMode)}
              hint={duplicateKeyHint}
            >
              <option value="SKIP">Omitir existentes (conservar datos actuales)</option>
              <option value="UPSERT">Actualizar existentes (sobrescribir campos mapeados)</option>
            </Select>
          </div>

          <div className="stack-sm">
            <strong className="text-sm">Mapeo de columnas</strong>
            <div className="import-mapping-grid">
              {fields.map((field) => (
                <div key={field.key} className="import-mapping-row">
                  <div className="stack-2xs min-w-0">
                    <span className="text-sm font-medium">
                      {field.label}
                      {field.required && <span className="import-req-mark"> *</span>}
                    </span>
                    {field.hint && <span className="text-xs text-muted">{field.hint}</span>}
                  </div>
                  <Select
                    aria-label={`Columna para ${field.label}`}
                    value={mapping[field.key] ?? ''}
                    onChange={(e) =>
                      setMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                  >
                    <option value="">— No importar —</option>
                    {parsed.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>
          </div>

          {missingRequiredFields.length > 0 && (
            <div className="import-alert is-warning" role="status">
              <AlertCircle size={16} aria-hidden="true" />
              <span>
                Asigna las columnas obligatorias:{' '}
                <strong>{missingRequiredFields.map((f) => f.label).join(', ')}</strong>.
              </span>
            </div>
          )}

          {missingRequiredFields.length === 0 && (
            <div className={`import-alert ${previewValidation.invalidCount > 0 ? 'is-warning' : 'is-success'}`}>
              {previewValidation.invalidCount > 0 ? (
                <AlertCircle size={16} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={16} aria-hidden="true" />
              )}
              <div className="stack-2xs">
                <span>
                  Pre-validación: <strong>{previewValidation.validCount}</strong> filas listas
                  {previewValidation.invalidCount > 0
                    ? ` y ${previewValidation.invalidCount} con errores que se omitirán.`
                    : '.'}
                </span>
                {previewValidation.sampleErrors.length > 0 && (
                  <ul className="import-error-preview-list">
                    {previewValidation.sampleErrors.map((err, i) => (
                      <li key={`${err.row}-${i}`}>
                        Fila {err.row}: {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* Preview first 5 rows */}
          <div className="stack-xs">
            <strong className="text-sm">Vista previa (primeras {Math.min(5, parsed.rows.length)} filas)</strong>
            <div className="import-preview-wrap">
              <table className="import-preview-table">
                <thead>
                  <tr>
                    <th>Fila</th>
                    {fields
                      .filter((f) => Boolean(mapping[f.key]))
                      .map((f) => (
                        <th key={f.key}>{f.label}</th>
                      ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.slice(0, 5).map((rawRow, idx) => {
                    const vals = extractRowValues(rawRow);
                    return (
                      <tr key={idx}>
                        <td>{idx + 2}</td>
                        {fields
                          .filter((f) => Boolean(mapping[f.key]))
                          .map((f) => (
                            <td key={f.key}>{vals[f.key] || '—'}</td>
                          ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="row-between row-wrap gap-sm">
            <Button variant="ghost" onClick={resetWizard}>
              Volver
            </Button>
            <Button
              variant="primary"
              icon={<Upload size={15} />}
              disabled={missingRequiredFields.length > 0}
              onClick={() => void handleRunImport()}
            >
              Importar {parsed.rows.length} {entityLabel}
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: Execution & Summary */}
      {step === 3 && (
        <div className="stack-md">
          {running && (
            <div className="stack-sm">
              <div className="row-between">
                <strong className="text-sm">Importando {entityLabel}...</strong>
                <span className="text-xs text-muted">
                  {processedRows} / {totalRowsToProcess} filas
                </span>
              </div>
              <progress
                className="import-progress"
                value={processedRows}
                max={Math.max(totalRowsToProcess, 1)}
                aria-label="Progreso de importación"
              />
              <span className="text-xs text-muted">
                No cierres esta ventana mientras finaliza el procesamiento por lotes.
              </span>
            </div>
          )}

          {!running && summary && (
            <div className="stack-md">
              <div className="import-summary-grid">
                <div className="import-summary-card is-success">
                  <span className="import-summary-value">{summary.created}</span>
                  <span className="import-summary-label">Creados</span>
                </div>
                <div className="import-summary-card is-info">
                  <span className="import-summary-value">{summary.updated}</span>
                  <span className="import-summary-label">Actualizados</span>
                </div>
                <div className="import-summary-card is-neutral">
                  <span className="import-summary-value">{summary.skipped}</span>
                  <span className="import-summary-label">Omitidos</span>
                </div>
                <div className="import-summary-card is-danger">
                  <span className="import-summary-value">{summary.failed}</span>
                  <span className="import-summary-label">Con error</span>
                </div>
              </div>

              {summary.errors.length > 0 && (
                <div className="stack-sm">
                  <div className="row-between row-wrap gap-sm">
                    <strong className="text-sm">
                      Detalle de filas con error ({summary.errors.length})
                    </strong>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Download size={14} />}
                      onClick={() => void handleDownloadErrorsCsv()}
                    >
                      Descargar filas con error (.csv)
                    </Button>
                  </div>
                  <div className="import-preview-wrap">
                    <table className="import-preview-table">
                      <thead>
                        <tr>
                          <th>Fila</th>
                          <th>Campo</th>
                          <th>Motivo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.errors.slice(0, 50).map((err, idx) => (
                          <tr key={`${err.row}-${idx}`}>
                            <td>{err.row}</td>
                            <td>{err.field ?? '—'}</td>
                            <td>{err.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {summary.errors.length > 50 && (
                    <span className="text-xs text-muted">
                      Mostrando los primeros 50 errores. Descarga el CSV para ver el listado completo.
                    </span>
                  )}
                </div>
              )}

              <div className="row-between row-wrap gap-sm">
                <Button variant="secondary" icon={<RefreshCw size={15} />} onClick={resetWizard}>
                  Importar otro archivo
                </Button>
                <Button variant="primary" onClick={onClose}>
                  Finalizar
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
