import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import { ArrowLeft, CalendarDays, Check, Download, FileDown, LoaderCircle, LogOut, MapPin, QrCode, ShieldCheck, Ticket } from 'lucide-react';
import { InvitationTemplate, generateSingleInvitationPng } from '../lib/invitationRenderer';
import { fallbackInviteTemplate, toPassPayload } from '../lib/inviteDesign';
import { saveTickets, useGalleryTap } from '../lib/saveTickets';
import { request } from '../firebase/api';

type Lang = 'ka' | 'en';
type Availability = 'open' | 'paused' | 'closed' | 'full' | 'not_started' | 'ended' | 'disabled';

interface PublicEvent {
  name: string;
  description: string;
  coverImageUrl: string;
  venueName: string;
  location: string;
  startAt: string;
  availability: Availability;
  maxPerPhone: number;
  available: number;
  smsRequired: boolean;
  registrationDeadline: string | null;
  registrationStart: string | null;
  // personal link: a fixed number of tickets for one person
  personal?: boolean;
  fixedQuantity?: number;
  claimed?: boolean;
}

interface GuestPass {
  id: string;
  number: number;
  ticketNumber: string;
  status: 'active' | 'used' | 'revoked' | 'expired';
  usedAt: string | null;
  templateId: string | null;
  qrDataUrl: string | null;
}

interface PassesPayload {
  guest: { firstName: string; lastName: string; phoneMasked: string; blocked: boolean };
  passes: GuestPass[];
  templates: InvitationTemplate[];
  defaultTemplateId: string | null;
}

const ERRORS: Record<string, { ka: string; en: string }> = {
  VALIDATION: { ka: 'გთხოვთ, სწორად შეავსოთ ყველა ველი.', en: 'Please fill in all fields correctly.' },
  INVALID_PHONE: { ka: 'ტელეფონის ნომერი არასწორია.', en: 'The phone number is not valid.' },
  INVALID_QUANTITY: { ka: 'აირჩიეთ დასაშვები რაოდენობა.', en: 'Choose an allowed number of invitations.' },
  RATE_LIMITED: { ka: 'ძალიან ბევრი მცდელობა. სცადეთ რამდენიმე წუთში.', en: 'Too many attempts. Please try again in a few minutes.' },
  SMS_FAILED: { ka: 'SMS კოდი ვერ გაიგზავნა. სცადეთ ხელახლა.', en: 'Could not send the SMS code. Please try again.' },
  OTP_INVALID: { ka: 'კოდი არასწორია.', en: 'Incorrect code.' },
  OTP_EXPIRED: { ka: 'კოდს ვადა გაუვიდა. მოითხოვეთ ახალი.', en: 'The code has expired. Request a new one.' },
  OTP_LOCKED: { ka: 'ძალიან ბევრი არასწორი მცდელობა. მოითხოვეთ ახალი კოდი.', en: 'Too many wrong attempts. Request a new code.' },
  OTP_USED: { ka: 'ეს კოდი უკვე გამოყენებულია. მოითხოვეთ ახალი.', en: 'This code was already used. Request a new one.' },
  OTP_NOT_FOUND: { ka: 'მოითხოვეთ ახალი კოდი.', en: 'Request a new code.' },
  CAPACITY_FULL: { ka: 'რეგისტრაცია დასრულდა. ყველა მოსაწვევი გაცემულია.', en: 'Registration is now closed. All available invitations have been claimed.' },
  QUANTITY_UNAVAILABLE: { ka: 'მოთხოვნილი რაოდენობა აღარ არის ხელმისაწვდომი.', en: 'The requested number is no longer available.' },
  REGISTRATION_PAUSED: { ka: 'ახალი რეგისტრაცია დროებით შეჩერებულია.', en: 'New registrations are paused.' },
  REGISTRATION_CLOSED: { ka: 'რეგისტრაცია დახურულია.', en: 'Registration is closed.' },
  REGISTRATION_NOT_STARTED: { ka: 'რეგისტრაცია ჯერ არ დაწყებულა.', en: 'Registration has not started yet.' },
  REGISTRATION_ENDED: { ka: 'რეგისტრაციის ვადა ამოიწურა.', en: 'The registration deadline has passed.' },
  NOT_REGISTERED: { ka: 'ამ ნომერზე მოსაწვევი არ არის რეგისტრირებული.', en: 'No invitations are registered for this number.' },
  TRY_AGAIN: { ka: 'სცადეთ ხელახლა.', en: 'Please try again.' },
  LINK_USED: { ka: 'ეს პერსონალური ლინკი უკვე გამოყენებულია. თუ თქვენ ხართ, დააჭირეთ „უკვე გაქვთ მოსაწვევი?“ და შეიყვანეთ ნომერი.', en: 'This personal link has already been used. If it was you, tap “Already have an invitation?” and enter your number.' },
  ALREADY_REGISTERED_UNVERIFIED: { ka: 'ეს ნომერი უკვე რეგისტრირებულია. გახსენით ლინკი იმ მოწყობილობაზე, სადაც დარეგისტრირდით, ან დაუკავშირდით ორგანიზატორს.', en: 'This number is already registered. Open the link on the device you registered with, or contact the organizer.' },
  SESSION_EXPIRED: { ka: 'გთხოვთ, ნომერი თავიდან დაადასტუროთ.', en: 'Please verify your phone number again.' },
};

class ApiError extends Error {
  code: string;
  data: Record<string, any>;
  constructor(message: string, code: string, data: Record<string, any>) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

async function call<T>(path: string, init: { method?: string; body?: string; session?: string } = {}): Promise<T> {
  try {
    const body = init.body ? JSON.parse(init.body) : init.session ? { session: init.session } : undefined;
    return await request<T>(init.method || 'GET', `/public/invite/${path}`, body);
  } catch (err) {
    const e = err as { message?: string; code?: string; details?: Record<string, any> };
    throw new ApiError(e.message || 'Error', e.code || 'ERROR', e.details || {});
  }
}

function formatDate(iso: string, lang: Lang) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(lang === 'ka' ? 'ka-GE' : 'en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export const PublicInvitePage: React.FC<{ token: string }> = ({ token }) => {
  const [lang, setLang] = useState<Lang>('ka');
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const errText = (e: unknown) => {
    if (e instanceof ApiError) {
      const m = ERRORS[e.code];
      if (e.code === 'QUANTITY_UNAVAILABLE' && typeof e.data.available === 'number') {
        return L(`ხელმისაწვდომია მხოლოდ ${e.data.available} მოსაწვევი.`, `Only ${e.data.available} invitation(s) are still available.`);
      }
      if (e.code === 'OTP_INVALID' && typeof e.data.attemptsLeft === 'number') {
        return L(`კოდი არასწორია. დარჩა ${e.data.attemptsLeft} მცდელობა.`, `Incorrect code. ${e.data.attemptsLeft} attempt(s) left.`);
      }
      if (m) return m[lang];
      return e.message;
    }
    return L('კავშირის შეცდომა. სცადეთ ხელახლა.', 'Connection error. Please try again.');
  };

  const storageKey = `ef_invite_session_${token}`;
  const [loading, setLoading] = useState(true);
  const [event, setEvent] = useState<PublicEvent | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [step, setStep] = useState<'form' | 'verify' | 'passes'>('form');
  const [lookup, setLookup] = useState(false);
  const [form, setForm] = useState({ firstName: '', lastName: '', phone: '+995 ', quantity: 0, website: '' });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verification, setVerification] = useState<{ id: string; phoneMasked: string; devCode?: string; testMode: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [notice, setNotice] = useState('');
  const [payload, setPayload] = useState<PassesPayload | null>(null);
  const [images, setImages] = useState<Record<string, string>>({});
  const [downloading, setDownloading] = useState(false);
  const [shown, setShown] = useState(20); // big sets (e.g. 500) are shown 20 at a time
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const saveAbort = useRef<AbortController | null>(null);
  const gallery = useGalleryTap(lang);
  const codeRef = useRef<HTMLInputElement>(null);

  const loadPasses = useCallback(async (session: string) => {
    const data = await call<PassesPayload>(`${token}/passes`, { session });
    setPayload(data);
    setStep('passes');
  }, [token]);

  useEffect(() => {
    document.title = 'Invitation';
    (async () => {
      try {
        const res = await call<{ event: PublicEvent }>(token);
        setEvent(res.event);
        document.title = res.event.name;
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          try {
            await loadPasses(saved);
          } catch {
            localStorage.removeItem(storageKey);
          }
        }
        if (res.event.availability !== 'open') setLookup(true);
        if (res.event.personal && !res.event.claimed) setForm((f) => ({ ...f, quantity: Number(res.event.fixedQuantity || 1) }));
      } catch {
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    })();
  }, [token, storageKey, loadPasses]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((v) => v - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  // Render each valid invitation on the organizer's chosen design.
  const templateFor = useCallback((p: GuestPass): InvitationTemplate => {
    const tpl = payload?.templates.find((t) => t.id === (p.templateId || payload.defaultTemplateId));
    return tpl || fallbackInviteTemplate();
  }, [payload]);

  useEffect(() => {
    if (!payload || !event) return;
    let cancelled = false;
    (async () => {
      const out: Record<string, string> = { ...images };
      for (const p of payload.passes.slice(0, shown)) {
        if (out[p.id]) continue;
        if (!p.qrDataUrl) continue;
        try {
          out[p.id] = await generateSingleInvitationPng(
            templateFor(p),
            toPassPayload(p, {
              guestName: `${payload.guest.firstName} ${payload.guest.lastName}`.trim(),
              eventName: event.name,
              startAt: event.startAt,
              venueName: event.venueName,
            })
          );
        } catch {
          // keep the plain QR card
        }
        if (cancelled) return;
        setImages({ ...out });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload, event, templateFor, shown]);

  const fieldErrors = useMemo(() => {
    const e: Record<string, string> = {};
    if (!lookup && !form.firstName.trim()) e.firstName = L('სახელი სავალდებულოა', 'First name is required');
    if (!lookup && !form.lastName.trim()) e.lastName = L('გვარი სავალდებულოა', 'Last name is required');
    const digits = form.phone.replace(/\D/g, '');
    if (digits.length < 9 || (form.phone.trim().startsWith('+995') && digits.length !== 12)) {
      e.phone = L('შეიყვანეთ სწორი ნომერი, მაგ. +995 599 12 34 56', 'Enter a valid number, e.g. +995 599 12 34 56');
    }
    if (!lookup && form.quantity < 1) e.quantity = L('აირჩიეთ რაოდენობა', 'Select a quantity');
    return e;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, lookup, lang]);

  const startVerification = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await call<any>(`${token}/start`, {
        method: 'POST',
        body: JSON.stringify(
          lookup
            ? { phone: form.phone, lookup: true, website: form.website }
            : { firstName: form.firstName, lastName: form.lastName, phone: form.phone, quantity: form.quantity, website: form.website }
        ),
      });
      if (res.step === 'done') {
        localStorage.setItem(storageKey, res.sessionToken);
        if (res.result?.alreadyRegistered) {
          setNotice(L('ამ ღონისძიებაზე უკვე გაქვთ მოსაწვევი. აქ არის თქვენი არსებული მოსაწვევები.', 'You already have an invitation for this event. Here are your existing passes.'));
        } else if (res.result?.preassigned) {
          setNotice(L('ორგანიზატორმა თქვენთვის მოსაწვევები უკვე მოამზადა.', 'The organizer has already prepared invitations for you.'));
        } else {
          setNotice(L('მოსაწვევები წარმატებით შეიქმნა.', 'Your invitations have been created.'));
        }
        await loadPasses(res.sessionToken);
        return;
      }
      setVerification({ id: res.verificationId, phoneMasked: res.phoneMasked, devCode: res.devCode, testMode: res.testMode });
      setCode('');
      setResendIn(30);
      setStep('verify');
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(fieldErrors).length > 0) return;
    await startVerification();
  };

  const submitCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!verification || code.length !== 6) return;
    setError('');
    setBusy(true);
    try {
      const res = await call<{ sessionToken: string; result: { alreadyRegistered: boolean; preassigned: boolean; created: number } }>(
        `${token}/verify`,
        { method: 'POST', body: JSON.stringify({ verificationId: verification.id, code }) }
      );
      localStorage.setItem(storageKey, res.sessionToken);
      if (res.result.alreadyRegistered) {
        setNotice(L('ამ ღონისძიებაზე უკვე გაქვთ მოსაწვევი. აქ არის თქვენი არსებული მოსაწვევები.', 'You already have an invitation for this event. Here are your existing passes.'));
      } else if (res.result.preassigned) {
        setNotice(L('ორგანიზატორმა თქვენთვის მოსაწვევები უკვე მოამზადა.', 'The organizer has already prepared invitations for you.'));
      } else {
        setNotice(L('მოსაწვევები წარმატებით შეიქმნა.', 'Your invitations have been created.'));
      }
      await loadPasses(res.sessionToken);
    } catch (err) {
      setError(errText(err));
      setCode('');
      codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (code.length === 6 && step === 'verify' && !busy) submitCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const signOut = () => {
    localStorage.removeItem(storageKey);
    setPayload(null);
    setImages({});
    setNotice('');
    setStep('form');
  };

  const downloadPng = (p: GuestPass) => {
    const url = images[p.id] || p.qrDataUrl;
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `invitation-${String(p.number).padStart(3, '0')}.png`;
    a.click();
  };

  const saveAll = async (format: 'zip' | 'png') => {
    if (!payload || !event || saving) return;
    const items = payload.passes
      .filter((p) => p.qrDataUrl && p.status !== 'revoked' && p.status !== 'expired')
      .map((p) => ({
        pass: {
          id: p.id, ticket_number: p.ticketNumber, guest_name: `${payload.guest.firstName} ${payload.guest.lastName}`.trim(),
          event_name: event.name, start_at: event.startAt, venue_name: event.venueName,
          template_id: p.templateId || payload.defaultTemplateId, batch_index: p.number, allowed_admissions: 1,
        },
        qrDataUrl: String(p.qrDataUrl),
      }));
    if (!items.length) return;
    const controller = new AbortController();
    saveAbort.current = controller;
    setSaving({ done: 0, total: items.length });
    try {
      const n = await saveTickets(items, {
        format, templates: payload.templates, fallbackTemplateId: payload.defaultTemplateId, label: 'invitations',
        onProgress: (done, total) => setSaving({ done, total }), signal: controller.signal, askTap: gallery.request,
      });
      setNotice(L(`შენახულია ${n} მოსაწვევი.`, `${n} invitations saved.`));
    } catch (e) {
      if (!controller.signal.aborted && (e as Error)?.name !== 'AbortError') setError(errText(e));
    } finally {
      saveAbort.current = null;
      setSaving(null);
    }
  };
  const stopSaving = () => {
    saveAbort.current?.abort();
    gallery.cancel();
  };

  const downloadPdf = async () => {
    if (!payload) return;
    const valid = payload.passes.filter((p) => images[p.id]);
    if (valid.length === 0) return;
    setDownloading(true);
    try {
      const first = templateFor(valid[0]);
      const pdf = new jsPDF({ orientation: first.width > first.height ? 'landscape' : 'portrait', unit: 'px', format: [first.width, first.height] });
      valid.forEach((p, i) => {
        const tpl = templateFor(p);
        if (i > 0) pdf.addPage([tpl.width, tpl.height], tpl.width > tpl.height ? 'landscape' : 'portrait');
        pdf.addImage(images[p.id], 'PNG', 0, 0, tpl.width, tpl.height);
      });
      pdf.save('invitations.pdf');
    } finally {
      setDownloading(false);
    }
  };

  // ------------------------------------------------------------------ render

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-stone-50 text-stone-500">
        <LoaderCircle className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  if (notFound || !event) {
    return (
      <div className="grid min-h-screen place-items-center bg-stone-50 px-6 text-center">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-stone-400">EventFlow</p>
          <h1 className="mt-3 text-2xl font-bold text-stone-900">{L('ლინკი არ მოიძებნა', 'Link not found')}</h1>
          <p className="mt-2 max-w-sm text-sm text-stone-500">{L('ეს სარეგისტრაციო ლინკი აღარ მოქმედებს. დაუკავშირდით ორგანიზატორს.', 'This registration link is no longer active. Please contact the organizer.')}</p>
        </div>
      </div>
    );
  }

  const closedReason: Record<Availability, string> = {
    open: '',
    paused: L('ახალი რეგისტრაცია დროებით შეჩერებულია.', 'New registrations are paused for now.'),
    closed: L('რეგისტრაცია დახურულია.', 'Registration is closed.'),
    full: L('რეგისტრაცია დასრულდა. ყველა მოსაწვევი გაცემულია.', 'Registration is now closed. All available invitations have been claimed.'),
    not_started: L('რეგისტრაცია ჯერ არ დაწყებულა.', 'Registration has not opened yet.'),
    ended: L('რეგისტრაციის ვადა ამოიწურა.', 'The registration deadline has passed.'),
    disabled: L('რეგისტრაცია გამორთულია.', 'Registration is disabled.'),
  };
  const isOpen = event.availability === 'open';
  const maxChoice = Math.max(1, Math.min(event.maxPerPhone, event.available || event.maxPerPhone));
  const showErr = (k: string) => touched && fieldErrors[k];

  const inputCls = (bad: boolean) =>
    `w-full rounded-xl border bg-white px-4 py-3.5 text-[15px] text-stone-900 outline-none transition placeholder:text-stone-400 focus:ring-4 ${
      bad ? 'border-rose-300 focus:border-rose-400 focus:ring-rose-500/10' : 'border-stone-200 focus:border-stone-900 focus:ring-stone-900/5'
    }`;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      {/* Event header: the 1800×600 cover is shown whole (3:1, nothing cut off, no dark overlay);
          the title sits under it so it never covers the artwork. */}
      <header className="relative">
        <div className="relative mx-auto w-full max-w-5xl sm:px-5 sm:pt-5">
          <div className="relative aspect-[3/1] w-full overflow-hidden bg-stone-200 sm:rounded-3xl sm:shadow-sm">
            {event.coverImageUrl && <img src={event.coverImageUrl} alt={event.name} className="h-full w-full object-cover" />}
          </div>
          <button
            type="button"
            onClick={() => setLang(lang === 'ka' ? 'en' : 'ka')}
            className="absolute right-3 top-3 rounded-full bg-black/45 px-3 py-1.5 text-xs font-bold text-white backdrop-blur hover:bg-black/60 sm:right-8 sm:top-8"
          >
            {lang === 'ka' ? 'EN' : 'ქარ'}
          </button>
        </div>
        <div className="mx-auto max-w-xl px-5 pt-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-stone-400">{L('პირადი მოსაწვევი', 'Private event')}</p>
          <h1 className="mt-1.5 text-2xl font-bold leading-tight tracking-tight text-stone-900 sm:text-3xl">{event.name}</h1>
        </div>
        <div className="mx-auto flex max-w-xl flex-col gap-2 px-5 pt-3 text-sm text-stone-600 sm:flex-row sm:gap-6">
          <span className="inline-flex items-center gap-2"><CalendarDays className="h-4 w-4 text-stone-400" />{formatDate(event.startAt, lang)}</span>
          {(event.venueName || event.location) && (
            <span className="inline-flex items-center gap-2"><MapPin className="h-4 w-4 text-stone-400" />{[event.venueName, event.location].filter(Boolean).join(', ')}</span>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-xl px-5 pb-16 pt-6">
        {/* STEP 1 — details */}
        {step === 'form' && (
          <section className="rounded-3xl border border-stone-200 bg-white p-6 shadow-[0_1px_0_rgba(0,0,0,0.02)] sm:p-8">
            {!isOpen && (
              <div className="mb-6 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {event.personal && event.claimed ? L('ეს პერსონალური ლინკი უკვე გამოყენებულია.', 'This personal link has already been used.') : closedReason[event.availability]}
                <span className="block text-amber-800/80">{L('თუ უკვე დარეგისტრირდით, შეიყვანეთ ნომერი და ნახეთ თქვენი მოსაწვევები.', 'Already registered? Enter your number to see your invitations.')}</span>
              </div>
            )}
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-stone-400">
              {lookup ? L('ჩემი მოსაწვევები', 'My invitations') : L('რეგისტრაცია', 'Public invitation registration')}
            </p>
            <h2 className="mt-1.5 text-2xl font-bold tracking-tight">
              {lookup ? L('იპოვეთ თქვენი მოსაწვევები', 'Find your invitations') : L('მიიღეთ მოსაწვევი', 'Get your invitation')}
            </h2>
            <p className="mt-1 text-sm text-stone-500">
              {lookup
                ? L('შეიყვანეთ რეგისტრაციისას მითითებული ნომერი.', 'Enter the number you registered with.')
                : L('შეავსეთ ველები და მიიღეთ პირადი QR მოსაწვევები.', 'Complete the details below to receive your access pass.')}
            </p>

            <form onSubmit={submitForm} noValidate className="mt-6 space-y-4">
              {/* honeypot */}
              <input type="text" name="website" tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} className="hidden" aria-hidden="true" />
              {!lookup && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-stone-600">{L('სახელი', 'First name')} *</span>
                    <input autoComplete="given-name" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} className={inputCls(Boolean(showErr('firstName')))} />
                    {showErr('firstName') && <span className="mt-1 block text-xs text-rose-600">{fieldErrors.firstName}</span>}
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-stone-600">{L('გვარი', 'Last name')} *</span>
                    <input autoComplete="family-name" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} className={inputCls(Boolean(showErr('lastName')))} />
                    {showErr('lastName') && <span className="mt-1 block text-xs text-rose-600">{fieldErrors.lastName}</span>}
                  </label>
                </div>
              )}
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-stone-600">{L('ტელეფონის ნომერი', 'Phone number')} *</span>
                <input type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inputCls(Boolean(showErr('phone')))} />
                {showErr('phone') ? (
                  <span className="mt-1 block text-xs text-rose-600">{fieldErrors.phone}</span>
                ) : (
                  <span className="mt-1 block text-xs text-stone-400">{L('უცხოური ნომრისთვის მიუთითეთ ქვეყნის კოდი.', 'For non-Georgian numbers, include the country code.')}</span>
                )}
              </label>
              {!lookup && event.personal && (
                <div className="rounded-2xl bg-stone-900 px-4 py-4 text-white">
                  <span className="block text-[11px] font-bold uppercase tracking-[0.18em] text-white/60">{L('თქვენთვის მომზადებულია', 'Prepared for you')}</span>
                  <span className="mt-1 block text-2xl font-bold tabular-nums">{event.fixedQuantity} {L('მოსაწვევი', 'invitations')}</span>
                  <span className="mt-0.5 block text-xs text-white/70">{L('შეიყვანეთ მონაცემები და ყველა მოსაწვევი მაშინვე შეიქმნება.', 'Enter your details and all invitations are created at once.')}</span>
                </div>
              )}
              {!lookup && !event.personal && (
                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-stone-600">{L('მოსაწვევების რაოდენობა', 'Number of invitations')} *</span>
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                    {Array.from({ length: maxChoice }, (_, i) => i + 1).map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setForm({ ...form, quantity: n })}
                        aria-pressed={form.quantity === n}
                        className={`h-12 rounded-xl border text-base font-bold tabular-nums transition ${
                          form.quantity === n ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-200 bg-white text-stone-700 hover:border-stone-400'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  {showErr('quantity') && <span className="mt-1 block text-xs text-rose-600">{fieldErrors.quantity}</span>}
                </div>
              )}

              {error && <div role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

              <button type="submit" disabled={busy} className="flex h-13 w-full items-center justify-center gap-2 rounded-xl bg-stone-900 text-sm font-bold uppercase tracking-[0.14em] text-white transition hover:bg-stone-800 disabled:opacity-60">
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Ticket className="h-4 w-4" />}
                {lookup ? L('მოსაწვევების ნახვა', 'Show my invitations') : L('მოსაწვევის მიღება', 'Generate my invitation')}
              </button>
              {event.smsRequired && (
                <p className="flex items-center justify-center gap-1.5 text-xs text-stone-400">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {L('ნომერს დავადასტურებთ SMS კოდით', 'We will confirm your number with an SMS code')}
                </p>
              )}
              {isOpen && (
                <>
                  <div className="flex items-center gap-3 pt-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-stone-400">
                    <span className="h-px flex-1 bg-stone-200" />
                    {L('ან', 'or')}
                    <span className="h-px flex-1 bg-stone-200" />
                  </div>
                  <button
                    type="button"
                    onClick={() => { setLookup(!lookup); setError(''); setTouched(false); }}
                    className="flex w-full items-center gap-4 rounded-2xl border-2 border-stone-900 bg-stone-50 px-4 py-4 text-left transition hover:bg-stone-100"
                  >
                    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-stone-900 text-white">
                      {lookup ? <ArrowLeft className="h-5 w-5" /> : <QrCode className="h-6 w-6" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-bold text-stone-900">
                        {lookup ? L('ახალი რეგისტრაცია', 'New registration') : L('უკვე გაქვთ მოსაწვევი?', 'Already have an invitation?')}
                      </span>
                      <span className="mt-0.5 block text-xs leading-snug text-stone-500">
                        {lookup
                          ? L('დაბრუნდით და მიიღეთ ახალი მოსაწვევი', 'Go back and get a new invitation')
                          : L('ნახეთ და გადმოწერეთ თქვენი მოსაწვევები — საკმარისია ტელეფონის ნომერი', 'See and download your invitations — your phone number is enough')}
                      </span>
                    </span>
                  </button>
                </>
              )}
            </form>
          </section>
        )}

        {/* STEP 2 — OTP */}
        {step === 'verify' && verification && (
          <section className="rounded-3xl border border-stone-200 bg-white p-6 sm:p-8">
            <button type="button" onClick={() => { setStep('form'); setError(''); }} className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-900">
              <ArrowLeft className="h-3.5 w-3.5" />{L('უკან', 'Back')}
            </button>
            <h2 className="text-2xl font-bold tracking-tight">{L('დაადასტურეთ ნომერი', 'Verify your phone')}</h2>
            <p className="mt-1 text-sm text-stone-500">
              {L(`6-ნიშნა კოდი გამოიგზავნა ნომერზე ${verification.phoneMasked}`, `We sent a 6-digit code to ${verification.phoneMasked}`)}
            </p>
            {verification.testMode && (
              <div className="mt-4 rounded-xl border border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                {L('სატესტო რეჟიმი: SMS პროვაიდერი ჯერ არ არის დაკავშირებული.', 'Test mode: no SMS provider is connected yet.')}
                {verification.devCode && <span className="mt-1 block font-mono text-base font-bold tracking-[0.3em]">{verification.devCode}</span>}
              </div>
            )}
            <form onSubmit={submitCode} className="mt-6 space-y-4">
              <input
                ref={codeRef}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label={L('დადასტურების კოდი', 'Verification code')}
                placeholder="••••••"
                className="w-full rounded-xl border border-stone-200 bg-white px-4 py-4 text-center font-mono text-3xl font-bold tracking-[0.5em] outline-none focus:border-stone-900 focus:ring-4 focus:ring-stone-900/5"
              />
              {error && <div role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
              <button type="submit" disabled={busy || code.length !== 6} className="flex h-13 w-full items-center justify-center gap-2 rounded-xl bg-stone-900 text-sm font-bold uppercase tracking-[0.14em] text-white hover:bg-stone-800 disabled:opacity-50">
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {L('დადასტურება', 'Verify')}
              </button>
              <button type="button" disabled={resendIn > 0 || busy} onClick={startVerification} className="block w-full text-center text-xs font-semibold text-stone-500 disabled:text-stone-300">
                {resendIn > 0 ? L(`ახალი კოდი ${resendIn} წამში`, `Resend code in ${resendIn}s`) : L('კოდის თავიდან გაგზავნა', 'Resend code')}
              </button>
            </form>
          </section>
        )}

        {/* STEP 3 — invitations */}
        {step === 'passes' && payload && (
          <section>
            {notice && <div className="mb-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</div>}
            <div className="mb-4 flex items-end justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-stone-400">{L('თქვენი მოსაწვევები', 'Your invitations')}</p>
                <h2 className="mt-1 text-2xl font-bold tracking-tight">{payload.guest.firstName} {payload.guest.lastName}</h2>
                <p className="text-sm text-stone-500">
                  {payload.passes.filter((p) => p.status === 'active').length} {L('მოქმედი', 'active')} · {payload.guest.phoneMasked}
                </p>
              </div>
              <button type="button" onClick={signOut} className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-white">
                <LogOut className="h-3.5 w-3.5" />{L('გასვლა', 'Sign out')}
              </button>
            </div>

            {payload.passes.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
                {L('ამ ეტაპზე მოქმედი მოსაწვევი არ გაქვთ.', 'You have no invitations at the moment.')}
              </div>
            ) : (
              <>
                {payload.passes.length > 1 && (
                  <div className="mb-4 grid gap-2">
                    {saving ? (
                      <div className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-sm ring-1 ring-stone-200">
                        <div className="min-w-0 flex-1">
                          <div className="flex justify-between text-xs font-semibold"><span>{L('მზადდება…', 'Preparing…')}</span><span>{Math.round((saving.done / saving.total) * 100)}%</span></div>
                          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full bg-stone-900 transition-all" style={{ width: `${(saving.done / saving.total) * 100}%` }} /></div>
                        </div>
                        <button type="button" onClick={stopSaving} className="rounded-lg border border-stone-200 px-3 py-2 text-xs font-bold text-rose-600">{L('შეჩერება', 'Stop')}</button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => saveAll('zip')} className="flex h-12 items-center justify-center gap-2 rounded-xl bg-stone-900 text-sm font-bold text-white hover:bg-stone-800">
                          <FileDown className="h-4 w-4" />{L(`ყველა — ZIP (${payload.passes.length})`, `All — ZIP (${payload.passes.length})`)}
                        </button>
                        <button type="button" onClick={() => saveAll('png')} className="flex h-12 items-center justify-center gap-2 rounded-xl border-2 border-stone-900 text-sm font-bold text-stone-900 hover:bg-stone-100">
                          <Download className="h-4 w-4" />{L('PNG — გალერეაში', 'PNG — to gallery')}
                        </button>
                      </div>
                    )}
                    {payload.passes.length <= 30 && payload.passes.some((p) => images[p.id]) && !saving && (
                      <button type="button" onClick={downloadPdf} disabled={downloading} className="text-xs font-semibold text-stone-500 underline disabled:opacity-60">
                        {L('ან ყველა ერთ PDF-ად', 'or all in one PDF')}
                      </button>
                    )}
                  </div>
                )}
                <div className="space-y-5">
                  {payload.passes.slice(0, shown).map((p) => {
                    const blocked = p.status === 'revoked' || p.status === 'expired';
                    return (
                      <article key={p.id} className="overflow-hidden rounded-3xl border border-stone-200 bg-white">
                        <div className="flex items-center justify-between px-5 py-3">
                          <span className="font-mono text-xs font-bold tracking-[0.15em] text-stone-500">INVITE #{String(p.number).padStart(3, '0')}</span>
                          <StatusPill status={p.status} lang={lang} />
                        </div>
                        {blocked ? (
                          <div className="border-t border-stone-100 bg-stone-50 px-5 py-10 text-center text-sm text-stone-500">
                            {p.status === 'revoked'
                              ? L('ეს მოსაწვევი ორგანიზატორმა გააუქმა.', 'This invitation has been cancelled by the organizer.')
                              : L('ამ მოსაწვევის ვადა ამოიწურა.', 'This invitation has expired.')}
                          </div>
                        ) : (
                          <div className={`relative border-t border-stone-100 bg-stone-100 ${p.status === 'used' ? 'opacity-50 grayscale' : ''}`}>
                            {images[p.id] ? (
                              <img src={images[p.id]} alt={`Invitation ${p.number}`} className="mx-auto w-full" />
                            ) : p.qrDataUrl ? (
                              <img src={p.qrDataUrl} alt="QR" className="mx-auto w-64 p-6" />
                            ) : null}
                          </div>
                        )}
                        {!blocked && (
                          <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-stone-500">
                            <span className="font-mono">{p.ticketNumber}</span>
                            <button type="button" onClick={() => downloadPng(p)} className="inline-flex items-center gap-1.5 font-semibold text-stone-800 hover:underline">
                              <Download className="h-3.5 w-3.5" />PNG
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
                {payload.passes.length > shown && (
                  <button type="button" onClick={() => setShown((n) => n + 20)} className="mt-5 flex h-12 w-full items-center justify-center rounded-xl border border-stone-300 bg-white text-sm font-bold text-stone-800 hover:bg-stone-100">
                    {L(`მეტის ჩვენება (${shown} / ${payload.passes.length})`, `Show more (${shown} / ${payload.passes.length})`)}
                  </button>
                )}
                {gallery.modal}
                <p className="mt-6 text-center text-xs text-stone-400">
                  {L('თითო QR კოდი შესასვლელში მხოლოდ ერთხელ მუშაობს. არ გაუზიაროთ უცნობებს.', 'Each QR code works once at the entrance. Do not share it with strangers.')}
                </p>
              </>
            )}
          </section>
        )}
      </main>
    </div>
  );
};

const StatusPill: React.FC<{ status: GuestPass['status']; lang: Lang }> = ({ status, lang }) => {
  const map = {
    active: { ka: 'მოქმედი', en: 'Active', cls: 'bg-emerald-50 text-emerald-700' },
    used: { ka: 'გამოყენებული', en: 'Used', cls: 'bg-stone-100 text-stone-600' },
    revoked: { ka: 'გაუქმებული', en: 'Cancelled', cls: 'bg-rose-50 text-rose-700' },
    expired: { ka: 'ვადაგასული', en: 'Expired', cls: 'bg-amber-50 text-amber-700' },
  }[status];
  return <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${map.cls}`}>{map[lang]}</span>;
};
