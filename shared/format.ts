const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const compactCurrencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

export function formatCents(
  cents: number,
  options: { showPlus?: boolean; compact?: boolean; absolute?: boolean } = {},
): string {
  const value = options.absolute ? Math.abs(cents) : cents;
  const dollars = value / 100;
  const formatted = options.compact
    ? compactCurrencyFormatter.format(dollars)
    : currencyFormatter.format(dollars);
  if (options.showPlus && value > 0) {
    return `+${formatted}`;
  }
  return formatted;
}

/**
 * Parses a decimal string or number (e.g. "-37.35", "$1,200.50", " 493.41") into exact integer cents.
 */
export function parseAmountToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new Error(`Invalid numeric amount: ${input}`);
    }
    return Math.round(input * 100);
  }
  const cleaned = input.trim().replace(/[$,\s]/g, '');
  if (!cleaned) {
    throw new Error('Empty amount string');
  }
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    throw new Error(`Invalid amount format: "${input}"`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const whole = Number.parseInt(match[2], 10);
  const fracRaw = match[3] ?? '';
  const fracPadded = (fracRaw + '00').slice(0, 2);
  let cents = whole * 100 + Number.parseInt(fracPadded, 10);
  if (fracRaw.length > 2 && Number.parseInt(fracRaw[2], 10) >= 5) {
    cents += 1;
  }
  return sign * cents;
}

export function formatIsoDateShort(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const dt = new Date(Date.UTC(year, month, day));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function formatMonthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (!y || !m) return yearMonth;
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  }).format(dt);
}
