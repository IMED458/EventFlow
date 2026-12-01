import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Download,
  Edit2,
  FileSpreadsheet,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { splitFullName } from '../lib/phone';
import { num } from '../lib/num';

export const GuestListPage: React.FC = () => {
  const { selectedEventId, apiFetch, can, t, lang, showToast, confirmAction } = useApp();

  const [guests, setGuests] = useState<Array<Record<string, any>>>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [lists, setLists] = useState<Array<Record<string, any>>>([]);
  const [categories, setCategories] = useState<Array<Record<string, any>>>([]);
  const [q, setQ] = useState('');
  const [selectedListId, setSelectedListId] = useState('');
  const [vipOnly, setVipOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [guestModalOpen, setGuestModalOpen] = useState(false);
  const [editingGuest, setEditingGuest] = useState<Record<string, any> | null>(null);
  const [listModalOpen, setListModalOpen] = useState(false);
  const [qrPreview, setQrPreview] = useState<{ guestName: string; ticketNumber: string; dataUrl: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const [guestForm, setGuestForm] = useState({
    fullName: '',
    phone: '',
    email: '',
    company: '',
    notes: '',
    isVip: false,
    guestListId: '',
    categoryId: '',
    allowedAttendees: 1,
    issueQrImmediately: true,
  });

  const [newListForm, setNewListForm] = useState({
    name: '',
    description: '',
    defaultCategoryId: '',
  });

  const loadMetadata = useCallback(async () => {
    if (!selectedEventId) return;
    const [glRes, catRes] = await Promise.all([
      apiFetch<{ guestLists: Array<Record<string, any>> }>(`/events/${selectedEventId}/guest-lists`),
      apiFetch<{ categories: Array<Record<string, any>> }>(`/events/${selectedEventId}/categories`),
    ]);
    setLists(glRes.guestLists);
    setCategories(catRes.categories);
  }, [selectedEventId, apiFetch]);

  const loadGuests = useCallback(async () => {
    if (!selectedEventId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '50',
      });
      if (q.trim()) params.set('q', q.trim());
      if (selectedListId) params.set('listId', selectedListId);
      if (vipOnly) params.set('vipOnly', 'true');

      const res = await apiFetch<{ guests: Array<Record<string, any>>; total: number }>(
        `/events/${selectedEventId}/guests?${params.toString()}`
      );
      setGuests(res.guests);
      setTotal(res.total);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load guests', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedEventId, page, q, selectedListId, vipOnly, apiFetch, showToast]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadGuests();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadGuests]);

  const openAddGuest = () => {
    setEditingGuest(null);
    setGuestForm({
      fullName: '',
      phone: '',
      email: '',
      company: '',
      notes: '',
      isVip: false,
      guestListId: selectedListId || lists[0]?.id || '',
      categoryId: categories[0]?.id || '',
      allowedAttendees: 1,
      issueQrImmediately: true,
    });
    setGuestModalOpen(true);
  };

  const openEditGuest = (g: Record<string, any>) => {
    setEditingGuest(g);
    setGuestForm({
      fullName: g.full_name || `${g.first_name || ''} ${g.last_name || ''}`.trim(),
      phone: g.phone || '',
      email: g.email || '',
      company: g.company || '',
      notes: g.notes || '',
      isVip: g.is_vip === 1,
      guestListId: g.guest_list_id || '',
      categoryId: g.category_id || '',
      allowedAttendees: g.allowed_admissions || 1,
      issueQrImmediately: false,
    });
    setGuestModalOpen(true);
  };

  const handleSaveGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    // One "full name" input; the API still stores first and last name separately.
    const { fullName, ...rest } = guestForm;
    const { firstName, lastName } = splitFullName(fullName);
    if (!firstName) return;
    const payload = { ...rest, firstName, lastName };
    try {
      if (editingGuest) {
        await apiFetch(`/events/${selectedEventId}/guests/${editingGuest.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(lang === 'ka' ? 'სტუმარი განახლდა' : 'Guest updated', 'success');
      } else {
        const res = await apiFetch<{ duplicateWarning?: string | null }>(`/events/${selectedEventId}/guests`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (res.duplicateWarning) {
          showToast(res.duplicateWarning, 'warning');
        } else {
          showToast(lang === 'ka' ? 'სტუმარი დაემატა' : 'Guest added', 'success');
        }
      }
      setGuestModalOpen(false);
      await Promise.all([loadGuests(), loadMetadata()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error saving guest', 'error');
    }
  };

  const handleDeleteGuest = (g: Record<string, any>) => {
    confirmAction({
      title: lang === 'ka' ? 'სტუმრის წაშლა' : 'Delete Guest',
      message: `${g.full_name}`,
      destructive: true,
      onConfirm: async () => {
        await apiFetch(`/events/${selectedEventId}/guests/${g.id}`, { method: 'DELETE' });
        showToast(lang === 'ka' ? 'სტუმარი წაიშალა' : 'Guest deleted', 'success');
        await Promise.all([loadGuests(), loadMetadata()]);
      },
    });
  };

  const handleBulkDelete = () => {
    if (selectedIds.length === 0) return;
    confirmAction({
      title: lang === 'ka' ? 'არჩეული სტუმრების წაშლა' : 'Bulk Delete Guests',
      message: `${selectedIds.length} ${lang === 'ka' ? 'სტუმარი წაიშლება' : 'guests will be deleted'}`,
      destructive: true,
      onConfirm: async () => {
        await apiFetch(`/events/${selectedEventId}/guests/bulk-delete`, {
          method: 'POST',
          body: JSON.stringify({ guestIds: selectedIds }),
        });
        setSelectedIds([]);
        await Promise.all([loadGuests(), loadMetadata()]);
      },
    });
  };

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/events/${selectedEventId}/guest-lists`, {
        method: 'POST',
        body: JSON.stringify(newListForm),
      });
      setListModalOpen(false);
      setNewListForm({ name: '', description: '', defaultCategoryId: '' });
      await loadMetadata();
      showToast(lang === 'ka' ? 'სია შეიქმნა' : 'Guest list created', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const downloadTemplate = () => {
    const ws = XLSX.utils.json_to_sheet([
      {
        full_name: 'გიორგი ბერიძე',
        phone: '+995 599 00 11 22',
        email: 'giorgi@example.ge',
        company: 'Company LLC',
        is_vip: 'true',
        allowed_attendees: 2,
        notes: 'VIP guest',
      },
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Guests');
    XLSX.writeFile(wb, 'eventflow_guest_import_template.xlsx');
  };

  const exportGuests = (format: 'csv' | 'xlsx') => {
    const rows = guests.map((g) => ({
      FullName: g.full_name,
      Phone: g.phone,
      Email: g.email,
      Company: g.company,
      GuestList: g.guest_list_name || '',
      Category: g.category_name || '',
      VIP: g.is_vip === 1 ? 'Yes' : 'No',
      Allowed: g.allowed_admissions,
      Used: g.used_admissions,
      TicketNumber: g.ticket_number || '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'GuestList');
    XLSX.writeFile(wb, `guests_export.${format}`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedEventId) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet);
      const mapped = rawRows
        .map((r) => {
          // Accepts one "full name" column (preferred) or separate first/last name columns.
          const full = String(r.full_name || r.FullName || r['სახელი და გვარი'] || r['სახელი, გვარი'] || '').trim();
          const split = full ? splitFullName(full) : null;
          const first = split ? split.firstName : String(r.first_name || r.FirstName || r['სახელი'] || r.name || r.Name || '').trim();
          const last = split ? split.lastName : String(r.last_name || r.LastName || r['გვარი'] || '').trim();
          if (!first) return null;
          return {
            firstName: first,
            lastName: last,
            phone: String(r.phone || r.Phone || r['ტელეფონი'] || ''),
            email: String(r.email || r.Email || ''),
            company: String(r.company || r.Company || r['კომპანია'] || ''),
            notes: String(r.notes || r.Notes || ''),
            isVip: String(r.is_vip || r.VIP || '').toLowerCase() === 'true' || String(r.is_vip) === '1',
            allowedAttendees: Math.max(1, Number(r.allowed_attendees || r.Allowed || 1) || 1),
          };
        })
        .filter(Boolean);

      if (mapped.length === 0) {
        showToast(lang === 'ka' ? 'ფაილში ვალიდური სტუმრები ვერ მოიძებნა' : 'No valid guest rows found', 'warning');
        return;
      }

      const res = await apiFetch<{ importedCount: number }>(`/events/${selectedEventId}/guests/import`, {
        method: 'POST',
        body: JSON.stringify({
          guestListId: selectedListId || lists[0]?.id || null,
          defaultCategoryId: categories[0]?.id || null,
          rows: mapped,
        }),
      });
      showToast(
        lang === 'ka' ? `იმპორტირებულია ${res.importedCount} სტუმარი` : `Imported ${res.importedCount} guests`,
        'success'
      );
      await Promise.all([loadGuests(), loadMetadata()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleOpenQr = async (g: Record<string, any>) => {
    if (!g.pass_id) return;
    try {
      const res = await apiFetch<{ qrDataUrl: string; pass: { ticket_number: string } }>(
        `/events/${selectedEventId}/passes/${g.pass_id}/qr`
      );
      setQrPreview({
        guestName: g.full_name,
        ticketNumber: g.ticket_number || res.pass.ticket_number,
        dataUrl: res.qrDataUrl,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'QR unavailable', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Guest List Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setSelectedListId('');
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
              selectedListId === ''
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            {t.common.all} ({total})
          </button>
          {lists.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => {
                setSelectedListId(l.id);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                selectedListId === l.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              {l.name} ({l.guest_count})
            </button>
          ))}
        </div>

        {can('guest:create') && (
          <button
            type="button"
            onClick={() => setListModalOpen(true)}
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
          >
            + {lang === 'ka' ? 'ახალი სიის შექმნა' : 'New Guest List'}
          </button>
        )}
      </div>

      {/* Search & Actions Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[240px] max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder={lang === 'ka' ? 'ძებნა სახელით, გვარით, ტელეფონით, ბილეთით...' : 'Search name, phone, email, ticket...'}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none">
            <input
              type="checkbox"
              checked={vipOnly}
              onChange={(e) => {
                setVipOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-slate-300"
            />
            <span>VIP</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.length > 0 && can('guest:delete') && (
            <button
              type="button"
              onClick={handleBulkDelete}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3 py-2 text-xs font-semibold text-white whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t.common.delete} ({selectedIds.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={downloadTemplate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{lang === 'ka' ? 'შაბლონი' : 'Template'}</span>
          </button>
          {can('guest:import') && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{t.common.importFile}</span>
              </button>
            </>
          )}
          {can('guest:export') && (
            <button
              type="button"
              onClick={() => exportGuests('xlsx')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t.common.exportXlsx}</span>
            </button>
          )}
          {can('guest:create') && (
            <button
              type="button"
              onClick={openAddGuest}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'ka' ? 'სტუმრის დამატება' : 'Add Guest'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Guest Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {/* Phones: one card per guest instead of a wide table */}
        <ul className="divide-y divide-slate-100 dark:divide-slate-800 sm:hidden">
          {loading && <li className="px-4 py-8 text-center text-xs text-slate-500">{t.common.loading}</li>}
          {!loading && guests.length === 0 && <li className="px-4 py-8 text-center text-xs text-slate-500">{t.common.noData}</li>}
          {!loading &&
            guests.map((g) => (
              <li key={g.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                    {g.full_name}
                    {g.is_vip === 1 && <span className="ml-2 text-[11px] font-bold text-amber-600 dark:text-amber-400">VIP</span>}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {[g.category_name, g.phone].filter(Boolean).join(' · ') || g.guest_list_name || '—'}
                  </p>
                </div>
                <span className={`shrink-0 font-mono text-sm font-bold tabular-nums ${g.used_admissions > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                  {g.used_admissions}/{g.allowed_admissions}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {g.has_qr === 1 && can('pass:issue') && (
                    <button type="button" aria-label={`View QR for ${g.full_name}`} onClick={() => handleOpenQr(g)} className="grid h-10 w-10 place-items-center rounded-xl border border-slate-200 dark:border-slate-700">
                      <QrCode className="h-4 w-4" />
                    </button>
                  )}
                  {can('guest:edit') && (
                    <button type="button" aria-label={`Edit ${g.full_name}`} onClick={() => openEditGuest(g)} className="grid h-10 w-10 place-items-center rounded-xl border border-slate-200 dark:border-slate-700">
                      <Edit2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </li>
            ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={guests.length > 0 && selectedIds.length === guests.length}
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? guests.map((g) => g.id) : [])
                    }
                  />
                </th>
                <th className="px-4 py-3">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'სია და კატეგორია' : 'List & Category'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'კონტაქტი / კომპანია' : 'Contact / Company'}</th>
                <th className="px-4 py-3 text-right">{lang === 'ka' ? 'დაშვება' : 'Entry'}</th>
                <th className="px-4 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    {t.common.loading}
                  </td>
                </tr>
              )}
              {!loading && guests.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    {t.common.noData}
                  </td>
                </tr>
              )}
              {!loading &&
                guests.map((g) => (
                  <tr key={g.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${g.full_name}`}
                        checked={selectedIds.includes(g.id)}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, g.id] : prev.filter((id) => id !== g.id)
                          )
                        }
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {g.full_name}
                        {g.is_vip === 1 && (
                          <span className="ml-2 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                            VIP
                          </span>
                        )}
                      </div>
                      {g.ticket_number && (
                        <div className="text-xs font-mono text-slate-500">{g.ticket_number}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium">{g.guest_list_name || '—'}</div>
                      <div className="text-slate-500">{g.category_name || '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      <div>{g.company || '—'}</div>
                      <div className="text-slate-500">{[g.phone, g.email].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      <span
                        className={
                          g.used_admissions > 0
                            ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500'
                        }
                      >
                        {g.used_admissions} / {g.allowed_admissions}
                      </span>
                      <span className="block text-[11px] text-slate-400">
                        {g.has_qr ? 'QR' : lang === 'ka' ? 'სიით' : 'List only'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {g.has_qr === 1 && can('pass:issue') && (
                          <button
                            type="button"
                            aria-label={`View QR for ${g.full_name}`}
                            onClick={() => handleOpenQr(g)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {can('guest:edit') && (
                          <button
                            type="button"
                            aria-label={`Edit ${g.full_name}`}
                            onClick={() => openEditGuest(g)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {can('guest:delete') && (
                          <button
                            type="button"
                            aria-label={`Delete ${g.full_name}`}
                            onClick={() => handleDeleteGuest(g)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {total > 50 && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-500 tabular-nums">
              {total} {lang === 'ka' ? 'სტუმარი' : 'guests'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                {lang === 'ka' ? 'წინა' : 'Prev'}
              </button>
              <span className="font-mono">{page}</span>
              <button
                type="button"
                disabled={page * 50 >= total}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                {lang === 'ka' ? 'შემდეგი' : 'Next'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Guest Modal */}
      {guestModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form onSubmit={handleSaveGuest} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">
                {editingGuest
                  ? lang === 'ka' ? 'სტუმრის რედაქტირება' : 'Edit Guest'
                  : lang === 'ka' ? 'ახალი სტუმრის დამატება' : 'Add Guest'}
              </h3>
              <button type="button" onClick={() => setGuestModalOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სახელი და გვარი *' : 'Full name *'}</label>
                <input
                  required
                  autoFocus
                  value={guestForm.fullName}
                  onChange={(e) => setGuestForm({ ...guestForm, fullName: e.target.value })}
                  placeholder={lang === 'ka' ? 'მაგ. გიორგი მაისურაძე' : 'e.g. Giorgi Maisuradze'}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ტელეფონი (არასავალდებულო)' : 'Phone (Optional)'}</label>
                <input
                  value={guestForm.phone}
                  onChange={(e) => setGuestForm({ ...guestForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ელ. ფოსტა (არასავალდებულო)' : 'Email (Optional)'}</label>
                <input
                  type="email"
                  value={guestForm.email}
                  onChange={(e) => setGuestForm({ ...guestForm, email: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'კომპანია' : 'Company'}</label>
                <input
                  value={guestForm.company}
                  onChange={(e) => setGuestForm({ ...guestForm, company: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'დაშვებული პერსონა (+1)' : 'Allowed Attendees'}</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={guestForm.allowedAttendees}
                  onChange={(e) => setGuestForm({ ...guestForm, allowedAttendees: num(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სტუმრების სია' : 'Guest List'}</label>
                <select
                  value={guestForm.guestListId}
                  onChange={(e) => setGuestForm({ ...guestForm, guestListId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'კატეგორია' : 'Category'}</label>
                <select
                  value={guestForm.categoryId}
                  onChange={(e) => setGuestForm({ ...guestForm, categoryId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'შენიშვნა' : 'Notes'}</label>
                <input
                  value={guestForm.notes}
                  onChange={(e) => setGuestForm({ ...guestForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center gap-6 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={guestForm.isVip}
                    onChange={(e) => setGuestForm({ ...guestForm, isVip: e.target.checked })}
                  />
                  <span>VIP სტატუსი</span>
                </label>
                {!editingGuest && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={guestForm.issueQrImmediately}
                      onChange={(e) => setGuestForm({ ...guestForm, issueQrImmediately: e.target.checked })}
                    />
                    <span>{lang === 'ka' ? 'QR მოსაწვევის დაუყოვნებლივ გენერაცია' : 'Issue QR invitation immediately'}</span>
                  </label>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setGuestModalOpen(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium">
                {t.common.cancel}
              </button>
              <button type="submit" className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Guest List Modal */}
      {listModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleCreateList} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-lg font-bold">{lang === 'ka' ? 'ახალი სტუმრების სია' : 'New Guest List'}</h3>
            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'სიის სახელი' : 'List Name'}</label>
              <input
                required
                value={newListForm.name}
                onChange={(e) => setNewListForm({ ...newListForm, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ნაგულისხმევი კატეგორია' : 'Default Category'}</label>
              <select
                value={newListForm.defaultCategoryId}
                onChange={(e) => setNewListForm({ ...newListForm, defaultCategoryId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="">—</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" onClick={() => setListModalOpen(false)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm">
                {t.common.cancel}
              </button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">
                {t.common.create}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* QR Preview Modal */}
      {qrPreview && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-4">
            <h3 className="text-base font-bold">{qrPreview.guestName}</h3>
            <p className="text-xs font-mono text-slate-500">{qrPreview.ticketNumber}</p>
            <img src={qrPreview.dataUrl} alt="Ticket QR" className="w-56 h-56 mx-auto rounded-lg border border-slate-200 bg-white p-2" />
            <div className="flex gap-2 justify-center">
              <a
                href={qrPreview.dataUrl}
                download={`${qrPreview.ticketNumber}.png`}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white"
              >
                {t.common.download} PNG
              </a>
              <button
                type="button"
                onClick={() => setQrPreview(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium"
              >
                {t.common.close}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
