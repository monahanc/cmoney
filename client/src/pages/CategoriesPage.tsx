import { useState } from 'react';
import { FolderTree, Pencil, Plus, Tag as TagIcon, Trash2, X } from 'lucide-react';
import { formatCents } from '@shared/format';
import { CATEGORY_COLORS, type CategoryDto, type CategoryKind, type TagDto } from '@shared/types';
import { api } from '../lib/api';

interface CategoriesPageProps {
  categories: CategoryDto[];
  tags: TagDto[];
  onRefresh: () => void;
  onViewCategoryTransactions: (categoryId: number) => void;
  onViewTagTransactions: (tagId: number) => void;
}

const KINDS: Array<{ value: CategoryKind; label: string }> = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'uncategorized', label: 'Uncategorized' },
];

export function CategoriesPage({
  categories,
  tags,
  onRefresh,
  onViewCategoryTransactions,
  onViewTagTransactions,
}: CategoriesPageProps) {
  const [tab, setTab] = useState<'categories' | 'tags'>('categories');
  const [error, setError] = useState<string | null>(null);

  // Category modal state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<CategoryDto | null>(null);
  const [catName, setCatName] = useState('');
  const [catParentId, setCatParentId] = useState<string>('');
  const [catKind, setCatKind] = useState<CategoryKind>('expense');
  const [catColor, setCatColor] = useState<string>(CATEGORY_COLORS[0]);
  const [saving, setSaving] = useState(false);

  // Tag form state
  const [tagName, setTagName] = useState('');
  const [tagColor, setTagColor] = useState<string>(CATEGORY_COLORS[0]);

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

  const openCreateCategory = (defaultParentId?: number) => {
    setEditingCat(null);
    setCatName('');
    setCatParentId(defaultParentId ? String(defaultParentId) : '');
    const parent = categories.find((c) => c.id === defaultParentId);
    setCatKind(parent?.kind ?? 'expense');
    setCatColor(parent?.color ?? CATEGORY_COLORS[0]);
    setError(null);
    setCatModalOpen(true);
  };

  const openEditCategory = (cat: CategoryDto) => {
    setEditingCat(cat);
    setCatName(cat.name);
    setCatParentId(cat.parentId ? String(cat.parentId) : '');
    setCatKind(cat.kind);
    setCatColor(cat.color);
    setError(null);
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: catName.trim(),
        parentId: catParentId ? Number(catParentId) : null,
        kind: catKind,
        color: catColor,
      };
      if (editingCat) {
        await api.updateCategory(editingCat.id, payload);
      } else {
        await api.createCategory(payload);
      }
      setCatModalOpen(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save category');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCategory = async (cat: CategoryDto) => {
    if (
      !window.confirm(
        `Delete category "${cat.fullName}"? Existing transactions will move to Uncategorized.`,
      )
    ) {
      return;
    }
    try {
      await api.deleteCategory(cat.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete category');
    }
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createTag({ name: tagName.trim(), color: tagColor });
      setTagName('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create tag');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTag = async (tag: TagDto) => {
    if (!window.confirm(`Delete tag "#${tag.name}"?`)) return;
    try {
      await api.deleteTag(tag.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete tag');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Categories &amp; Tags
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Organize hierarchical spending categories and flexible custom tags
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            <button
              type="button"
              onClick={() => setTab('categories')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[38px] ${
                tab === 'categories'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5" />
              Categories ({categories.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('tags')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[38px] ${
                tab === 'tags' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <TagIcon className="w-3.5 h-3.5" />
              Tags ({tags.length})
            </button>
          </div>

          {tab === 'categories' && (
            <button
              type="button"
              onClick={() => openCreateCategory()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              New Category
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {tab === 'categories' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {parents.map((parent) => {
            const children = (childrenByParent.get(parent.id) ?? []).sort((a, b) =>
              a.name.localeCompare(b.name),
            );
            const totalTxns =
              parent.transactionCount + children.reduce((s, c) => s + c.transactionCount, 0);
            const totalSpent =
              parent.totalSpentCents + children.reduce((s, c) => s + c.totalSpentCents, 0);
            const isSystem = parent.fullName === 'Uncategorized' || parent.fullName === 'Transfer';

            return (
              <div
                key={parent.id}
                className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0"
                      style={{ backgroundColor: parent.color }}
                    />
                    <button
                      type="button"
                      onClick={() => onViewCategoryTransactions(parent.id)}
                      className="font-semibold text-slate-900 hover:text-blue-600 truncate text-left"
                    >
                      {parent.name}
                    </button>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[10px] font-semibold uppercase text-slate-500">
                      {parent.kind}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-xs text-slate-400 tabular-nums mr-1">
                      {totalTxns} txns · {formatCents(totalSpent)}
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateCategory(parent.id)}
                      title="Add subcategory"
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditCategory(parent)}
                      title="Edit category"
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    {!isSystem && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCategory(parent)}
                        title="Delete category"
                        className="p-2 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {children.length > 0 && (
                  <div className="pl-5 border-l-2 border-slate-100 space-y-1.5">
                    {children.map((ch) => (
                      <div
                        key={ch.id}
                        className="flex items-center justify-between gap-2 py-1 px-2 rounded-lg hover:bg-slate-50 text-sm"
                      >
                        <button
                          type="button"
                          onClick={() => onViewCategoryTransactions(ch.id)}
                          className="text-slate-700 hover:text-blue-600 truncate text-left"
                        >
                          {ch.name}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-xs text-slate-400 tabular-nums">
                            {ch.transactionCount} · {formatCents(ch.totalSpentCents)}
                          </span>
                          <button
                            type="button"
                            onClick={() => openEditCategory(ch)}
                            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCategory(ch)}
                            className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-4 max-w-2xl">
          <form
            onSubmit={handleCreateTag}
            className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
          >
            <div className="flex-1">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                New Tag Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g. japan-trip, reimbursable, tax-deductible"
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Color
              </label>
              <div className="flex items-center gap-1.5 py-1.5">
                {CATEGORY_COLORS.slice(0, 7).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setTagColor(c)}
                    className={`w-7 h-7 rounded-full transition-transform ${
                      tagColor === c ? 'ring-2 ring-offset-2 ring-slate-900 scale-110' : ''
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Select color ${c}`}
                  />
                ))}
              </div>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 min-h-[44px]"
            >
              Add Tag
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 shadow-xs">
            {tags.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-400">
                No tags yet. Add one above to label trips, reimbursements, or projects.
              </p>
            ) : (
              tags.map((tag) => (
                <div key={tag.id} className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onViewTagTransactions(tag.id)}
                    className="flex items-center gap-2.5 text-sm font-semibold text-slate-900 hover:text-blue-600"
                  >
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                    #{tag.name}
                    <span className="text-xs font-normal text-slate-400 tabular-nums">
                      ({tag.transactionCount ?? 0} txns)
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteTag(tag)}
                    className="p-2 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    aria-label={`Delete ${tag.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Category Modal */}
      {catModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <div className="fixed inset-0" onClick={() => setCatModalOpen(false)} />
          <div className="relative z-10 w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingCat ? 'Edit Category' : 'New Category'}
              </h3>
              <button
                type="button"
                onClick={() => setCatModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCategory} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="e.g. Coffee Shops"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Parent Category
                  </label>
                  <select
                    value={catParentId}
                    onChange={(e) => setCatParentId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                  >
                    <option value="">None (Top-level)</option>
                    {parents
                      .filter((p) => p.id !== editingCat?.id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Type
                  </label>
                  <select
                    value={catKind}
                    onChange={(e) => setCatKind(e.target.value as CategoryKind)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                  >
                    {KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Color
                </label>
                <div className="flex flex-wrap gap-2">
                  {CATEGORY_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setCatColor(c)}
                      className={`w-7 h-7 rounded-full transition-transform ${
                        catColor === c ? 'ring-2 ring-offset-2 ring-slate-900 scale-110' : ''
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCatModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 min-h-[44px]"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
