import type { CategoryDto } from '@shared/types';

interface CategorySelectProps {
  categories: CategoryDto[];
  value: number | null;
  onChange: (categoryId: number | null) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
  ariaLabel?: string;
}

export function CategorySelect({
  categories,
  value,
  onChange,
  allowEmpty = false,
  emptyLabel = 'All categories',
  className = '',
  ariaLabel = 'Category',
}: CategorySelectProps) {
  const parents = categories
    .filter((c) => c.parentId === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  const childrenByParent = new Map<number, CategoryDto[]>();
  for (const cat of categories) {
    if (cat.parentId !== null) {
      const list = childrenByParent.get(cat.parentId) ?? [];
      list.push(cat);
      childrenByParent.set(cat.parentId, list);
    }
  }

  return (
    <select
      aria-label={ariaLabel}
      value={value ?? ''}
      onChange={(e) => {
        const raw = e.target.value;
        onChange(raw === '' ? null : Number(raw));
      }}
      className={
        className ||
        'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20'
      }
    >
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {parents.map((parent) => {
        const children = (childrenByParent.get(parent.id) ?? []).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        if (children.length === 0) {
          return (
            <option key={parent.id} value={parent.id}>
              {parent.name}
            </option>
          );
        }
        return (
          <optgroup key={parent.id} label={parent.name}>
            <option value={parent.id}>{parent.name} (General)</option>
            {children.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {parent.name}: {ch.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}
