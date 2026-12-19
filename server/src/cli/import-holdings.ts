import fs from 'node:fs';
import path from 'node:path';
import { formatCents } from '../../../shared/format.js';
import { getDb, getDefaultDbPath } from '../db/database.js';
import { isXlsxBuffer } from '../importers/xlsx.js';
import { commitHoldingsImport } from '../services/investments-service.js';

function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Usage: pnpm import:holdings <holdings1.csv|xlsx> [holdings2.csv|xlsx ...]');
    process.exit(1);
  }

  const db = getDb();
  console.log(`Database: ${getDefaultDbPath()}`);

  for (const filePath of files) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      console.error(`File not found: ${resolved}`);
      process.exit(1);
    }
    const raw = fs.readFileSync(resolved);
    const isBinaryXlsx = isXlsxBuffer(raw) || resolved.toLowerCase().endsWith('.xlsx');
    const res = commitHoldingsImport(db, {
      content: isBinaryXlsx ? raw.toString('base64') : raw.toString('utf8'),
      encoding: isBinaryXlsx ? 'base64' : 'utf8',
      filename: path.basename(resolved),
    });

    console.log(`\nImported ${path.basename(resolved)} via [${res.importerId}]`);
    console.log(`  Holdings imported: ${res.totalHoldingsImported}`);
    console.log(`  Total value:       ${formatCents(res.totalValueCents)}`);
    console.log(`  Accounts created:  ${res.accountsCreated}`);
    console.log(`  Snapshots replaced:${res.snapshotsReplaced}`);
    for (const s of res.snapshots) {
      console.log(
        `    - ${s.accountName} (${s.asOfDate}): ${s.holdingsCount} holdings, ${formatCents(s.totalValueCents)}`,
      );
    }
    if (res.warnings.length > 0) {
      console.log(`  Warnings: ${res.warnings.join('; ')}`);
    }
  }
}

main();
