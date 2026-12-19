import type { ImporterInfo } from '../../../shared/types.js';
import { chaseCreditImporter } from './chaseCredit.js';
import { etradeActivityImporter } from './etradeActivity.js';
import { fidelity401kTransactionsImporter } from './fidelity401kTransactions.js';
import { schwabTransactionsImporter } from './schwabTransactions.js';
import { simplifiCsvImporter } from './simplifi.js';
import type { TransactionImporter } from './types.js';
import { usbankAdvisorsActivitiesImporter } from './usbankAdvisorsActivities.js';
import { usbankBankingImporter } from './usbankBanking.js';

/**
 * Unified registry of ALL transaction/activity CSV importers (both Banking & Investments).
 * Order matters for auto-detection: specific brokerage headers before generic Simplifi fallback.
 */
const IMPORTERS: TransactionImporter[] = [
  simplifiCsvImporter,
  chaseCreditImporter,
  usbankBankingImporter,
  schwabTransactionsImporter,
  usbankAdvisorsActivitiesImporter,
  fidelity401kTransactionsImporter,
  etradeActivityImporter,
];

export function listImporters(): ImporterInfo[] {
  return IMPORTERS.map((imp) => ({
    id: imp.id,
    label: imp.label,
    description: imp.description,
    fileExtensions: imp.fileExtensions,
  }));
}

export function getImporter(id: string): TransactionImporter | undefined {
  return IMPORTERS.find((imp) => imp.id === id);
}

export function detectImporter(content: string, filename?: string): TransactionImporter | undefined {
  for (const imp of IMPORTERS) {
    if (imp.detect(content, filename)) {
      return imp;
    }
  }
  return undefined;
}
