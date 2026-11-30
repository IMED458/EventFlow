import React, { useEffect, useState } from 'react';
import { useApp } from '../contexts/AppContext';

export const SettingsPage: React.FC = () => {
  const { user, apiFetch, can, t, lang, setLang, theme, toggleTheme, showToast } = useApp();
  const [orgName, setOrgName] = useState(user?.organizationName || '');
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    if (user) {
      setOrgName(user.organizationName);
      setFullName(user.fullName);
      setPhone(user.phone || '');
    }
  }, [user]);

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
    <div className="max-w-3xl space-y-6">
      {/* Appearance & Language */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <h2 className="text-base font-bold">{lang === 'ka' ? 'ინტერფეისი და ენა' : 'Interface & Language'}</h2>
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

      {/* User Profile */}
      <form onSubmit={handleSaveProfile} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <h2 className="text-base font-bold">{lang === 'ka' ? 'პირადი პროფილი' : 'User Profile'}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs font-medium mb-1">{t.auth.fullName}</label>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ტელეფონი' : 'Phone'}</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'ახალი პაროლი (არასავალდებულო)' : 'New Password (Optional)'}</label>
            <input type="password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
          </div>
        </div>
        <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">
          {t.common.save}
        </button>
      </form>

      {/* Organization Settings */}
      {can('org:manage') && (
        <form onSubmit={handleSaveOrg} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="text-base font-bold">{lang === 'ka' ? 'ორგანიზაციის პარამეტრები' : 'Organization Settings'}</h2>
          <div>
            <label className="block text-xs font-medium mb-1">{t.auth.orgName}</label>
            <input value={orgName} onChange={(e) => setOrgName(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
          </div>
          <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white">
            {t.common.save}
          </button>
        </form>
      )}
    </div>
  );
};
