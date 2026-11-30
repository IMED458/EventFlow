import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Lang, getT } from '../lib/i18n';
import { PermissionCode, RoleCode, hasPermission } from '../lib/domain';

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
  const tokenRef = useRef<string | null>(null);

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

  const apiFetch = useCallback(async <T = unknown>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
    };
    if (init.body && !(init.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (tokenRef.current) {
      headers['Authorization'] = `Bearer ${tokenRef.current}`;
    }

    const res = await fetch(`/api${path}`, {
      ...init,
      headers,
      credentials: 'include',
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { error: text || 'Server error' };
    }

    if (!res.ok) {
      if (res.status === 401 && path !== '/auth/me' && path !== '/auth/login') {
        setUser(null);
      }
      throw new Error(String(json.error || `Request failed (${res.status})`));
    }

    return json as T;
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

  const refreshEventContext = useCallback(async () => {
    if (!user || !selectedEventId) return;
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
    }
  }, [user, selectedEventId, apiFetch]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await apiFetch<{ user: AuthUser }>('/auth/me');
        if (active) setUser(data.user);
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [apiFetch]);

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

  // Real-time SSE attendance stream
  useEffect(() => {
    if (!user || !selectedEventId) return;
    const es = new EventSource(`/api/events/${selectedEventId}/stream`);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'stats' && msg.stats) {
          setLiveStats(msg.stats);
        }
      } catch {
        // ignore keepalive parse
      }
    };
    return () => {
      es.close();
    };
  }, [user, selectedEventId]);

  const setAuthSession = useCallback((u: AuthUser, token?: string) => {
    if (token) tokenRef.current = token;
    setUser(u);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      tokenRef.current = res.token;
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
    tokenRef.current = null;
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
