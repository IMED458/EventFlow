import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { num } from '../lib/num';

export const TicketCategoriesPage: React.FC = () => {
  const { selectedEventId, gates, zones, apiFetch, can, t, lang, showToast } = useApp();
  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<Array<Record<string, any>>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Record<string, any> | null>(null);

  const [form, setForm] = useState({
    name: '',
    color: '#4F46E5',
    description: '',
    totalQuantity: 100,
    priceGel: 0,
    maxAdmissionsPerPass: 1,
    allowReentry: false,
    allowedGateIds: [] as string[],
    allowedZoneIds: [] as string[],
    templateId: '',
    isActive: true,
  });

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const [catRes, tplRes] = await Promise.all([
      apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
      apiFetch<{ templates: Array<Record<string, any>> }>(`/events/${selectedEventId}/templates`),
    ]);
    setCategories(catRes.categories);
    setTemplates(tplRes.templates);
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      name: '',
      color: '#4F46E5',
      description: '',
      totalQuantity: 100,
      priceGel: 0,
      maxAdmissionsPerPass: 1,
      allowReentry: false,
      allowedGateIds: gates.map((g) => String(g.id)),
      allowedZoneIds: zones.filter((z) => !z.is_restricted).map((z) => String(z.id)),
      templateId: templates[0]?.id || '',
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (cat: Record<string, any>) => {
    setEditing(cat);
    setForm({
      name: cat.name,
      color: cat.color || '#4F46E5',
      description: cat.description || '',
      totalQuantity: cat.total_quantity,
      priceGel: cat.price_gel || 0,
      maxAdmissionsPerPass: cat.max_admissions_per_pass || 1,
      allowReentry: cat.allow_reentry === 1,
      allowedGateIds: JSON.parse(cat.allowed_gate_ids_json || '[]'),
      allowedZoneIds: JSON.parse(cat.allowed_zone_ids_json || '[]'),
      templateId: cat.template_id || '',
      isActive: cat.is_active === 1,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...form,
        templateId: form.templateId || null,
      };
      if (editing) {
        await apiFetch(`/events/${selectedEventId}/categories/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(lang === 'ka' ? 'კატეგორია განახლდა' : 'Category updated', 'success');
      } else {
        await apiFetch(`/events/${selectedEventId}/categories`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast(lang === 'ka' ? 'კატეგორია შეიქმნა' : 'Category created', 'success');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error saving category', 'error');
    }
  };

  const toggleArr = (arr: string[], id: string) =>
    arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold">{t.nav.categories}</h2>
          <p className="text-xs text-slate-500">
            {lang === 'ka'
              ? 'მართეთ ბილეთების კვოტები, ფასები, გეითები და VIP ზონის წვდომა'
              : 'Configure quotas, pricing, gates, and zone access per ticket category'}
          </p>
        </div>
        {can('category:manage') && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'ka' ? 'ახალი კატეგორია' : 'New Category'}</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {categories.map((c) => {
          const remaining = Math.max(0, Number(c.total_quantity) - Number(c.active_issued));
          const pct = c.total_quantity > 0 ? Math.min(100, Math.round((c.active_issued / c.total_quantity) * 100)) : 0;
          return (
            <div key={c.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: c.color }} />
                    <h3 className="font-bold text-base">{c.name}</h3>
                  </div>
                  {can('category:manage') && (
                    <button
                      type="button"
                      aria-label={`Edit ${c.name}`}
                      onClick={() => openEdit(c)}
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-slate-500 line-clamp-2">{c.description || '—'}</p>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between text-xs tabular-nums">
                  <span className="text-slate-500">{lang === 'ka' ? 'გაცემული / ლიმიტი' : 'Issued / Total'}</span>
                  <span className="font-semibold">{c.active_issued} / {c.total_quantity}</span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: c.color }} />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-2 text-xs tabular-nums">
                  <div>
                    <span className="text-slate-400 block">{lang === 'ka' ? 'დარჩენილი' : 'Remaining'}</span>
                    <span className="font-semibold">{remaining}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">{lang === 'ka' ? 'შესული' : 'Checked-in'}</span>
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">{c.checked_in_people}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">{lang === 'ka' ? 'ფასი' : 'Price'}</span>
                    <span className="font-semibold">{c.price_gel > 0 ? `${c.price_gel} ₾` : lang === 'ka' ? 'უფასო' : 'Free'}</span>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {modalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form onSubmit={handleSave} className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">
                {editing ? (lang === 'ka' ? 'კატეგორიის რედაქტირება' : 'Edit Category') : lang === 'ka' ? 'ახალი კატეგორია' : 'New Category'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დასახელება' : 'Name'}</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ფერი' : 'Color'}</label>
                <input
                  type="color"
                  value={form.color}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                  className="w-full h-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1 py-1"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სრული რაოდენობა' : 'Total Quantity'}</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.totalQuantity}
                  onChange={(e) => setForm({ ...form, totalQuantity: num(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ფასი (GEL)' : 'Price (GEL)'}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.priceGel}
                  onChange={(e) => setForm({ ...form, priceGel: num(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'მაქს. დაშვება 1 ბილეთზე' : 'Max Admissions/Pass'}</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={form.maxAdmissionsPerPass}
                  onChange={(e) => setForm({ ...form, maxAdmissionsPerPass: num(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'მოსაწვევის შაბლონი' : 'Invitation Template'}</label>
                <select
                  value={form.templateId}
                  onChange={(e) => setForm({ ...form, templateId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="">—</option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'აღწერა' : 'Description'}</label>
                <input
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <p className="text-xs font-medium mb-1.5">{lang === 'ka' ? 'დაშვებული ზონები' : 'Permitted Zones'}</p>
                <div className="space-y-1.5">
                  {zones.map((z) => (
                    <label key={String(z.id)} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={form.allowedZoneIds.includes(String(z.id))}
                        onChange={() => setForm({ ...form, allowedZoneIds: toggleArr(form.allowedZoneIds, String(z.id)) })}
                      />
                      <span>{String(z.name)}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-xs font-medium mb-1.5">{lang === 'ka' ? 'დაშვებული გეითები' : 'Permitted Gates'}</p>
                <div className="space-y-1.5">
                  {gates.map((g) => (
                    <label key={String(g.id)} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={form.allowedGateIds.includes(String(g.id))}
                        onChange={() => setForm({ ...form, allowedGateIds: toggleArr(form.allowedGateIds, String(g.id)) })}
                      />
                      <span>{String(g.name)}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2 flex gap-6 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={form.allowReentry}
                    onChange={(e) => setForm({ ...form, allowReentry: e.target.checked })}
                  />
                  <span>{lang === 'ka' ? 'ხელახალი შესვლა (Re-entry)' : 'Allow Re-entry'}</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  />
                  <span>{t.common.active}</span>
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm">
                {t.common.cancel}
              </button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
