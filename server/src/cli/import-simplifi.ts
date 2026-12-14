import fs from 'node:fs';
import path from 'node:path';
import { getDb, getDefaultDbPath } from '../db/database.js';
import { commitImport } from '../services/import-service.js';

function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Usage: pnpm import:simplifi "<path-to-simplifi-export.csv>"');
    process.exit(1);
  }

  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    console.error(`File not found: ${resolved}`);
    process.exit(1);
  }

  const content = fs.readFileSync(resolved, 'utf8');
  const db = getDb();
  const result = commitImport(db, {
    content,
    filename: path.basename(resolved),
    importerId: 'simplifi_csv',
    applyRules: true,
  });

  console.log(`Database: ${getDefaultDbPath()}`);
  console.log(`Imported batch #${result.batch.id} (${result.batch.filename})`);
  console.log(`  Rows total:         ${result.batch.rowsTotal}`);
  console.log(`  Rows imported:      ${result.batch.rowsImported}`);
  console.log(`  Rows skipped (dup): ${result.batch.rowsSkipped}`);
  console.log(`  Accounts created:   ${result.accountsCreated}`);
  console.log(`  Categories created: ${result.categoriesCreated}`);
  console.log(`  Transfers matched:  ${result.transfersMatched}`);
  console.log(`  Rules applied:      ${result.rulesApplied}`);
  if (result.warnings.length > 0) {
    console.log(`  Warnings (${result.warnings.length}):`);
    for (const w of result.warnings.slice(0, 10)) {
      console.log(`    - ${w}`);
    }
  }
}

main();
