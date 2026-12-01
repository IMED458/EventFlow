import React, { useEffect, useState } from 'react';
import { Download, LoaderCircle, Mail, MessageCircle, Send, Share2, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { InvitationTemplate } from '../lib/invitationRenderer';
import { renderPassPng } from '../lib/inviteDesign';

/**
 * Share one ticket as its designed image.
 * Phones: the system share sheet opens with the image attached, so WhatsApp,
 * Instagram, Messenger, Telegram, Viber, Mail… all receive the picture.
 * Computers (no file sharing): the image is downloaded and the app/mail opens
 * with a short message, so the picture can be attached there.
 */
export const ShareTicketModal: React.FC<{
  pass: Record<string, any> | null;
  templates: InvitationTemplate[];
  fallbackTemplateId: string | null;
  onClose: () => void;
}> = ({ pass, templates, fallbackTemplateId, onClose }) => {
  const { selectedEventId, apiFetch, lang, showToast } = useApp();
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  const [png, setPng] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pass) return;
    let alive = true;
    setPng('');
    setFile(null);
    setError('');
    (async () => {
      try {
        const res = await apiFetch<{ items: Array<{ pass: Record<string, any>; qrDataUrl: string }> }>(`/events/${selectedEventId}/passes/bulk-qr`, {
          method: 'POST',
          body: JSON.stringify({ passIds: [pass.id] }),
        });
        if (!res.items[0]) throw new Error(L('ბილეთი არააქტიურია', 'Ticket is not active'));
        const dataUrl = await renderPassPng(res.items[0], templates, fallbackTemplateId);
        const blob = await (await fetch(dataUrl)).blob();
        if (!alive) return;
        setPng(dataUrl);
        setFile(new File([blob], `${pass.ticket_number}.png`, { type: 'image/png' }));
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : 'Error');
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pass?.id]);

  if (!pass) return null;

  const title = pass.event_name || 'EventFlow';
  const text = L(`თქვენი ბილეთი — ${title}. ბილეთის ნომერი: ${pass.ticket_number}. შესასვლელში აჩვენეთ QR კოდი.`, `Your ticket — ${title}. Ticket no. ${pass.ticket_number}. Show the QR code at the entrance.`);
  const canShareFile = Boolean(file && typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] }));

  const download = () => {
    if (!png) return;
    const a = document.createElement('a');
    a.href = png;
    a.download = `${pass.ticket_number}.png`;
    a.click();
  };

  const nativeShare = async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title, text });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') showToast(L('გაზიარება ვერ მოხერხდა', 'Sharing failed'), 'error');
    }
  };

  /** App button: on phones → share sheet with the image; on computers → download + open the app. */
  const shareTo = async (app: 'whatsapp' | 'instagram' | 'messenger' | 'telegram' | 'viber' | 'email') => {
    if (canShareFile) return nativeShare();
    download();
    const enc = encodeURIComponent;
    const urls: Record<string, string> = {
      whatsapp: `https://wa.me/?text=${enc(text)}`,
      telegram: `https://t.me/share/url?url=${enc(' ')}&text=${enc(text)}`,
      viber: `viber://forward?text=${enc(text)}`,
      email: `mailto:?subject=${enc(title)}&body=${enc(text + '\n\n' + L('ბილეთის სურათი მიამაგრეთ ამ წერილს.', 'Attach the ticket image to this e-mail.'))}`,
      messenger: 'https://www.messenger.com/',
      instagram: 'https://www.instagram.com/direct/inbox/',
    };
    window.open(urls[app], '_blank');
    showToast(L('სურათი გადმოიწერა — მიამაგრეთ გახსნილ აპში', 'Image downloaded — attach it in the app that opened'), 'info');
  };

  const apps: Array<{ id: Parameters<typeof shareTo>[0]; label: string; color: string; icon: React.ReactNode }> = [
    { id: 'whatsapp', label: 'WhatsApp', color: 'bg-[#25D366]', icon: <MessageCircle className="h-5 w-5" /> },
    { id: 'instagram', label: 'Instagram', color: 'bg-gradient-to-br from-[#F58529] via-[#DD2A7B] to-[#8134AF]', icon: <span className="text-base font-black">IG</span> },
    { id: 'messenger', label: 'Messenger', color: 'bg-gradient-to-br from-[#00B2FF] to-[#A033FF]', icon: <MessageCircle className="h-5 w-5" /> },
    { id: 'telegram', label: 'Telegram', color: 'bg-[#229ED9]', icon: <Send className="h-5 w-5" /> },
    { id: 'viber', label: 'Viber', color: 'bg-[#7360F2]', icon: <MessageCircle className="h-5 w-5" /> },
    { id: 'email', label: L('ელ. ფოსტა', 'E-mail'), color: 'bg-slate-700', icon: <Mail className="h-5 w-5" /> },
  ];

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl dark:bg-slate-900 sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold">{L('ბილეთის გაზიარება', 'Share ticket')}</h3>
            <p className="font-mono text-xs text-slate-500">{pass.ticket_number}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="icon-button h-9 w-9 border-0"><X className="h-5 w-5" /></button>
        </div>

        <div className="grid min-h-40 place-items-center overflow-hidden rounded-xl bg-slate-100 dark:bg-slate-800">
          {png ? <img src={png} alt={pass.ticket_number} className="max-h-72 w-auto" /> : error ? <p className="p-6 text-sm text-red-600">{error}</p> : <LoaderCircle className="h-6 w-6 animate-spin text-slate-400" />}
        </div>

        <div className="mt-4 grid grid-cols-3 gap-3">
          {apps.map((a) => (
            <button key={a.id} type="button" disabled={!png} onClick={() => shareTo(a.id)} className="flex flex-col items-center gap-1.5 disabled:opacity-40">
              <span className={`grid h-12 w-12 place-items-center rounded-2xl text-white shadow-sm ${a.color}`}>{a.icon}</span>
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">{a.label}</span>
            </button>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          {canShareFile && (
            <button type="button" onClick={nativeShare} className="btn-primary col-span-2">
              <Share2 className="h-4 w-4" />
              {L('გაზიარება…', 'Share…')}
            </button>
          )}
          <button type="button" disabled={!png} onClick={download} className="btn-secondary col-span-2">
            <Download className="h-4 w-4" />
            {L('სურათის გადმოწერა (PNG)', 'Download image (PNG)')}
          </button>
        </div>
        <p className="mt-3 text-[11px] leading-snug text-slate-500">
          {canShareFile
            ? L('აპის ღილაკზე დაჭერით გაიხსნება გაზიარების ფანჯარა სურათით — იქ აირჩიეთ აპი და ადრესატი.', 'Tapping an app opens the share sheet with the image — pick the app and the person there.')
            : L('კომპიუტერზე სურათი გადმოიწერება და აპი გაიხსნება — სურათი იქ მიამაგრეთ.', 'On a computer the image downloads and the app opens — attach the image there.')}
        </p>
      </div>
    </div>
  );
};
