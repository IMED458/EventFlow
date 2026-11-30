import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarCheck2,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const LoginPage: React.FC = () => {
  const { apiFetch, login, setAuthSession, t, lang, setLang, theme, toggleTheme, showToast } = useApp();
  const [mode, setMode] = useState<'login' | 'setup' | 'forgot' | 'reset'>('login');
  const [demoMode, setDemoMode] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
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
      .then((response) => {
        if (response.needsSetup) setMode('setup');
        setDemoMode(response.demoMode);
      })
      .catch(() => {});
  }, [apiFetch]);

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'შესვლა ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetup = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const response = await apiFetch<{ token: string; user: any }>('/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ organizationName: orgName, fullName, email, password }),
      });
      setAuthSession(response.user, response.token);
      showToast(lang === 'ka' ? 'ორგანიზაცია წარმატებით შეიქმნა' : 'Organization created', 'success');
    } catch (setupError) {
      setError(setupError instanceof Error ? setupError.message : 'ინიციალიზაცია ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgot = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const response = await apiFetch<{ message: string; devPreviewCode?: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setDevCodeHint(response.devPreviewCode || null);
      showToast(response.message, 'info');
      setMode('reset');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'მოთხოვნა ვერ შესრულდა');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await apiFetch('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, code: resetCode, newPassword: password }),
      });
      showToast(lang === 'ka' ? 'პაროლი განახლდა — გაიარეთ ავტორიზაცია' : 'Password updated — sign in', 'success');
      setMode('login');
      setPassword('');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'აღდგენა ვერ მოხერხდა');
    } finally {
      setSubmitting(false);
    }
  };

  const quickDemoLogin = async (demoEmail: string) => {
    setError('');
    setSubmitting(true);
    try {
      await login(demoEmail, 'EventFlow2027!');
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'Demo login failed');
    } finally {
      setSubmitting(false);
    }
  };

  const passwordField = (id: string) => (
    <div className="relative">
      <Lock className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
      <input
        id={id}
        type={showPassword ? 'text' : 'password'}
        minLength={mode === 'login' ? undefined : 8}
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder="••••••••"
        className="field pl-10 pr-11"
      />
      <button type="button" onClick={() => setShowPassword((visible) => !visible)} className="absolute right-2 top-1.5 grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200" aria-label={showPassword ? 'Hide password' : 'Show password'}>
        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 lg:grid lg:grid-cols-[1.05fr_0.95fr]">
      <section className="relative hidden min-h-screen overflow-hidden bg-slate-950 lg:block">
        <img src="/src/assets/images/event_summer_festival_1794512419707.jpg" alt="Tbilisi event" className="absolute inset-0 h-full w-full object-cover opacity-75" />
        <div className="absolute inset-0 bg-gradient-to-br from-slate-950/40 via-slate-950/25 to-indigo-950/85" />
        <div className="relative flex h-full min-h-screen flex-col justify-between p-10 xl:p-14">
          <div className="flex items-center gap-3 text-white">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-white/15 backdrop-blur">
              <CalendarCheck2 className="h-5 w-5" />
            </span>
            <div>
              <p className="text-lg font-extrabold tracking-tight">EventFlow</p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/55">Event OS</p>
            </div>
          </div>

          <div className="max-w-xl text-white">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold backdrop-blur">
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              {lang === 'ka' ? 'ღონისძიების სრული ციკლი' : 'The complete event lifecycle'}
            </span>
            <h1 className="mt-5 text-4xl font-extrabold leading-[1.12] tracking-tight xl:text-5xl">
              {lang === 'ka' ? 'მართეთ სტუმრის გზა ერთი სივრციდან.' : 'Run every guest journey from one place.'}
            </h1>
            <p className="mt-5 max-w-lg text-sm leading-7 text-white/72 xl:text-base">
              {lang === 'ka'
                ? 'დაგეგმვა, მოსაწვევები, QR ბილეთები, გეითები და ცოცხალი ანალიტიკა — მშვიდი ოპერაციებისთვის ღონისძიების დღემდე და მის შემდეგ.'
                : 'Planning, invitations, QR passes, gates and live analytics — built for calm operations before, during and after the event.'}
            </p>
            <div className="mt-8 grid grid-cols-3 gap-3">
              {[
                lang === 'ka' ? 'QR დაშვება' : 'QR access',
                lang === 'ka' ? 'VIP ზონები' : 'VIP zones',
                lang === 'ka' ? 'Live ანალიტიკა' : 'Live analytics',
              ].map((feature) => (
                <div key={feature} className="rounded-2xl border border-white/15 bg-white/10 p-3 text-xs font-semibold backdrop-blur">
                  <CheckCircle2 className="mb-2 h-4 w-4 text-emerald-300" />
                  {feature}
                </div>
              ))}
            </div>
          </div>

          <p className="text-xs text-white/45">© {new Date().getFullYear()} EventFlow · Tbilisi, Georgia</p>
        </div>
      </section>

      <section className="relative flex min-h-screen flex-col">
        <header className="flex items-center justify-between px-5 py-5 sm:px-8 lg:justify-end">
          <div className="flex items-center gap-2 lg:hidden">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-600 text-white"><CalendarCheck2 className="h-4 w-4" /></span>
            <span className="font-extrabold">EventFlow</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setLang(lang === 'ka' ? 'en' : 'ka')} className="icon-button w-auto px-3 text-xs font-bold">{lang === 'ka' ? 'EN' : 'ქარ'}</button>
            <button type="button" onClick={toggleTheme} className="icon-button" aria-label="Toggle theme">
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-5 pb-10 sm:px-8">
          <div className="w-full max-w-md">
            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-5">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.15em] text-indigo-600 dark:text-indigo-400">{lang === 'ka' ? 'კეთილი იყოს თქვენი დაბრუნება' : 'Welcome back'}</p>
                  <h2 className="mt-2 text-3xl font-extrabold tracking-tight">{t.auth.loginTitle}</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">{t.auth.loginSubtitle}</p>
                </div>

                {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">{error}</div>}

                <div>
                  <label htmlFor="login-email" className="mb-1.5 block text-xs font-bold">{t.auth.email}</label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                    <input id="login-email" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="admin@eventflow.ge" className="field pl-10" />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label htmlFor="login-password" className="text-xs font-bold">{t.auth.password}</label>
                    <button type="button" onClick={() => { setError(''); setMode('forgot'); }} className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400">{t.auth.forgotPassword}</button>
                  </div>
                  {passwordField('login-password')}
                </div>

                <button type="submit" disabled={submitting} className="btn-primary w-full">{submitting ? t.common.loading : t.auth.loginBtn}</button>

                {demoMode && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/70">
                    <p className="mb-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">{t.auth.demoQuickLogin}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {[
                        ['admin@eventflow.ge', 'Org Admin'],
                        ['manager@eventflow.ge', 'Manager'],
                        ['tickets@eventflow.ge', 'Tickets'],
                        ['supervisor@eventflow.ge', 'Supervisor'],
                        ['scanner@eventflow.ge', 'Scanner'],
                        ['vipstaff@eventflow.ge', 'VIP Staff'],
                      ].map(([demoEmail, label]) => (
                        <button key={demoEmail} type="button" disabled={submitting} onClick={() => quickDemoLogin(demoEmail)} className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-left text-[11px] font-bold text-slate-600 transition hover:border-indigo-200 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-indigo-800">{label}</button>
                      ))}
                    </div>
                  </div>
                )}
              </form>
            )}

            {mode === 'setup' && (
              <form onSubmit={handleSetup} className="space-y-4">
                <div className="grid h-11 w-11 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300"><ShieldCheck className="h-5 w-5" /></div>
                <div>
                  <h2 className="text-2xl font-extrabold tracking-tight">{t.auth.setupTitle}</h2>
                  <p className="mt-1 text-sm text-slate-500">{t.auth.setupSubtitle}</p>
                </div>
                {error && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</div>}
                <div><label htmlFor="setup-org" className="mb-1.5 block text-xs font-bold">{t.auth.orgName}</label><input id="setup-org" required value={orgName} onChange={(event) => setOrgName(event.target.value)} className="field" /></div>
                <div><label htmlFor="setup-name" className="mb-1.5 block text-xs font-bold">{t.auth.fullName}</label><div className="relative"><User className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" /><input id="setup-name" required value={fullName} onChange={(event) => setFullName(event.target.value)} className="field pl-10" /></div></div>
                <div><label htmlFor="setup-email" className="mb-1.5 block text-xs font-bold">{t.auth.email}</label><input id="setup-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="field" /></div>
                <div><label htmlFor="setup-password" className="mb-1.5 block text-xs font-bold">{t.auth.password}</label>{passwordField('setup-password')}</div>
                <button type="submit" disabled={submitting} className="btn-primary w-full">{submitting ? t.common.loading : t.auth.createAdminBtn}</button>
              </form>
            )}

            {(mode === 'forgot' || mode === 'reset') && (
              <form onSubmit={mode === 'forgot' ? handleForgot : handleReset} className="space-y-4">
                <button type="button" onClick={() => { setMode('login'); setError(''); }} className="inline-flex items-center gap-2 text-xs font-bold text-slate-500 hover:text-slate-900 dark:hover:text-white"><ArrowLeft className="h-4 w-4" />{t.auth.backToLogin}</button>
                <div><h2 className="text-2xl font-extrabold tracking-tight">{t.auth.resetTitle}</h2><p className="mt-1 text-sm text-slate-500">{lang === 'ka' ? 'მიუთითეთ ანგარიშის ელ. ფოსტა.' : 'Enter the email for your account.'}</p></div>
                {error && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</div>}
                {devCodeHint && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-mono text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Reset Code: {devCodeHint}</div>}
                <div><label htmlFor="reset-email" className="mb-1.5 block text-xs font-bold">{t.auth.email}</label><input id="reset-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="field" /></div>
                {mode === 'reset' && <><div><label htmlFor="reset-code" className="mb-1.5 block text-xs font-bold">{lang === 'ka' ? 'აღდგენის კოდი' : 'Reset code'}</label><input id="reset-code" required value={resetCode} onChange={(event) => setResetCode(event.target.value)} className="field font-mono" /></div><div><label htmlFor="reset-password" className="mb-1.5 block text-xs font-bold">{lang === 'ka' ? 'ახალი პაროლი' : 'New password'}</label>{passwordField('reset-password')}</div></>}
                <button type="submit" disabled={submitting} className="btn-primary w-full">{submitting ? t.common.loading : mode === 'forgot' ? t.auth.resetBtn : t.auth.resetConfirmBtn}</button>
              </form>
            )}
          </div>
        </main>
      </section>
    </div>
  );
};
