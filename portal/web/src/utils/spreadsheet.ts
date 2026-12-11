/**
 * Spreadsheet (.xlsx / .csv) parsing, generation, formula-injection sanitization,
 * and ES/EN column auto-mapping utilities for portal/web.
 *
 * Heavy .xlsx libraries (`read-excel-file`, `write-excel-file`) are loaded
 * strictly via dynamic `import()` so the initial application bundle stays light.
 */

export const MAX_SPREADSHEET_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_SPREADSHEET_ROWS = 2000;
export const UTF8_BOM = '\uFEFF';

const FORMULA_INJECTION_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r']);

export interface ParsedSpreadsheet {
  headers: string[];
  rows: string[][];
}

export interface ImportFieldDefinition {
  /** Logical field key (e.g. `full_name`, `tax_id`, `cf:peso_kg`). */
  key: string;
  /** Human-readable label shown in the UI and template header. */
  label: string;
  /** Whether the field is required to import a row. */
  required?: boolean;
  /** Optional example value used when generating the dynamic Excel template. */
  example?: string;
  /** Optional short hint shown in the mapping step. */
  hint?: string;
  /** Accepted header aliases (ES/EN) for automatic column matching. */
  aliases: string[];
}

/**
 * Sanitizes any cell value against CSV / Excel Formula Injection (OWASP).
 * Any text starting with `=`, `+`, `-`, `@`, `\t` or `\r` is prefixed with `'`.
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  } else if (typeof value === 'boolean') {
    text = value ? 'Sí' : 'No';
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }

  if (text.length > 0 && FORMULA_INJECTION_PREFIXES.has(text[0])) {
    return `'${text}`;
  }
  return text;
}

/**
 * Escapes a single CSV field according to RFC 4180 after applying Formula Injection sanitization.
 */
export function escapeCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Builds a UTF-8 BOM CSV string with Formula Injection protection on every header and cell.
 */
export function buildCsvContent(headers: string[], rows: unknown[][]): string {
  const lines: string[] = [];
  lines.push(headers.map((h) => escapeCsvCell(h)).join(','));
  for (const row of rows) {
    lines.push(headers.map((_, idx) => escapeCsvCell(row[idx] ?? '')).join(','));
  }
  return `${UTF8_BOM}${lines.join('\r\n')}`;
}

/**
 * Detects whether a CSV header line uses `;` (common in Spanish Excel) or `,`.
 */
function detectCsvDelimiter(firstLine: string): ',' | ';' {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas += 1;
      else if (ch === ';') semicolons += 1;
    }
  }
  return semicolons > commas ? ';' : ',';
}

/**
 * RFC 4180 CSV parser supporting UTF-8 BOM, quoted fields, escaped quotes (`""`),
 * CRLF/LF newlines, and automatic `,` vs `;` delimiter detection.
 */
export function parseCsvText(rawText: string): string[][] {
  const text = rawText.startsWith(UTF8_BOM) ? rawText.slice(1) : rawText;
  const firstLineEnd = text.search(/\r?\n/);
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  const delimiter = detectCsvDelimiter(firstLine);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function formatXlsxCellValue(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) {
    if (Number.isNaN(cell.getTime())) return '';
    return cell.toISOString().slice(0, 10);
  }
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  return String(cell).trim();
}

/**
 * Parses an uploaded `.xlsx` or `.csv` file with strict size (5 MB) and row (2,000) limits.
 * Dynamically imports `read-excel-file` only when reading `.xlsx`.
 */
export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheet> {
  const lowerName = file.name.toLowerCase();
  const isXlsx = lowerName.endsWith('.xlsx');
  const isCsv = lowerName.endsWith('.csv');

  if (!isXlsx && !isCsv) {
    throw new Error('Formato no soportado. Sube un archivo .xlsx o .csv.');
  }

  if (file.size > MAX_SPREADSHEET_FILE_BYTES) {
    throw new Error('El archivo supera el límite máximo de 5 MB.');
  }

  let matrix: string[][];
  if (isCsv) {
    const text = await file.text();
    matrix = parseCsvText(text);
  } else {
    const { default: readXlsxFile } = await import('read-excel-file/browser');
    const sheets = await readXlsxFile(file);
    const rawRows = sheets[0]?.data ?? [];
    matrix = rawRows
      .map((row) => row.map((cell) => formatXlsxCellValue(cell)))
      .filter((row) => row.some((cell) => cell !== ''));
  }

  if (matrix.length === 0) {
    throw new Error('El archivo está vacío.');
  }

  const rawHeaders = matrix[0].map((h, idx) => {
    const trimmed = h.trim();
    return trimmed || `Columna ${idx + 1}`;
  });

  // Deduplicate identical header names deterministically
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const count = seen.get(h) ?? 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h} (${count + 1})`;
  });

  const dataRows = matrix.slice(1).filter((row) => row.some((cell) => cell.trim() !== ''));

  if (dataRows.length === 0) {
    throw new Error('El archivo no contiene filas de datos debajo de los encabezados.');
  }

  if (dataRows.length > MAX_SPREADSHEET_ROWS) {
    throw new Error(
      `El archivo contiene ${dataRows.length} filas y supera el máximo permitido de ${MAX_SPREADSHEET_ROWS} filas por importación.`,
    );
  }

  return { headers, rows: dataRows };
}

/**
 * Triggers a browser file download from a Blob.
 */
function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exports tabular data to `.xlsx` (lazy-loaded `write-excel-file`) or `.csv` (UTF-8 BOM),
 * applying Formula Injection sanitization to every header and cell.
 */
export async function downloadSpreadsheet(options: {
  fileName: string;
  format: 'xlsx' | 'csv';
  sheetName?: string;
  headers: string[];
  rows: unknown[][];
}): Promise<void> {
  const baseName = options.fileName.replace(/\.(xlsx|csv)$/i, '');

  if (options.format === 'csv') {
    const csv = buildCsvContent(options.headers, options.rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, `${baseName}.csv`);
    return;
  }

  const { default: writeXlsxFile } = await import('write-excel-file/browser');

  const headerRow = options.headers.map((header) => ({
    value: sanitizeSpreadsheetCell(header),
    fontWeight: 'bold' as const,
  }));

  const dataRows = options.rows.map((row) =>
    options.headers.map((_, idx) => ({
      type: String,
      value: sanitizeSpreadsheetCell(row[idx] ?? ''),
    })),
  );

  const columns = options.headers.map((header, idx) => {
    let maxLen = header.length;
    const sampleCount = Math.min(options.rows.length, 50);
    for (let r = 0; r < sampleCount; r += 1) {
      const len = sanitizeSpreadsheetCell(options.rows[r]?.[idx] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    return { width: Math.min(Math.max(maxLen + 4, 14), 48) };
  });

  await writeXlsxFile([headerRow, ...dataRows], {
    columns,
    sheet: (options.sheetName ?? 'Datos').slice(0, 31),
  }).toFile(`${baseName}.xlsx`);
}

/**
 * Normalizes a spreadsheet column header for accent- and case-insensitive matching.
 */
export function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Auto-maps target import fields to source file headers using ES/EN aliases,
 * normalized field labels, and keys.
 */
export function autoMapColumns(
  headers: string[],
  fields: ImportFieldDefinition[],
): Record<string, string> {
  const normalizedHeaders = headers.map((raw) => ({
    raw,
    norm: normalizeHeaderKey(raw),
  }));

  const mapping: Record<string, string> = {};
  const usedHeaders = new Set<string>();

  for (const field of fields) {
    const candidates = new Set<string>([
      normalizeHeaderKey(field.key.replace(/^cf:/, '')),
      normalizeHeaderKey(field.label),
      ...field.aliases.map((a) => normalizeHeaderKey(a)),
    ]);

    // 1. Exact normalized match
    let matched = normalizedHeaders.find(
      (h) => !usedHeaders.has(h.raw) && candidates.has(h.norm),
    );

    // 2. Partial inclusion fallback (only for meaningful candidate lengths >= 4)
    if (!matched) {
      matched = normalizedHeaders.find((h) => {
        if (usedHeaders.has(h.raw) || h.norm.length < 4) return false;
        for (const cand of candidates) {
          if (cand.length >= 4 && (h.norm.includes(cand) || cand.includes(h.norm))) {
            return true;
          }
        }
        return false;
      });
    }

    if (matched) {
      mapping[field.key] = matched.raw;
      usedHeaders.add(matched.raw);
    } else {
      mapping[field.key] = '';
    }
  }

  return mapping;
}
