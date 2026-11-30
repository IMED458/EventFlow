import React from 'react';
import {
  ArrowRight,
  CalendarDays,
  CircleCheckBig,
  MapPin,
  QrCode,
  Ticket,
  Users,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { PageId } from '../components/AppShell';

export const MainDashboardPage: React.FC<{ onNavigate: (p: PageId) => void }> = ({ onNavigate }) => {
  const { user, events, selectedEventId, setSelectedEventId, t, lang, can } = useApp();

  const totalCapacity = events.reduce((sum, event) => sum + Number(event.total_capacity || 0), 0);
  const totalIssued = events.reduce((sum, event) => sum + Number(event.stats?.totalIssuedPasses || 0), 0);
  const totalAdmitted = events.reduce((sum, event) => sum + Number(event.stats?.totalPeopleAdmitted || 0), 0);
  const activeCount = events.filter((event) => event.status === 'active' || event.status === 'published').length;
  const featured = events.find((event) => event.id === selectedEventId) || events[0];
  const utilization = featured
    ? Math.min(100, Math.round(((featured.stats?.totalPeopleAdmitted || 0) / Math.max(featured.total_capacity, 1)) * 100))
    : 0;

  const firstName = user?.fullName?.trim().split(/\s+/)[0] || '';
  const hour = new Date().getHours();
  const greeting = lang === 'ka'
    ? hour < 12 ? 'დილა მშვიდობისა' : hour < 18 ? 'გამარჯობა' : 'საღამო მშვიდობისა'
    : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const kpis = [
    {
      label: lang === 'ka' ? 'აქტიური ღონისძიებები' : 'Active events',
      value: `${activeCount} / ${events.length}`,
      icon: CalendarDays,
      iconClass: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300',
      hint: lang === 'ka' ? 'მიმდინარე და გამოქვეყნებული' : 'Active and published',
    },
    {
      label: lang === 'ka' ? 'ჯამური ტევადობა' : 'Total capacity',
      value: totalCapacity.toLocaleString(),
      icon: Users,
      iconClass: 'bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-300',
      hint: lang === 'ka' ? 'ყველა ღონისძიება' : 'Across all events',
    },
    {
      label: lang === 'ka' ? 'გაცემული ბილეთები' : 'Issued passes',
      value: totalIssued.toLocaleString(),
      icon: Ticket,
      iconClass: 'bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-300',
      hint: lang === 'ka' ? 'აქტიური QR ბილეთები' : 'Active QR passes',
    },
    {
      label: lang === 'ka' ? 'დადასტურებული შესვლა' : 'Admitted guests',
      value: totalAdmitted.toLocaleString(),
      icon: CircleCheckBig,
      iconClass: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-300',
      hint: lang === 'ka' ? 'რეალურ დროში' : 'Updated live',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-indigo-600 dark:text-indigo-400">{greeting}{firstName ? `, ${firstName}` : ''}</p>
          <h2 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
            {lang === 'ka' ? 'დღის ოპერაციული სურათი' : 'Your event operations today'}
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {lang === 'ka' ? 'ყველა მნიშვნელოვანი მაჩვენებელი და მოქმედება ერთ სივრცეში.' : 'Key metrics and actions, all in one place.'}
          </p>
        </div>
        {can('event:create') && (
          <button type="button" onClick={() => onNavigate('events')} className="btn-secondary">
            <CalendarDays className="h-4 w-4" />
            <span>{lang === 'ka' ? 'ღონისძიების დამატება' : 'Add event'}</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {kpis.map(({ label, value, icon: Icon, iconClass, hint }) => (
          <div key={label} className="surface-card p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className={`grid h-9 w-9 place-items-center rounded-xl ${iconClass}`}>
                <Icon className="h-4 w-4" />
              </div>
              <span className="hidden text-[10px] font-semibold text-slate-400 sm:block">{hint}</span>
            </div>
            <p className="mt-4 text-2xl font-extrabold tracking-tight tabular-nums sm:text-3xl">{value}</p>
            <p className="mt-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 sm:text-xs">{label}</p>
          </div>
        ))}
      </div>

      {featured ? (
        <section className="surface-card overflow-hidden">
          <div className="grid lg:grid-cols-12">
            <div className="relative min-h-64 overflow-hidden bg-slate-900 lg:col-span-5 lg:min-h-[390px]">
              <img
                src={featured.cover_image_url || '/src/assets/images/event_summer_festival_1794512419707.jpg'}
                alt={featured.name}
                referrerPolicy="no-referrer"
                className="absolute inset-0 h-full w-full object-cover transition duration-700 hover:scale-[1.03]"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/15 to-transparent" />
              <div className="absolute inset-x-0 bottom-0 p-5 text-white sm:p-6">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider backdrop-blur">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {t.eventStatuses[featured.status as keyof typeof t.eventStatuses] || featured.status}
                </span>
                <p className="mt-3 flex items-center gap-2 text-xs text-slate-200">
                  <MapPin className="h-3.5 w-3.5" />
                  {featured.venue_name} · {featured.location}
                </p>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-6 p-5 sm:p-7 lg:col-span-7 lg:p-8">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.15em] text-indigo-600 dark:text-indigo-400">
                  {lang === 'ka' ? 'არჩეული ღონისძიება' : 'Selected event'}
                </p>
                <h3 className="mt-2 text-2xl font-extrabold tracking-tight sm:text-3xl">{featured.name}</h3>
                <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300">{featured.description}</p>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">{lang === 'ka' ? 'დასწრება / ტევადობა' : 'Attendance / capacity'}</span>
                  <span className="font-bold tabular-nums">{utilization}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all" style={{ width: `${utilization}%` }} />
                </div>
                <div className="mt-5 grid grid-cols-3 gap-3">
                  {[
                    [lang === 'ka' ? 'ტევადობა' : 'Capacity', featured.total_capacity],
                    [lang === 'ka' ? 'ბილეთები' : 'Issued', featured.stats?.totalIssuedPasses || 0],
                    [lang === 'ka' ? 'შესული' : 'Admitted', featured.stats?.totalPeopleAdmitted || 0],
                  ].map(([label, value], index) => (
                    <div key={String(label)} className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">{label}</p>
                      <p className={`mt-1 text-lg font-extrabold tabular-nums ${index === 2 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>{Number(value).toLocaleString()}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button type="button" onClick={() => { setSelectedEventId(featured.id); onNavigate('event-dashboard'); }} className="btn-primary">
                  <span>{lang === 'ka' ? 'ცოცხალი პანელი' : 'Live dashboard'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                {(can('checkin:scan') || can('checkin:zone_scan')) && (
                  <button type="button" onClick={() => { setSelectedEventId(featured.id); onNavigate('checkin'); }} className="btn-secondary">
                    <QrCode className="h-4 w-4" />
                    <span>{t.nav.checkin}</span>
                  </button>
                )}
                {can('guest:view') && (
                  <button type="button" onClick={() => { setSelectedEventId(featured.id); onNavigate('guests'); }} className="btn-secondary">
                    <Users className="h-4 w-4" />
                    <span>{t.nav.guests}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      ) : (
        <div className="surface-card p-10 text-center">
          <CalendarDays className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{t.common.noData}</p>
          {can('event:create') && <button type="button" onClick={() => onNavigate('events')} className="btn-primary mt-4">{lang === 'ka' ? 'პირველი ღონისძიების შექმნა' : 'Create first event'}</button>}
        </div>
      )}

      <section className="surface-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4 dark:border-slate-800 sm:px-6">
          <div>
            <h3 className="text-base font-extrabold">{t.nav.events}</h3>
            <p className="mt-0.5 text-xs text-slate-500">{lang === 'ka' ? 'თქვენთვის ხელმისაწვდომი ღონისძიებები' : 'Events available to you'}</p>
          </div>
          {can('event:view') && <button type="button" onClick={() => onNavigate('events')} className="text-xs font-bold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400">{lang === 'ka' ? 'ყველას ნახვა' : 'View all'}</button>}
        </div>

        <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
          {events.map((event) => (
            <button key={event.id} type="button" onClick={() => { setSelectedEventId(event.id); onNavigate('event-dashboard'); }} className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{event.name}</p>
                <p className="mt-1 truncate text-xs text-slate-500">{event.venue_name} · {new Date(event.start_at).toLocaleDateString('en-GB')}</p>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          ))}
        </div>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:bg-slate-950/50 dark:text-slate-400">
              <tr>
                <th className="px-6 py-3">{lang === 'ka' ? 'ღონისძიება' : 'Event'}</th>
                <th className="px-6 py-3">{lang === 'ka' ? 'ლოკაცია' : 'Venue'}</th>
                <th className="px-6 py-3">{lang === 'ka' ? 'თარიღი' : 'Date'}</th>
                <th className="px-6 py-3 text-right">{lang === 'ka' ? 'ბილეთები' : 'Passes'}</th>
                <th className="px-6 py-3 text-right">{lang === 'ka' ? 'შესული' : 'Admitted'}</th>
                <th className="px-6 py-3 text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {events.map((event) => (
                <tr key={event.id} className="transition hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                  <td className="px-6 py-4">
                    <p className="font-bold">{event.name}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{t.eventStatuses[event.status as keyof typeof t.eventStatuses] || event.status}</p>
                  </td>
                  <td className="px-6 py-4 text-slate-600 dark:text-slate-300">{event.venue_name}</td>
                  <td className="px-6 py-4 text-slate-600 tabular-nums dark:text-slate-300">{new Date(event.start_at).toLocaleDateString('en-GB')}</td>
                  <td className="px-6 py-4 text-right tabular-nums">{(event.stats?.totalIssuedPasses || 0).toLocaleString()} / {event.total_capacity.toLocaleString()}</td>
                  <td className="px-6 py-4 text-right font-bold text-emerald-600 tabular-nums dark:text-emerald-400">{(event.stats?.totalPeopleAdmitted || 0).toLocaleString()}</td>
                  <td className="px-6 py-4 text-right">
                    <button type="button" onClick={() => { setSelectedEventId(event.id); onNavigate('event-dashboard'); }} className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 dark:text-indigo-400">
                      <span>{lang === 'ka' ? 'გახსნა' : 'Open'}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
