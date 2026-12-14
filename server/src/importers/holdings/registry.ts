import type { ImporterInfo } from '../../../../shared/types.js';
import { fidelityPositionsImporter } from './fidelity.js';
import { schwabPositionsImporter } from './schwab.js';
import { stockPlanImporter } from './stockPlan.js';
import type { HoldingsImporter } from './types.js';
import { usbankAdvisorsImporter } from './usbankAdvisors.js';

/**
 * Central registry of brokerage holdings importers.
 * Order matters for auto-detection: specific headers/footers first.
 */
const HOLDINGS_IMPORTERS: HoldingsImporter[] = [
  schwabPositionsImporter,
  stockPlanImporter,
  usbankAdvisorsImporter,
  fidelityPositionsImporter,
];

export function listHoldingsImporters(): ImporterInfo[] {
  return HOLDINGS_IMPORTERS.map((imp) => imp.info);
}

export function getHoldingsImporter(id: string): HoldingsImporter | undefined {
  return HOLDINGS_IMPORTERS.find((imp) => imp.info.id === id);
}

export function detectHoldingsImporter(
  content: string,
  filename?: string,
): HoldingsImporter | undefined {
  for (const imp of HOLDINGS_IMPORTERS) {
    if (imp.detect(content, filename)) {
      return imp;
    }
  }
  return undefined;
}
