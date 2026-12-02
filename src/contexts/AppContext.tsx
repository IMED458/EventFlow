import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Lang, getT } from '../lib/i18n';
import { PermissionCode, RoleCode, hasPermission } from '../lib/domain';
import { request as firebaseRequest } from '../firebase/api';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  organizationId: string;
  organizationName: string;
  orgRoleCode: RoleCode;
  customGrants: string[];
  customRevokes: string[];
  permissions: PermissionCode[];
}

export interface EventSummary {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  cover_image_url: string;
  venue_name: string;
  location: string;
  start_at: string;
  end_at: string;
  timezone: string;
  status: string;
  total_capacity: number;
  estimated_attendees: number;
  auto_admit_on_scan: number;
  has_vip?: number;
  manager_name?: string;
  stats?: {
    totalIssuedPasses: number;
    totalExpectedAttendees: number;
    totalPeopleAdmitted: number;
    uniquePassesUsed: number;
  } | null;
}

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
}

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => Promise<void> | void;
}

interface AppContextValue {
  user: AuthUser | null;
  authLoading: boolean;
  lang: Lang;
  setLang: (l: Lang) => void;
  t: ReturnType<typeof getT>;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  online: boolean;
  events: EventSummary[];
  selectedEventId: string;
  setSelectedEventId: (id: string) => void;
  selectedEvent: EventSummary | null;
  gates: Array<Record<string, unknown>>;
  zones: Array<Record<string, unknown>>;
  liveStats: Record<string, unknown> | null;
  refreshEvents: () => Promise<void>;
  refreshEventContext: () => Promise<void>;
  apiFetch: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setAuthSession: (user: AuthUser, token?: string) => void;
  can: (perm: PermissionCode) => boolean;
  showToast: (message: string, type?: ToastItem['type']) => void;
  confirmAction: (cfg: ConfirmState) => void;
  studioTemplateId: string;
  setStudioTemplateId: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [lang, setLang] = useState<Lang>('ka');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined' && window.localStorage?.getItem('ef_theme') === 'dark') {
      return 'dark';
    }
    return 'light';
  });
  const [online, setOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [selectedEvent, setSelectedEvent] = useState<EventSummary | null>(null);
  const [gates, setGates] = useState<Array<Record<string, unknown>>>([]);
  const [zones, setZones] = useState<Array<Record<string, unknown>>>([]);
  const [liveStats, setLiveStats] = useState<Record<string, unknown> | null>(null);
  const [studioTemplateId, setStudioTemplateId] = useState<string>('');

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      window.localStorage?.setItem('ef_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const showToast = useCallback((message: string, type: ToastItem['type'] = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  // All data lives in the EventFlow API (Cloudflare Worker + D1). `apiFetch` keeps the old
  // REST-style contract so every page works unchanged.
  const apiFetch = useCallback(async <T = unknown>(path: string, init: RequestInit = {}): Promise<T> => {
    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    try {
      return await firebaseRequest<T>(init.method || 'GET', path, body);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401 && path !== '/auth/me' && path !== '/auth/login') {
        setUser(null);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }, []);

  const refreshEvents = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ events: EventSummary[] }>('/events');
      setEvents(res.events);
      if (res.events.length > 0) {
        setSelectedEventId((prev) => {
          if (prev && res.events.some((e) => e.id === prev)) return prev;
          return res.events[0].id;
        });
      }
    } catch {
      // handled gracefully
    }
  }, [user, apiFetch]);

  // Throttled: scanners call this after every entry; Firestore reads are metered.
  const lastContextLoad = useRef<{ id: string; at: number; pending: Promise<void> | null }>({ id: '', at: 0, pending: null });
  const refreshEventContext = useCallback(async () => {
    if (!user || !selectedEventId) return;
    const state = lastContextLoad.current;
    if (state.id === selectedEventId && state.pending) return state.pending;
    if (state.id === selectedEventId && Date.now() - state.at < 5_000) return;
    const run = (async () => {
      try {
        const res = await apiFetch<{
          event: EventSummary;
          gates: Array<Record<string, unknown>>;
          zones: Array<Record<string, unknown>>;
          stats: Record<string, unknown>;
        }>(`/events/${selectedEventId}`);
        setSelectedEvent(res.event);
        setGates(res.gates);
        setZones(res.zones);
        setLiveStats(res.stats);
      } catch {
        // ignore if user lost access
      } finally {
        lastContextLoad.current = { id: selectedEventId, at: Date.now(), pending: null };
      }
    })();
    lastContextLoad.current = { id: selectedEventId, at: state.at, pending: run };
    return run;
  }, [user, selectedEventId, apiFetch]);

  // Who is signed in. A dropped connection must never sign anyone out (a door
  // phone reopening the app during a network blip keeps working): only a real
  // "not signed in" answer from the server clears the session.
  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const CACHE = 'eventflow.user';
    const check = async (first: boolean) => {
      try {
        const data = await apiFetch<{ user: AuthUser }>('/auth/me');
        if (!active) return;
        setUser(data.user);
        try { localStorage.setItem(CACHE, JSON.stringify(data.user)); } catch { /* private mode */ }
      } catch (err) {
        if (!active) return;
        const status = (err as { status?: number }).status;
        if (status === 401 || status === 403) {
          setUser(null);
          try { localStorage.removeItem(CACHE); } catch { /* ignore */ }
        } else {
          // offline / server unreachable: keep the last known user and try again shortly
          if (first) {
            try {
              const cached = localStorage.getItem(CACHE);
              if (cached) setUser(JSON.parse(cached));
            } catch { /* ignore */ }
          }
          retry = setTimeout(() => void check(false), 5000);
        }
      } finally {
        if (active && first) setAuthLoading(false);
      }
    };
    void check(true);
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [apiFetch]);

  useEffect(() => {
    if (!user) return;
    const again = () => void refreshEvents();
    window.addEventListener('online', again);
    // while the event list is still empty (it failed offline), retry every 10 s
    const timer = setInterval(() => {
      if (events.length === 0) again();
    }, 10_000);
    return () => {
      window.removeEventListener('online', again);
      clearInterval(timer);
    };
  }, [user, refreshEvents, events.length]);

  useEffect(() => {
    if (user) {
      refreshEvents();
    } else {
      setEvents([]);
      setSelectedEventId('');
      setSelectedEvent(null);
    }
  }, [user, refreshEvents]);

  useEffect(() => {
    if (user && selectedEventId) {
      refreshEventContext();
    }
  }, [user, selectedEventId, refreshEventContext]);

  // Live numbers: refresh every 2 min while the tab is visible (each refresh costs Firestore reads).
  useEffect(() => {
    if (!user || !selectedEventId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshEventContext();
    }, 120_000);
    return () => clearInterval(timer);
  }, [user, selectedEventId, refreshEventContext]);

  // remember who is signed in (used only when the server can't be reached at start)
  useEffect(() => {
    try {
      if (user) localStorage.setItem('eventflow.user', JSON.stringify(user));
      else if (!authLoading) localStorage.removeItem('eventflow.user');
    } catch {
      // private mode
    }
  }, [user, authLoading]);

  const setAuthSession = useCallback((u: AuthUser, token?: string) => {
    void token;
    setUser(u);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setUser(res.user);
    },
    [apiFetch]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setUser(null);
  }, [apiFetch]);

  const can = useCallback(
    (perm: PermissionCode) => {
      if (!user) return false;
      return hasPermission(user.orgRoleCode, perm, user.customGrants, user.customRevokes);
    },
    [user]
  );

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'light' ? 'dark' : 'light'));
  }, []);

  const confirmAction = useCallback((cfg: ConfirmState) => {
    setConfirmState(cfg);
  }, []);

  const t = getT(lang);

  return (
    <AppContext.Provider
      value={{
        user,
        authLoading,
        lang,
        setLang,
        t,
        theme,
        toggleTheme,
        online,
        events,
        selectedEventId,
        setSelectedEventId,
        selectedEvent,
        gates,
        zones,
        liveStats,
        refreshEvents,
        refreshEventContext,
        apiFetch,
        login,
        logout,
        setAuthSession,
        can,
        showToast,
        confirmAction,
        studioTemplateId,
        setStudioTemplateId,
      }}
    >
      {children}

      {/* Accessible Toast Stack */}
      <div
        aria-live="polite"
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0"
      >
        {toasts.map((toast) => {
          const colors =
            toast.type === 'success'
              ? 'bg-emerald-700 text-white border-emerald-600'
              : toast.type === 'error'
                ? 'bg-red-700 text-white border-red-600'
                : toast.type === 'warning'
                  ? 'bg-amber-600 text-white border-amber-500'
                  : 'bg-slate-900 dark:bg-slate-800 text-white border-slate-700';
          return (
            <div
              key={toast.id}
              className={`pointer-events-auto rounded-lg border px-4 py-3 text-sm font-medium shadow-lg ${colors}`}
            >
              {toast.message}
            </div>
          );
        })}
      </div>

      {/* Confirmation Modal */}
      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {confirmState.title}
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              {confirmState.message}
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmState(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={async () => {
                  setConfirmBusy(true);
                  try {
                    await confirmState.onConfirm();
                    setConfirmState(null);
                  } catch (err) {
                    // never fail silently: show why the action did not go through
                    console.error(err);
                    showToast(err instanceof Error ? err.message : String(err), 'error');
                  } finally {
                    setConfirmBusy(false);
                  }
                }}
                className={`rounded-lg px-4 py-2 text-sm font-medium text-white ${
                  confirmState.destructive
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {confirmState.confirmLabel || t.common.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
