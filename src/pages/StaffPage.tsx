import React, { useCallback, useEffect, useState } from 'react';
import { Plus, ShieldCheck, UserCheck, UserX, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const StaffPage: React.FC = () => {
  const { selectedEventId, events, gates, zones, apiFetch, can, t, lang, showToast } = useApp();
  const [staff, setStaff] = useState<Array<Record<string, any>>>([]);
  const [assignments, setAssignments] = useState<Array<Record<string, any>>>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [assignModalUser, setAssignModalUser] = useState<Record<string, any> | null>(null);

  const [inviteForm, setInviteForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    roleCode: 'door_staff',
    eventId: '',
    assignedGateId: '',
  });

  const [assignForm, setAssignForm] = useState({
    eventId: '',
    roleCode: 'door_staff',
    assignedGateId: '',
    allowedZoneIds: [] as string[],
    isActive: true,
  });

  const load = useCallback(async () => {
    const res = await apiFetch<{ staff: Array<Record<string, any>>; eventAssignments: Array<Record<string, any>> }>('/staff');
    setStaff(res.staff);
    setAssignments(res.eventAssignments);
  }, [apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/staff/invite', {
        method: 'POST',
        body: JSON.stringify({
          ...inviteForm,
          eventId: inviteForm.eventId || selectedEventId || undefined,
          assignedGateId: inviteForm.assignedGateId || null,
        }),
      });
      setInviteOpen(false);
      setInviteForm({
        fullName: '',
        email: '',
        phone: '',
        password: '',
        roleCode: 'door_staff',
        eventId: '',
        assignedGateId: '',
      });
      await load();
      showToast(lang === 'ka' ? 'თანამშრომელი დაემატა' : 'Staff member invited', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const toggleActive = async (member: Record<string, any>) => {
    try {
      await apiFetch(`/staff/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: member.is_active !== 1 }),
      });
      await load();
      showToast(lang === 'ka' ? 'სტატუსი განახლდა' : 'Status updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const changeRole = async (userId: string, roleCode: string) => {
    try {
      await apiFetch(`/staff/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ roleCode }),
      });
      await load();
      showToast(lang === 'ka' ? 'როლი განახლდა' : 'Role updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleSaveEventAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModalUser) return;
    const evId = assignForm.eventId || selectedEventId;
    try {
      await apiFetch(`/events/${evId}/staff`, {
        method: 'POST',
        body: JSON.stringify({
          userId: assignModalUser.id,
          roleCode: assignForm.roleCode,
          assignedGateId: assignForm.assignedGateId || null,
          allowedZoneIds: assignForm.allowedZoneIds,
          isActive: assignForm.isActive,
        }),
      });
      setAssignModalUser(null);
      await load();
      showToast(lang === 'ka' ? 'ღონისძიებაზე წვდომა განახლდა' : 'Event access updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold">{t.nav.staff}</h2>
          <p className="text-xs text-slate-500">
            {lang === 'ka'
              ? 'თანამშრომლების როლები, ღონისძიებაზე დაშვება და გეითების განაწილება'
              : 'Manage team roles, event access isolation, and gate assignments'}
          </p>
        </div>
        {can('staff:manage') && (
          <button
            type="button"
            onClick={() => {
              setInviteForm((prev) => ({ ...prev, eventId: selectedEventId }));
              setInviteOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'ka' ? 'თანამშრომლის დამატება' : 'Invite Staff'}</span>
          </button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{lang === 'ka' ? 'თანამშრომელი' : 'Member'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'როლი' : 'Role'}</th>
                <th className="px-4 py-3">{lang === 'ka' ? 'მინიჭებული ღონისძიებები' : 'Assigned Events'}</th>
                <th className="px-4 py-3">{t.common.status}</th>
                <th className="px-4 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {staff.map((m) => {
                const memberEvents = assignments.filter((a) => a.user_id === m.id && a.is_active === 1);
                return (
                  <tr key={m.id}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-sm">{m.full_name}</div>
                      <div className="text-slate-500">{m.email}</div>
                    </td>
                    <td className="px-4 py-3">
                      {can('staff:manage') ? (
                        <select
                          aria-label={`Role for ${m.full_name}`}
                          value={m.role_code}
                          onChange={(e) => changeRole(m.id, e.target.value)}
                          className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                        >
                          {(['org_admin', 'event_manager', 'ticket_manager', 'door_supervisor', 'door_staff', 'vip_staff', 'analyst'] as const).map((rc) => (
                            <option key={rc} value={rc}>{t.roles[rc]}</option>
                          ))}
                        </select>
                      ) : (
                        <span>{t.roles[m.role_code as keyof typeof t.roles] || m.role_code}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {m.role_code === 'org_admin' || m.role_code === 'super_admin' ? (
                        <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                          {lang === 'ka' ? 'ყველა ღონისძიება' : 'All organization events'}
                        </span>
                      ) : memberEvents.length === 0 ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <div className="space-y-0.5">
                          {memberEvents.map((ae) => (
                            <div key={ae.id}>
                              {ae.event_name} {ae.gate_name ? `(${ae.gate_name})` : ''}
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={m.is_active === 1 ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>
                        {m.is_active === 1 ? t.common.active : t.common.inactive}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {can('staff:manage') && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setAssignModalUser(m);
                              setAssignForm({
                                eventId: selectedEventId || events[0]?.id || '',
                                roleCode: m.role_code === 'org_admin' ? 'event_manager' : m.role_code,
                                assignedGateId: '',
                                allowedZoneIds: zones.map((z) => String(z.id)),
                                isActive: true,
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>{lang === 'ka' ? 'ღონისძიება' : 'Assign'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleActive(m)}
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title={m.is_active === 1 ? 'Deactivate' : 'Activate'}
                          >
                            {m.is_active === 1 ? <UserX className="w-3.5 h-3.5 text-red-600" /> : <UserCheck className="w-3.5 h-3.5 text-emerald-600" />}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Invite Staff Modal */}
      {inviteOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleInvite} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">{lang === 'ka' ? 'ახალი თანამშრომლის დამატება' : 'Invite Staff Member'}</h3>
              <button type="button" onClick={() => setInviteOpen(false)}><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium mb-1">{t.auth.fullName}</label>
                <input required value={inviteForm.fullName} onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.auth.email}</label>
                <input type="email" required value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.auth.password}</label>
                <input type="password" minLength={8} required value={inviteForm.password} onChange={(e) => setInviteForm({ ...inviteForm, password: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'როლი' : 'Role'}</label>
                <select value={inviteForm.roleCode} onChange={(e) => setInviteForm({ ...inviteForm, roleCode: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2">
                  {(['org_admin', 'event_manager', 'ticket_manager', 'door_supervisor', 'door_staff', 'vip_staff', 'analyst'] as const).map((rc) => (
                    <option key={rc} value={rc}>{t.roles[rc]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ღონისძიება' : 'Assign to Event'}</label>
                <select value={inviteForm.eventId} onChange={(e) => setInviteForm({ ...inviteForm, eventId: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2">
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setInviteOpen(false)} className="rounded-lg border px-4 py-2 text-xs">{t.common.cancel}</button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">{t.common.save}</button>
            </div>
          </form>
        </div>
      )}

      {/* Assign Event & Gate Modal */}
      {assignModalUser && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleSaveEventAssignment} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold">{assignModalUser.full_name}</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium mb-1">{lang === 'ka' ? 'ღონისძიება' : 'Event'}</label>
                <select value={assignForm.eventId} onChange={(e) => setAssignForm({ ...assignForm, eventId: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2">
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium mb-1">{lang === 'ka' ? 'გეითი' : 'Assigned Gate'}</label>
                <select value={assignForm.assignedGateId} onChange={(e) => setAssignForm({ ...assignForm, assignedGateId: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2">
                  <option value="">{t.common.all}</option>
                  {gates.map((g) => (
                    <option key={String(g.id)} value={String(g.id)}>{String(g.name)}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAssignModalUser(null)} className="rounded-lg border px-4 py-2 text-xs">{t.common.cancel}</button>
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">{t.common.save}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
