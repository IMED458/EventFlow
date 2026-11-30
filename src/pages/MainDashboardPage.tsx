import React from 'react';
import { ArrowRight, Calendar, MapPin, QrCode, Ticket, Users } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { PageId } from '../components/AppShell';

export const MainDashboardPage: React.FC<{ onNavigate: (p: PageId) => void }> = ({ onNavigate }) => {
  const { events, selectedEventId, setSelectedEventId, t, lang, can } = useApp();

  const totalCapacity = events.reduce((s, e) => s + Number(e.total_capacity || 0), 0);
  const totalIssued = events.reduce((s, e) => s + Number(e.stats?.totalIssuedPasses || 0), 0);
  const totalAdmitted = events.reduce((s, e) => s + Number(e.stats?.totalPeopleAdmitted || 0), 0);
  const activeCount = events.filter((e) => e.status === 'active' || e.status === 'published').length;

  const featured = events.find((e) => e.id === selectedEventId) || events[0];

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {lang === 'ka' ? 'აქტიური ღონისძიებები' : 'Active Events'}
          </p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{activeCount} / {events.length}</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {lang === 'ka' ? 'ჯამური ტევადობა' : 'Total Capacity'}
          </p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{totalCapacity.toLocaleString()}</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {lang === 'ka' ? 'გაცემული ბილეთები' : 'Issued Passes'}
          </p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{totalIssued.toLocaleString()}</p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {lang === 'ka' ? 'დადასტურებული შესვლა' : 'Admitted Attendees'}
          </p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {totalAdmitted.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Featured Active Event Split */}
      {featured ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-5 relative min-h-[220px] bg-slate-900">
            <img
              src={featured.cover_image_url || '/src/assets/images/event_summer_festival_1794512419707.jpg'}
              alt={featured.name}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-7 p-6 flex flex-col justify-between gap-5">
            <div>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                  {t.eventStatuses[featured.status as keyof typeof t.eventStatuses] || featured.status}
                </span>
                <span aria-hidden="true">·</span>
                <span>{featured.venue_name}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {new Date(featured.start_at).toLocaleDateString('en-GB', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </span>
              </div>
              <h2 className="mt-2 text-2xl font-bold tracking-tight">{featured.name}</h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 line-clamp-2">
                {featured.description}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-4 py-3 border-y border-slate-100 dark:border-slate-800">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'ka' ? 'ტევადობა' : 'Capacity'}
                </p>
                <p className="text-lg font-semibold tabular-nums">{featured.total_capacity.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'ka' ? 'ბილეთები' : 'Issued'}
                </p>
                <p className="text-lg font-semibold tabular-nums">{(featured.stats?.totalIssuedPasses || 0).toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'ka' ? 'შესული' : 'Admitted'}
                </p>
                <p className="text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {(featured.stats?.totalPeopleAdmitted || 0).toLocaleString()}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedEventId(featured.id);
                  onNavigate('event-dashboard');
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap"
              >
                <span>{lang === 'ka' ? 'ცოცხალი პანელი' : 'Live Dashboard'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              {can('checkin:scan') && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEventId(featured.id);
                    onNavigate('checkin');
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4" />
                  <span>{t.nav.checkin}</span>
                </button>
              )}
              {can('guest:view') && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEventId(featured.id);
                    onNavigate('guests');
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Users className="w-4 h-4" />
                  <span>{t.nav.guests}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
          <Calendar className="w-10 h-10 mx-auto text-slate-400" />
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{t.common.noData}</p>
          {can('event:create') && (
            <button
              type="button"
              onClick={() => onNavigate('events')}
              className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
            >
              {lang === 'ka' ? 'პირველი ღონისძიების შექმნა' : 'Create First Event'}
            </button>
          )}
        </div>
      )}

      {/* All Accessible Events Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-base font-semibold">{t.nav.events}</h3>
          {can('event:view') && (
            <button
              type="button"
              onClick={() => onNavigate('events')}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              {lang === 'ka' ? 'ყველა ღონისძიება' : 'Manage Events'}
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-6 py-3">{lang === 'ka' ? 'ღონისძიება' : 'Event'}</th>
                <th className="px-6 py-3">{lang === 'ka' ? 'ლოკაცია' : 'Venue'}</th>
                <th className="px-6 py-3">{lang === 'ka' ? 'თარიღი' : 'Date'}</th>
                <th className="px-6 py-3 text-right">{lang === 'ka' ? 'ბილეთები' : 'Passes'}</th>
                <th className="px-6 py-3 text-right">{lang === 'ka' ? 'შესული' : 'Admitted'}</th>
                <th className="px-6 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {events.map((ev) => (
                <tr key={ev.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="px-6 py-3.5 font-medium">
                    <div>{ev.name}</div>
                    <div className="text-xs text-slate-500">
                      {t.eventStatuses[ev.status as keyof typeof t.eventStatuses] || ev.status}
                    </div>
                  </td>
                  <td className="px-6 py-3.5 text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      {ev.venue_name}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 tabular-nums text-slate-600 dark:text-slate-300">
                    {new Date(ev.start_at).toLocaleDateString('en-GB')}
                  </td>
                  <td className="px-6 py-3.5 text-right tabular-nums">
                    {(ev.stats?.totalIssuedPasses || 0).toLocaleString()} / {ev.total_capacity.toLocaleString()}
                  </td>
                  <td className="px-6 py-3.5 text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                    {(ev.stats?.totalPeopleAdmitted || 0).toLocaleString()}
                  </td>
                  <td className="px-6 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedEventId(ev.id);
                        onNavigate('event-dashboard');
                      }}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                    >
                      <Ticket className="w-3.5 h-3.5" />
                      <span>{lang === 'ka' ? 'გახსნა' : 'Open'}</span>
                    </button>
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
