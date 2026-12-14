import fs from 'node:fs';
import path from 'node:path';
import { getDb, getDefaultDbPath } from '../db/database.js';
import { commitImport } from '../services/import-service.js';

function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Usage: pnpm import:tx <file1.csv> [file2.csv ...]');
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
    const content = fs.readFileSync(resolved, 'utf8');
    const res = commitImport(db, {
      content,
      filename: path.basename(resolved),
      applyRules: true,
    });

    console.log(`\nImported ${res.batch.filename} via [${res.batch.sourceType}] (batch #${res.batch.id})`);
    console.log(`  Rows total:         ${res.batch.rowsTotal}`);
    console.log(`  Rows imported:      ${res.batch.rowsImported}`);
    console.log(`  Rows skipped (dup): ${res.batch.rowsSkipped}`);
    console.log(`  Accounts created:   ${res.accountsCreated}`);
    console.log(`  Categories created: ${res.categoriesCreated}`);
    console.log(`  Transfers matched:  ${res.transfersMatched}`);
    if (res.warnings.length > 0) {
      console.log(`  Warnings (${res.warnings.length}): ${res.warnings.slice(0, 5).join('; ')}`);
    }
  }
}

main();
