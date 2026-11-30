import React, { useCallback, useEffect, useState } from 'react';
import { DoorOpen, Plus, Shield } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const AccessControlPage: React.FC = () => {
  const { selectedEventId, gates, zones, refreshEventContext, apiFetch, lang, showToast } = useApp();
  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [zoneLogs, setZoneLogs] = useState<Array<Record<string, any>>>([]);
  const [newZone, setNewZone] = useState({ name: '', code: '', capacity: 200, isRestricted: true });
  const [newGate, setNewGate] = useState({ name: '', code: '', gateType: 'vip', zoneId: '' });

  const load = useCallback(async () => {
    if (!selectedEventId) return;
    const [catRes, logRes] = await Promise.all([
      apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
      apiFetch<{ zoneLogs: Array<Record<string, any>> }>(`/events/${selectedEventId}/checkin/logs`),
    ]);
    setCategories(catRes.categories);
    setZoneLogs(logRes.zoneLogs);
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleCategoryZone = async (cat: Record<string, any>, zoneId: string) => {
    const current: string[] = JSON.parse(cat.allowed_zone_ids_json || '[]');
    const next = current.includes(zoneId)
      ? current.filter((z) => z !== zoneId)
      : [...current, zoneId];
    try {
      await apiFetch(`/events/${selectedEventId}/categories/${cat.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ allowedZoneIds: next }),
      });
      await load();
      showToast(lang === 'ka' ? 'ზონის წვდომა განახლდა' : 'Zone permission updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/events/${selectedEventId}/zones`, {
        method: 'POST',
        body: JSON.stringify(newZone),
      });
      setNewZone({ name: '', code: '', capacity: 200, isRestricted: true });
      await refreshEventContext();
      showToast(lang === 'ka' ? 'ზონა დაემატა' : 'Access zone added', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleAddGate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/events/${selectedEventId}/gates`, {
        method: 'POST',
        body: JSON.stringify({ ...newGate, zoneId: newGate.zoneId || null }),
      });
      setNewGate({ name: '', code: '', gateType: 'vip', zoneId: '' });
      await refreshEventContext();
      showToast(lang === 'ka' ? 'შესასვლელი გეითი დაემატა' : 'Entry gate added', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Category x Zone Matrix */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <Shield className="w-4 h-4 text-indigo-600" />
          <h2 className="text-base font-bold">
            {lang === 'ka' ? 'ბილეთის კატეგორიებისა და ზონების წვდომის მატრიცა' : 'Pass Type × Access Zone Matrix'}
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{lang === 'ka' ? 'კატეგორია' : 'Pass Category'}</th>
                {zones.map((z) => (
                  <th key={String(z.id)} className="px-4 py-3 text-center">
                    <div>{String(z.name)}</div>
                    <div className="text-[10px] font-mono text-slate-400">
                      {z.is_restricted ? 'RESTRICTED' : 'OPEN'}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {categories.map((cat) => {
                const allowed: string[] = JSON.parse(cat.allowed_zone_ids_json || '[]');
                return (
                  <tr key={cat.id}>
                    <td className="px-5 py-3 font-semibold flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: cat.color }} />
                      <span>{cat.name}</span>
                    </td>
                    {zones.map((z) => {
                      const zId = String(z.id);
                      const checked = allowed.includes(zId);
                      return (
                        <td key={zId} className="px-4 py-3 text-center">
                          <input
                            type="checkbox"
                            aria-label={`${cat.name} access to ${z.name}`}
                            checked={checked}
                            onChange={() => toggleCategoryZone(cat, zId)}
                            className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Zones & Gates Creation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h3 className="text-sm font-bold">{lang === 'ka' ? 'წვდომის ზონები' : 'Access Zones'}</h3>
          <div className="space-y-2 text-xs">
            {zones.map((z) => (
              <div key={String(z.id)} className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <span className="font-semibold">{String(z.name)}</span>
                  <span className="ml-2 font-mono text-slate-400">{String(z.code)}</span>
                </div>
                <span className="font-mono tabular-nums">{Number(z.capacity)}</span>
              </div>
            ))}
          </div>
          <form onSubmit={handleAddZone} className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2">
            <input
              required
              placeholder={lang === 'ka' ? 'ზონის სახელი' : 'Zone name'}
              value={newZone.name}
              onChange={(e) => setNewZone({ ...newZone, name: e.target.value })}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
            />
            <input
              required
              placeholder="CODE"
              value={newZone.code}
              onChange={(e) => setNewZone({ ...newZone, code: e.target.value })}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
            />
            <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white">
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'დამატება' : 'Add Zone'}</span>
            </button>
          </form>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <DoorOpen className="w-4 h-4 text-slate-400" />
            <span>{lang === 'ka' ? 'შესასვლელი გეითები' : 'Entry Gates'}</span>
          </h3>
          <div className="space-y-2 text-xs">
            {gates.map((g) => (
              <div key={String(g.id)} className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <span className="font-semibold">{String(g.name)}</span>
                  <span className="ml-2 font-mono text-slate-400">{String(g.code)}</span>
                </div>
                <span className="text-slate-500">{String(g.gate_type)}</span>
              </div>
            ))}
          </div>
          <form onSubmit={handleAddGate} className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2">
            <input
              required
              placeholder={lang === 'ka' ? 'გეითის სახელი' : 'Gate name'}
              value={newGate.name}
              onChange={(e) => setNewGate({ ...newGate, name: e.target.value })}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
            />
            <select
              value={newGate.zoneId}
              onChange={(e) => setNewGate({ ...newGate, zoneId: e.target.value })}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs"
            >
              <option value="">Zone...</option>
              {zones.map((z) => (
                <option key={String(z.id)} value={String(z.id)}>{String(z.name)}</option>
              ))}
            </select>
            <button
              type="submit"
              onClick={() => {
                if (!newGate.code && newGate.name) {
                  setNewGate((prev) => ({ ...prev, code: prev.name.slice(0, 6).toUpperCase().replace(/\s+/g, '') }));
                }
              }}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'დამატება' : 'Add Gate'}</span>
            </button>
          </form>
        </div>
      </div>

      {/* Zone Access Activity Log */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-bold">{lang === 'ka' ? 'VIP / ბექსთეიჯ ზონების ჟურნალი' : 'Zone Checkpoint Activity Log'}</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'დრო' : 'Time'}</th>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'ზონა' : 'Zone'}</th>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'სტუმარი / ბილეთი' : 'Guest / Pass'}</th>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'მიმართულება' : 'Direction'}</th>
                <th className="px-4 py-2.5">{lang === 'ka' ? 'შედეგი' : 'Result'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {zoneLogs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 font-mono tabular-nums">{new Date(l.created_at).toLocaleString('en-GB')}</td>
                  <td className="px-4 py-2.5 font-medium">{l.zone_name}</td>
                  <td className="px-4 py-2.5">{l.guest_name || l.ticket_number}</td>
                  <td className="px-4 py-2.5">{l.direction}</td>
                  <td className="px-4 py-2.5 font-semibold">
                    <span className={l.result === 'granted' ? 'text-emerald-600' : 'text-red-600'}>
                      {l.result}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
