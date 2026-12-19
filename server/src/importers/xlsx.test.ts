import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitHoldingsImport, previewHoldingsImport } from '../services/investments-service.js';
import { isXlsxBuffer, xlsxToCsv } from './xlsx.js';

/**
 * Builds a minimal valid ZIP archive in memory (deflate-compressed) for synthetic .xlsx tests.
 */
function buildZip(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0, 14); // crc32 unused by our reader
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildSyntheticStockPlanXlsx(): Buffer {
  const sharedStrings = [
    '',
    'Record Type',
    'Symbol',
    'Purchase Date',
    'Purchase Price',
    'Purchased Qty.',
    'Sellable Qty.',
    'Expected Gain/Loss',
    'Est. Market Value',
    'Purchase',
    'ACME',
    '31-AUG-2026',
    'Grant Date',
    'Granted Qty.',
    'Vested Qty.',
    'Unvested Qty.',
    'Grant Number',
    'Grant',
    '19-SEP-2024',
    'GR-1001',
    'Totals',
  ];

  const sstXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sharedStrings.map((s) => (s ? `<si><t>${s}</t></si>` : `<si><t /></si>`)).join('') +
    `</sst>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="ESPP" sheetId="1" r:id="rId1"/>
    <sheet name="Restricted Stock" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>1</v></c>
      <c r="B1" t="s"><v>2</v></c>
      <c r="C1" t="s"><v>3</v></c>
      <c r="D1" t="s"><v>4</v></c>
      <c r="E1" t="s"><v>5</v></c>
      <c r="F1" t="s"><v>6</v></c>
      <c r="G1" t="s"><v>7</v></c>
      <c r="H1" t="s"><v>8</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>9</v></c>
      <c r="B2" t="s"><v>10</v></c>
      <c r="C2" t="s"><v>11</v></c>
      <c r="D2"><v>85.00</v></c>
      <c r="E2"><v>20</v></c>
      <c r="F2"><v>20</v></c>
      <c r="G2"><v>300.00</v></c>
      <c r="H2"><v>2000.00</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>20</v></c>
      <c r="F3"><v>20</v></c>
      <c r="H3"><v>2000.00</v></c>
    </row>
  </sheetData>
</worksheet>`;

  // Includes a sparse gap at column F to verify column-reference alignment
  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>1</v></c>
      <c r="B1" t="s"><v>2</v></c>
      <c r="C1" t="s"><v>12</v></c>
      <c r="D1" t="s"><v>13</v></c>
      <c r="E1" t="s"><v>14</v></c>
      <c r="G1" t="s"><v>15</v></c>
      <c r="H1" t="s"><v>6</v></c>
      <c r="I1" t="s"><v>8</v></c>
      <c r="J1" t="s"><v>16</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>17</v></c>
      <c r="B2" t="s"><v>10</v></c>
      <c r="C2" t="s"><v>18</v></c>
      <c r="D2"><v>100</v></c>
      <c r="E2"><v>40</v></c>
      <c r="G2"><v>0</v></c>
      <c r="H2"><v>25</v></c>
      <c r="I2"><v>2500.00</v></c>
      <c r="J2" t="s"><v>19</v></c>
    </row>
  </sheetData>
</worksheet>`;

  return buildZip({
    'xl/workbook.xml': workbookXml,
    'xl/_rels/workbook.xml.rels': relsXml,
    'xl/sharedStrings.xml': sstXml,
    'xl/worksheets/sheet1.xml': sheet1Xml,
    'xl/worksheets/sheet2.xml': sheet2Xml,
  });
}

describe('xlsxToCsv and Stock Plan .xlsx holdings import', () => {
  it('converts multi-sheet .xlsx workbooks to stacked CSV preserving sparse columns', () => {
    const buf = buildSyntheticStockPlanXlsx();
    expect(isXlsxBuffer(buf)).toBe(true);

    const csv = xlsxToCsv(buf);
    expect(csv).toContain('Record Type,Symbol,Purchase Date,Purchase Price');
    expect(csv).toContain('Purchase,ACME,31-AUG-2026,85.00,20,20,300.00,2000.00');
    expect(csv).toContain('Grant,ACME,19-SEP-2024,100,40,,0,25,2500.00,GR-1001');
  });

  it('previews and commits a base64-encoded Stock Plan .xlsx file into ESPP and RSU accounts', () => {
    const buf = buildSyntheticStockPlanXlsx();
    const db = openDatabase(':memory:');

    const preview = previewHoldingsImport(db, {
      content: buf.toString('base64'),
      encoding: 'base64',
      filename: 'ByBenefitType_collapsed.xlsx',
      asOfDate: '2026-12-19',
    });

    expect(preview.importerId).toBe('stock_plan_csv');
    expect(preview.totalHoldings).toBe(2);
    expect(preview.totalValueCents).toBe(450000);
    expect(preview.warnings).toEqual([]);
    expect(preview.accounts.map((a) => a.accountName)).toEqual([
      'Stock Plan — ESPP',
      'Stock Plan — RSU',
    ]);

    const res = commitHoldingsImport(db, {
      content: buf.toString('base64'),
      encoding: 'base64',
      filename: 'ByBenefitType_collapsed.xlsx',
      asOfDate: '2026-12-19',
    });

    expect(res.accountsCreated).toBe(2);
    expect(res.totalHoldingsImported).toBe(2);
    expect(res.totalValueCents).toBe(450000);

    const rsu = db
      .prepare(
        `SELECT symbol, acquired_date, grant_number, granted_qty, vested_qty, unvested_qty, quantity, market_value_cents
         FROM investment_holdings WHERE lot_type = 'rsu'`,
      )
      .get() as {
      symbol: string;
      acquired_date: string;
      grant_number: string;
      granted_qty: number;
      vested_qty: number;
      unvested_qty: number;
      quantity: number;
      market_value_cents: number;
    };
    expect(rsu).toEqual({
      symbol: 'ACME',
      acquired_date: '2024-09-19',
      grant_number: 'GR-1001',
      granted_qty: 100,
      vested_qty: 40,
      unvested_qty: 60,
      quantity: 25,
      market_value_cents: 250000,
    });

    db.close();
  });
});
