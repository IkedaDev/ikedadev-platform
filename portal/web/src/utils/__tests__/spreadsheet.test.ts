import assert from 'node:assert/strict';
import test from 'node:test';
import {
  UTF8_BOM,
  autoMapColumns,
  buildCsvContent,
  escapeCsvCell,
  parseCsvText,
  sanitizeSpreadsheetCell,
  type ImportFieldDefinition,
} from '../spreadsheet.js';

test('sanitizeSpreadsheetCell neutralizes CSV/Excel Formula Injection prefixes', () => {
  assert.equal(sanitizeSpreadsheetCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetCell('+1+1'), "'+1+1");
  assert.equal(sanitizeSpreadsheetCell('-cmd| /C calc'), "'-cmd| /C calc");
  assert.equal(sanitizeSpreadsheetCell('@HYPERLINK("http://evil")'), '\'@HYPERLINK("http://evil")');
  assert.equal(sanitizeSpreadsheetCell('\t=1+1'), "'\t=1+1");
  assert.equal(sanitizeSpreadsheetCell('\r=1+1'), "'\r=1+1");

  // Normal values remain untouched
  assert.equal(sanitizeSpreadsheetCell('Sofía González'), 'Sofía González');
  assert.equal(sanitizeSpreadsheetCell('12.345.678-9'), '12.345.678-9');
  assert.equal(sanitizeSpreadsheetCell(15000), '15000');
  assert.equal(sanitizeSpreadsheetCell(null), '');
  assert.equal(sanitizeSpreadsheetCell(undefined), '');
});

test('buildCsvContent prepends UTF-8 BOM, escapes RFC 4180, and sanitizes formulas', () => {
  const csv = buildCsvContent(
    ['Nombre', 'Notas', 'Fórmula'],
    [['Sofía Peña', 'Cliente "VIP", Santiago', '=HYPERLINK("https://evil.test")']],
  );

  assert.ok(csv.startsWith(UTF8_BOM), 'CSV must start with UTF-8 BOM');
  const withoutBom = csv.slice(1);
  const lines = withoutBom.split('\r\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'Nombre,Notas,Fórmula');
  assert.equal(
    lines[1],
    'Sofía Peña,"Cliente ""VIP"", Santiago","\'=HYPERLINK(""https://evil.test"")"',
  );
  assert.equal(escapeCsvCell('+56912345678'), "'+56912345678");
});

test('parseCsvText handles BOM, quoted commas, Spanish semicolon delimiter, and accents', () => {
  const commaCsv = `${UTF8_BOM}Nombre,Correo,Notas\r\n"Peña, Sofía",sofia@test.cl,"Línea 1""ok"""\r\n`;
  const parsedComma = parseCsvText(commaCsv);
  assert.deepEqual(parsedComma, [
    ['Nombre', 'Correo', 'Notas'],
    ['Peña, Sofía', 'sofia@test.cl', 'Línea 1"ok"'],
  ]);

  const semiCsv = `${UTF8_BOM}Nombre;RUT;Teléfono\nJuan Pérez;12.345.678-9;+56911112222\n`;
  const parsedSemi = parseCsvText(semiCsv);
  assert.deepEqual(parsedSemi, [
    ['Nombre', 'RUT', 'Teléfono'],
    ['Juan Pérez', '12.345.678-9', '+56911112222'],
  ]);
});

test('autoMapColumns matches Spanish and English column headers accurately', () => {
  const fields: ImportFieldDefinition[] = [
    { key: 'full_name', label: 'Nombre completo', required: true, aliases: ['nombre', 'full_name', 'name'] },
    { key: 'email', label: 'Correo electrónico', aliases: ['correo', 'email', 'mail'] },
    { key: 'tax_id', label: 'RUT / Tax ID', aliases: ['rut', 'tax_id', 'dni'] },
    { key: 'phone', label: 'Teléfono', aliases: ['telefono', 'phone', 'celular'] },
  ];

  const esMapping = autoMapColumns(['Nombre', 'Correo Electrónico', 'RUT', 'Teléfono'], fields);
  assert.equal(esMapping.full_name, 'Nombre');
  assert.equal(esMapping.email, 'Correo Electrónico');
  assert.equal(esMapping.tax_id, 'RUT');
  assert.equal(esMapping.phone, 'Teléfono');

  const enMapping = autoMapColumns(['Full Name', 'Email', 'DNI', 'Phone'], fields);
  assert.equal(enMapping.full_name, 'Full Name');
  assert.equal(enMapping.email, 'Email');
  assert.equal(enMapping.tax_id, 'DNI');
  assert.equal(enMapping.phone, 'Phone');
});
