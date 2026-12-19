import zlib from 'node:zlib';

const ZIP_LOCAL_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

export function isXlsxBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf.readUInt32LE(0) === ZIP_LOCAL_HEADER_SIG;
}

/**
 * Minimal ZIP reader supporting stored (method 0) and deflate (method 8) entries.
 * Uses only Node's built-in `node:zlib` so `.xlsx` files work with zero external dependencies.
 */
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  if (!isXlsxBuffer(buf)) {
    throw new Error('Invalid .xlsx file: missing ZIP header.');
  }

  // Locate End of Central Directory (EOCD) record near the end of the buffer
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid .xlsx file: could not locate ZIP central directory.');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = new Map<string, Buffer>();
  let offset = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== ZIP_CENTRAL_DIR_SIG) {
      throw new Error('Invalid .xlsx file: corrupt ZIP central directory.');
    }

    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const fileNameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    const fileName = buf.toString('utf8', offset + 46, offset + 46 + fileNameLength);
    offset += 46 + fileNameLength + extraLength + commentLength;

    if (fileName.endsWith('/')) continue;

    if (
      localHeaderOffset + 30 > buf.length ||
      buf.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_HEADER_SIG
    ) {
      throw new Error(`Invalid .xlsx file: corrupt local header for "${fileName}".`);
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (compressionMethod === 0) {
      data = compressed;
    } else if (compressionMethod === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(
        `Unsupported ZIP compression method ${compressionMethod} for "${fileName}".`,
      );
    }

    entries.set(fileName, data);
  }

  return entries;
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        return match;
      }
    }
  });
}

function extractTextNodes(xml: string): string {
  const parts: string[] = [];
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('');
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    strings.push(extractTextNodes(m[1]));
  }
  return strings;
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function getAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}="([^"]*)"`);
  const m = re.exec(attrs);
  return m ? decodeXmlEntities(m[1]) : null;
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const rowBody = rowMatch[1];
    const cells: string[] = [];
    let nextCol = 0;

    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const inner = cellMatch[2] ?? '';

      const ref = getAttr(attrs, 'r');
      let colIdx = nextCol;
      if (ref) {
        const colLetters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase();
        if (colLetters) {
          colIdx = columnLettersToIndex(colLetters);
        }
      }
      nextCol = colIdx + 1;

      const cellType = getAttr(attrs, 't') ?? '';
      let value = '';

      if (cellType === 'inlineStr') {
        value = extractTextNodes(inner);
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawVal, 10);
          value = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? '') : '';
        } else if (cellType === 'b') {
          value = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = rawVal;
        }
      }

      while (cells.length <= colIdx) {
        cells.push('');
      }
      cells[colIdx] = value;
    }

    if (cells.some((c) => c.trim().length > 0)) {
      rows.push(cells);
    }
  }

  return rows;
}

function resolveWorksheetPaths(entries: Map<string, Buffer>): string[] {
  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8');

  if (workbookXml && relsXml) {
    const relTargets = new Map<string, string>();
    const relRe = /<Relationship\b([^>]*?)\/?>/g;
    let relMatch: RegExpExecArray | null;
    while ((relMatch = relRe.exec(relsXml)) !== null) {
      const id = getAttr(relMatch[1], 'Id');
      const target = getAttr(relMatch[1], 'Target');
      if (id && target) {
        const normalized = target.replace(/^\/+/, '').startsWith('xl/')
          ? target.replace(/^\/+/, '')
          : `xl/${target.replace(/^\/+/, '')}`;
        relTargets.set(id, normalized);
      }
    }

    const orderedPaths: string[] = [];
    const sheetRe = /<sheet\b([^>]*?)\/?>/g;
    let sheetMatch: RegExpExecArray | null;
    while ((sheetMatch = sheetRe.exec(workbookXml)) !== null) {
      const rId = getAttr(sheetMatch[1], 'r:id');
      const target = rId ? relTargets.get(rId) : undefined;
      if (target && entries.has(target)) {
        orderedPaths.push(target);
      }
    }
    if (orderedPaths.length > 0) {
      return orderedPaths;
    }
  }

  return Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(/\d+/.exec(a)?.[0] ?? '0', 10);
      const nb = Number.parseInt(/\d+/.exec(b)?.[0] ?? '0', 10);
      return na - nb;
    });
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Converts all non-empty worksheets of an `.xlsx` workbook into a stacked CSV string
 * (each sheet separated by a blank line) so existing CSV importers can parse it directly.
 */
export function xlsxToCsv(buf: Buffer): string {
  const entries = readZipEntries(buf);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
  const sheetPaths = resolveWorksheetPaths(entries);

  if (sheetPaths.length === 0) {
    throw new Error('No worksheets found in .xlsx workbook.');
  }

  const sheetBlocks: string[] = [];
  for (const sheetPath of sheetPaths) {
    const xml = entries.get(sheetPath)?.toString('utf8');
    if (!xml) continue;
    const rows = parseWorksheetRows(xml, sharedStrings);
    if (rows.length === 0) continue;
    sheetBlocks.push(rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n'));
  }

  if (sheetBlocks.length === 0) {
    throw new Error('The .xlsx workbook contains no non-empty rows.');
  }

  return sheetBlocks.join('\n\n');
}
