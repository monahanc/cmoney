import type { LedgerAccountClass, LedgerAccountDto } from '@shared/types';

interface LedgerAccountSelectProps {
  accounts: LedgerAccountDto[];
  value: number | string;
  onChange: (accountId: number | null) => void;
  placeholder?: string;
  allowedClasses?: LedgerAccountClass[];
  excludeSystem?: boolean;
  className?: string;
  ariaLabel?: string;
}

const GROUP_ORDER: Array<{ cls: LedgerAccountClass; label: string }> = [
  { cls: 'expense', label: 'Expenses' },
  { cls: 'income', label: 'Income' },
  { cls: 'asset', label: 'Assets' },
  { cls: 'liability', label: 'Liabilities' },
  { cls: 'equity', label: 'Equity' },
];

export function LedgerAccountSelect({
  accounts,
  value,
  onChange,
  placeholder = 'Select account…',
  allowedClasses,
  excludeSystem = false,
  className = '',
  ariaLabel,
}: LedgerAccountSelectProps) {
  const filtered = accounts.filter((a) => {
    if (excludeSystem && a.isSystem) return false;
    if (allowedClasses && !allowedClasses.includes(a.accountClass)) return false;
    return true;
  });

  return (
    <select
      aria-label={ariaLabel}
      value={value === null || value === undefined ? '' : String(value)}
      onChange={(e) => {
        const v = e.target.value;
        onChange(v ? Number(v) : null);
      }}
      className={
        className ||
        'w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 min-h-[44px]'
      }
    >
      <option value="">{placeholder}</option>
      {GROUP_ORDER.map(({ cls, label }) => {
        const items = filtered
          .filter((a) => a.accountClass === cls)
          .sort((a, b) => a.fullName.localeCompare(b.fullName));
        if (items.length === 0) return null;
        return (
          <optgroup key={cls} label={label}>
            {items.map((a) => (
              <option key={a.id} value={a.id}>
                {a.fullName}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}
