import type { ImporterInfo } from '../../../shared/types.js';
import { simplifiCsvImporter } from './simplifi.js';
import type { TransactionImporter } from './types.js';

/**
 * Central registry of transaction importers.
 * Add institution-specific CSV/OFX/QFX adapters here as you expand cmoney.
 */
const IMPORTERS: TransactionImporter[] = [simplifiCsvImporter];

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
