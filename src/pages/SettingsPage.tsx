import React, { useEffect, useState } from 'react';
import { Building2, CheckCircle2, CircleDashed, KeyRound, Palette, UserRound } from 'lucide-react';
import { useApp } from '../contexts/AppContext';

export const SettingsPage: React.FC = () => {
  const { user, apiFetch, can, t, lang, setLang, theme, toggleTheme, showToast } = useApp();
  const [orgName, setOrgName] = useState(user?.organizationName || '');
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [newPassword, setNewPassword] = useState('');
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; provider: string; model: string } | null>(null);

  useEffect(() => {
    if (user) {
      setOrgName(user.organizationName);
      setFullName(user.fullName);
      setPhone(user.phone || '');
    }
  }, [user]);

  useEffect(() => {
    apiFetch<{ configured: boolean; provider: string; model: string }>('/ai/status')
      .then(setAiStatus)
      .catch(() => setAiStatus({ configured: false, provider: 'Google AI Studio', model: '—' }));
  }, [apiFetch]);

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/organization', {
        method: 'PATCH',
        body: JSON.stringify({ name: orgName, default_language: lang }),
      });
      showToast(lang === 'ka' ? 'ორგანიზაციის პარამეტრები შენახულია' : 'Organization saved', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName,
          phone,
          ...(newPassword ? { newPassword } : {}),
        }),
      });
      setNewPassword('');
      showToast(lang === 'ka' ? 'პროფილი განახლდა' : 'Profile updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      {/* Appearance & Language */}
      <div className="surface-card p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300"><Palette className="h-4 w-4" /></span>
          <div><h2 className="text-base font-bold">{lang === 'ka' ? 'ინტერფეისი და ენა' : 'Interface & Language'}</h2><p className="text-xs text-slate-500">{lang === 'ka' ? 'მოარგეთ სამუშაო სივრცე თქვენს გუნდს' : 'Adapt the workspace for your team'}</p></div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 text-sm">
          <span>{lang === 'ka' ? 'ენა' : 'Display Language'}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setLang('ka')}
              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                lang === 'ka' ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 dark:border-slate-700'
              }`}
            >
              ქართული
            </button>
            <button
              type="button"
              onClick={() => setLang('en')}
              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                lang === 'en' ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 dark:border-slate-700'
              }`}
            >
              English
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 text-sm pt-2 border-t border-slate-100 dark:border-slate-800">
          <span>{lang === 'ka' ? 'თემა' : 'Color Theme'}</span>
          <button
            type="button"
            onClick={toggleTheme}
            className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold"
          >
            {theme === 'light' ? (lang === 'ka' ? 'ნათელი რეჟიმი' : 'Light Mode') : (lang === 'ka' ? 'მუქი რეჟიმი' : 'Dark Mode')}
          </button>
        </div>
      </div>

      {/* Google AI Studio connection */}
      <div className="surface-card overflow-hidden">
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950 dark:text-violet-300"><KeyRound className="h-4 w-4" /></span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold">Google AI Studio</h2>
                {aiStatus?.configured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"><CheckCircle2 className="h-3 w-3" />{lang === 'ka' ? 'დაკავშირებულია' : 'Connected'}</span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300"><CircleDashed className="h-3 w-3" />{aiStatus ? (lang === 'ka' ? 'საჭიროა გასაღები' : 'Key required') : (lang === 'ka' ? 'მოწმდება…' : 'Checking…')}</span>
                )}
              </div>
              <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500 dark:text-slate-400">
                {lang === 'ka'
                  ? 'AI ღონისძიების დამგეგმავი ქმნის დასახელებას, აღწერას, ლოკაციისა და ბილეთების საწყის მონახაზს. API გასაღები ინახება მხოლოდ სერვერზე.'
                  : 'The AI event planner drafts names, descriptions, venue details and initial ticket structure. The API key stays server-side.'}
              </p>
            </div>
          </div>
          <div className="shrink-0 rounded-xl bg-slate-50 px-3 py-2 text-left dark:bg-slate-950 sm:text-right">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Model</p>
            <p className="mt-0.5 text-xs font-bold text-slate-700 dark:text-slate-200">{aiStatus?.model || '—'}</p>
          </div>
        </div>
        {!aiStatus?.configured && aiStatus && (
          <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300 sm:px-6">
            {lang === 'ka' ? 'დასაკავშირებლად deployment environment-ში დაამატეთ ' : 'To connect it, add '}
            <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">GEMINI_API_KEY</code>
            {lang === 'ka' ? ' და გადატვირთეთ სერვისი.' : ' to the deployment environment and restart the service.'}
          </div>
        )}
      </div>

      {/* User Profile */}
      <form onSubmit={handleSaveProfile} className="surface-card p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-950 dark:text-sky-300"><UserRound className="h-4 w-4" /></span><h2 className="text-base font-bold">{lang === 'ka' ? 'პირადი პროფილი' : 'User Profile'}</h2></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs font-medium mb-1">{t.auth.fullName}</label>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} className="field" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ტელეფონი' : 'Phone'}</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className="field" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ახალი პაროლი (არასავალდებულო)' : 'New Password (Optional)'}</label>
            <input type="password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="field" />
          </div>
        </div>
        <button type="submit" className="btn-primary">
          {t.common.save}
        </button>
      </form>

      {/* Organization Settings */}
      {can('org:manage') && (
        <form onSubmit={handleSaveOrg} className="surface-card p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950 dark:text-amber-300"><Building2 className="h-4 w-4" /></span><h2 className="text-base font-bold">{lang === 'ka' ? 'ორგანიზაციის პარამეტრები' : 'Organization Settings'}</h2></div>
          <div>
            <label className="block text-xs font-medium mb-1">{t.auth.orgName}</label>
            <input value={orgName} onChange={(e) => setOrgName(e.target.value)} className="field" />
          </div>
          <button type="submit" className="btn-primary">
            {t.common.save}
          </button>
        </form>
      )}
    </div>
  );
};
