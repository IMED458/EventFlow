import React, { useEffect, useState } from 'react';
import { Lock, Mail, Moon, ShieldCheck, Sun, User } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const LoginPage: React.FC = () => {
  const { apiFetch, login, setAuthSession, t, lang, setLang, theme, toggleTheme, showToast } = useApp();

  const [mode, setMode] = useState<'login' | 'setup' | 'forgot' | 'reset'>('login');
  const [demoMode, setDemoMode] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [orgName, setOrgName] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{ needsSetup: boolean; demoMode: boolean }>('/auth/setup-status')
      .then((res) => {
        if (res.needsSetup) setMode('setup');
        setDemoMode(res.demoMode);
      })
      .catch(() => {});
  }, [apiFetch]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'შესვლა ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: any }>('/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ organizationName: orgName, fullName, email, password }),
      });
      setAuthSession(res.user, res.token);
      showToast('ორგანიზაცია წარმატებით შეიქმნა', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ინიციალიზაცია ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string; devPreviewCode?: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setDevCodeHint(res.devPreviewCode || null);
      showToast(res.message, 'info');
      setMode('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'მოთხოვნა ვერ შესრულდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await apiFetch('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, code: resetCode, newPassword: password }),
      });
      showToast('პაროლი განახლდა, გაიარეთ ავტორიზაცია', 'success');
      setMode('login');
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'აღდგენა ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const quickFillDemo = async (demoEmail: string) => {
    setError('');
    setSubmitting(true);
    try {
      await login(demoEmail, 'EventFlow2027!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">EventFlow</span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setLang(lang === 'ka' ? 'en' : 'ka')}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {lang === 'ka' ? 'ENG' : 'ქარ'}
          </button>
          <button
            type="button"
            aria-label="Toggle theme"
            onClick={toggleTheme}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Editorial Left Column */}
          <div className="lg:col-span-6 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col">
            <div className="relative h-64 lg:h-72 bg-slate-900">
              <img
                src="/src/assets/images/event_summer_festival_1794512419707.jpg"
                alt="EventFlow Amphitheater"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-transparent flex flex-col justify-end p-6">
                <p className="text-xs font-medium text-amber-300">Event Operations & Access Control</p>
                <h1 className="mt-1 text-2xl font-bold text-white leading-tight">
                  {lang === 'ka'
                    ? 'ღონისძიებების, მოსაწვევებისა და კარის კონტროლის ერთიანი სისტემა'
                    : 'Unified Event, Invitation & Door Access Platform'}
                </h1>
              </div>
            </div>
            <div className="p-6 flex-1 flex flex-col justify-between gap-4">
              <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
                <p>
                  {lang === 'ka'
                    ? 'მართეთ ბილეთების ინვენტარი, შექმენით პერსონალიზებული QR მოსაწვევები, აკონტროლეთ VIP/ბექსთეიჯ ზონები და დააფიქსირეთ სტუმრები რეალურ დროში.'
                    : 'Manage ticket inventory, design personalized QR invitations, enforce VIP/backstage zones, and run multi-gate door check-ins in real time.'}
                </p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span>QR Scanner</span>
                  <span aria-hidden="true">·</span>
                  <span>Guest List Search</span>
                  <span aria-hidden="true">·</span>
                  <span>VIP & Backstage</span>
                  <span aria-hidden="true">·</span>
                  <span>Live Analytics</span>
                </div>
              </div>
            </div>
          </div>

          {/* Auth Form Column */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 flex flex-col justify-center">
            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-5">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight">{t.auth.loginTitle}</h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.auth.loginSubtitle}</p>
                </div>

                {error && (
                  <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300">
                    {error}
                  </div>
                )}

                <div>
                  <label htmlFor="login-email" className="block text-sm font-medium mb-1.5">
                    {t.auth.email}
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@eventflow.ge"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="login-password" className="block text-sm font-medium">
                      {t.auth.password}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setMode('forgot');
                      }}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {t.auth.forgotPassword}
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      id="login-password"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold py-2.5 px-4 text-sm transition-colors"
                >
                  {submitting ? t.common.loading : t.auth.loginBtn}
                </button>

                {demoMode && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2.5">
                      {t.auth.demoQuickLogin}
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {[
                        { email: 'admin@eventflow.ge', label: 'Org Admin' },
                        { email: 'manager@eventflow.ge', label: 'Event Manager' },
                        { email: 'tickets@eventflow.ge', label: 'Ticket Manager' },
                        { email: 'supervisor@eventflow.ge', label: 'Door Supervisor' },
                        { email: 'scanner@eventflow.ge', label: 'Door Scanner' },
                        { email: 'vipstaff@eventflow.ge', label: 'VIP / Backstage' },
                      ].map((d) => (
                        <button
                          key={d.email}
                          type="button"
                          disabled={submitting}
                          onClick={() => quickFillDemo(d.email)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left truncate"
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </form>
            )}

            {mode === 'setup' && (
              <form onSubmit={handleSetup} className="space-y-4">
                <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <ShieldCheck className="w-5 h-5" />
                  <h2 className="text-xl font-bold">{t.auth.setupTitle}</h2>
                </div>
                <p className="text-sm text-slate-500 dark:text-slate-400">{t.auth.setupSubtitle}</p>
                {error && <div className="rounded-lg bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">{error}</div>}
                <div>
                  <label htmlFor="setup-org" className="block text-sm font-medium mb-1">{t.auth.orgName}</label>
                  <input
                    id="setup-org"
                    required
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="setup-name" className="block text-sm font-medium mb-1">{t.auth.fullName}</label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      id="setup-name"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="setup-email" className="block text-sm font-medium mb-1">{t.auth.email}</label>
                  <input
                    id="setup-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="setup-pass" className="block text-sm font-medium mb-1">{t.auth.password}</label>
                  <input
                    id="setup-pass"
                    type="password"
                    minLength={8}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-sm"
                >
                  {t.auth.createAdminBtn}
                </button>
              </form>
            )}

            {(mode === 'forgot' || mode === 'reset') && (
              <form onSubmit={mode === 'forgot' ? handleForgot : handleReset} className="space-y-4">
                <h2 className="text-xl font-bold">{t.auth.resetTitle}</h2>
                {error && <div className="rounded-lg bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">{error}</div>}
                {devCodeHint && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200 font-mono">
                    Reset Code: {devCodeHint}
                  </div>
                )}
                <div>
                  <label htmlFor="reset-email" className="block text-sm font-medium mb-1">{t.auth.email}</label>
                  <input
                    id="reset-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                {mode === 'reset' && (
                  <>
                    <div>
                      <label htmlFor="reset-code" className="block text-sm font-medium mb-1">აღდგენის კოდი / Reset Code</label>
                      <input
                        id="reset-code"
                        required
                        value={resetCode}
                        onChange={(e) => setResetCode(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="reset-new-pass" className="block text-sm font-medium mb-1">ახალი პაროლი / New Password</label>
                      <input
                        id="reset-new-pass"
                        type="password"
                        minLength={8}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>
                  </>
                )}
                <button type="submit" disabled={submitting} className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-sm">
                  {mode === 'forgot' ? t.auth.resetBtn : t.auth.resetConfirmBtn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                  }}
                  className="w-full text-xs text-slate-500 hover:underline py-1"
                >
                  {t.auth.backToLogin}
                </button>
              </form>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
