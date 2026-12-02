import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  ImageUp,
  Minus,
  Plus,
  QrCode,
  RotateCcw,
  Search,
  ShieldAlert,
  UserCheck,
  XCircle,
  Settings2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';

function playTone(type: 'success' | 'error') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = type === 'success' ? 880 : 240;
    osc.type = type === 'success' ? 'sine' : 'sawtooth';
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + (type === 'success' ? 0.14 : 0.25));
  } catch {
    // ignore audio restrictions
  }
}

/** Full-size verdict over the camera: green = entry confirmed, red = refused. */
const ScanFlash: React.FC<{
  flash: Record<string, any> | null;
  lang: string;
  onReentry: (passId: string) => void;
  onClose: () => void;
}> = ({ flash, lang, onReentry, onClose }) => {
  if (!flash) return null;
  const L = (ka: string, en: string) => (lang === 'ka' ? ka : en);
  if (flash.status === 'CHECKING') {
    return (
      <div className="absolute inset-0 grid place-items-center bg-black/35">
        <div className="h-14 w-14 animate-spin rounded-full border-4 border-white/30 border-t-white" />
      </div>
    );
  }
  const ok = Boolean(flash.admitted);
  const title = ok
    ? L('შესვლა დადასტურებულია', 'Entry confirmed')
    : flash.status === 'ALREADY_USED'
      ? L('უკვე გამოყენებულია', 'Already used')
      : flash.status === 'REVOKED'
        ? L('გაუქმებულია', 'Cancelled')
        : flash.status === 'WRONG_ZONE' || flash.status === 'WRONG_GATE'
          ? L('აქ შესვლა არ შეიძლება', 'Not allowed here')
          : flash.status === 'EXPIRED'
            ? L('ვადაგასულია', 'Expired')
            : flash.status === 'NETWORK'
              ? L('კავშირი არ არის', 'No connection')
              : flash.status === 'ERROR'
                ? L('შეცდომა', 'Error')
                : L('არავალიდური კოდი', 'Invalid code');
  // when a used ticket was used: door staff can tell "just now, this guest" from "an hour ago, a copy"
  const usedAt = flash.status === 'ALREADY_USED' && flash.pass?.lastEntryAt ? new Date(flash.pass.lastEntryAt) : null;
  const ago = usedAt ? Math.max(0, Math.round((Date.now() - usedAt.getTime()) / 60000)) : 0;
  const network = flash.status === 'NETWORK';
  return (
    <button
      type="button"
      onClick={onClose}
      className={`absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white ${ok ? 'bg-emerald-600/95' : network ? 'bg-amber-600/95' : 'bg-red-600/95'}`}
    >
      {ok ? <CheckCircle2 className="h-24 w-24" strokeWidth={2.2} /> : <XCircle className="h-24 w-24" strokeWidth={2.2} />}
      <span className="text-3xl font-black leading-tight sm:text-4xl">{title}</span>
      {flash.pass?.guestName && <span className="text-xl font-bold">{flash.pass.guestName}</span>}
      {flash.pass && (
        <span className="text-sm font-semibold opacity-90">
          {flash.pass.categoryName} · {flash.pass.ticketNumber}
          {flash.pass.allowedAdmissions > 1 ? ` · ${flash.pass.usedAdmissions}/${flash.pass.allowedAdmissions}` : ''}
        </span>
      )}
      {usedAt && (
        <span className="rounded-xl bg-black/25 px-4 py-2 text-base font-bold">
          {L('შევიდა', 'Entered')} {usedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
          {' · '}
          {ago < 1 ? L('ახლახან', 'just now') : L(`${ago} წუთის წინ`, `${ago} min ago`)}
        </span>
      )}
      {!ok && <span className="max-w-xs text-sm opacity-90">{lang === 'ka' ? flash.messageKa : flash.messageEn}</span>}
      {flash.event?.name && <span className="text-xs opacity-80">{flash.event.name}</span>}
      {!ok && flash.canReenter && flash.pass?.id && (
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            onReentry(flash.pass.id);
          }}
          className="mt-2 rounded-xl bg-white px-5 py-3 text-sm font-bold text-red-700"
        >
          {L('ხელახალი შესვლის დაშვება', 'Allow re-entry')}
        </span>
      )}
    </button>
  );
};

export const DoorCheckinPage: React.FC = () => {
  const {
    user,
    selectedEventId,
    setSelectedEventId,
    events,
    selectedEvent,
    gates,
    zones,
    liveStats,
    online,
    apiFetch,
    can,
    t,
    lang,
    showToast,
    refreshEventContext,
  } = useApp();

  const isVipOnlyRole = user?.orgRoleCode === 'vip_staff';
  const [activeTab, setActiveTab] = useState<'qr' | 'guest'>('qr');
  const [selectedGateId, setSelectedGateId] = useState<string>('');
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [isZoneCheckpoint, setIsZoneCheckpoint] = useState<boolean>(isVipOnlyRole);
  const [zoneDirection, setZoneDirection] = useState<'entry' | 'exit'>('entry');
  const [autoAdmit, setAutoAdmit] = useState<boolean>(false);

  // QR Scanner states
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [admitting, setAdmitting] = useState(false);
  const [scanResult, setScanResult] = useState<Record<string, any> | null>(null);
  const [peopleCount, setPeopleCount] = useState(1);
  const [confirmedBanner, setConfirmedBanner] = useState<string>('');
  const [currentIdempKey, setCurrentIdempKey] = useState<string>('');

  // Guest list search states
  const [guestQuery, setGuestQuery] = useState('');
  const [guestResults, setGuestResults] = useState<Array<Record<string, any>>>([]);
  const [selectedGuest, setSelectedGuest] = useState<Record<string, any> | null>(null);
  const [guestPeopleCount, setGuestPeopleCount] = useState(1);
  const [recentAdmissions, setRecentAdmissions] = useState<Array<Record<string, any>>>([]);
  // Entries counted on this device since the last stats refresh (saves Firestore reads at busy doors).
  const [localAdmitted, setLocalAdmitted] = useState(0);
  useEffect(() => setLocalAdmitted(0), [liveStats]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScannedCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  const lastDecodeRef = useRef(0);
  const resultRef = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    setSelectedGateId('');
    setSelectedZoneId('');
  }, [selectedEventId]);

  useEffect(() => {
    if (gates.length > 0 && !selectedGateId) {
      if (isVipOnlyRole) {
        const vipGate = gates.find((g) => {
          const z = zones.find((zn) => zn.id === g.zone_id);
          return z?.is_restricted === 1;
        });
        setSelectedGateId(String((vipGate || gates[0]).id));
      } else {
        const mainGate = gates.find((g) => {
          const z = zones.find((zn) => zn.id === g.zone_id);
          return !g.zone_id || z?.is_restricted !== 1;
        });
        setSelectedGateId(String((mainGate || gates[0]).id));
      }
    }
    if (zones.length > 0 && !selectedZoneId) {
      const restricted = zones.find((z) => z.is_restricted === 1);
      setSelectedZoneId(String((isVipOnlyRole && restricted ? restricted.id : zones[0].id)));
    }
    if (selectedEvent) {
      setAutoAdmit(selectedEvent.auto_admit_on_scan === 1);
    }
  }, [gates, zones, selectedEvent, selectedGateId, selectedZoneId, isVipOnlyRole]);

  const loadRecentLogs = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      const res = await apiFetch<{ admissions: Array<Record<string, any>> }>(
        `/events/${selectedEventId}/checkin/logs?recent=8`
      );
      setRecentAdmissions(res.admissions.slice(0, 8));
    } catch {
      // ignore
    }
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    loadRecentLogs();
  }, [loadRecentLogs]);

  // Recent-entries list: refresh at most every 15 s while scanning fast.
  const logsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadRecentLogsSoon = useCallback(() => {
    if (logsTimer.current) return;
    logsTimer.current = setTimeout(() => {
      logsTimer.current = null;
      loadRecentLogs();
    }, 15_000);
  }, [loadRecentLogs]);
  useEffect(() => () => {
    if (logsTimer.current) clearTimeout(logsTimer.current);
  }, []);

  // Guest search debounced
  useEffect(() => {
    if (activeTab !== 'guest' || !selectedEventId) return;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ guests: Array<Record<string, any>> }>(
          `/events/${selectedEventId}/guests?q=${encodeURIComponent(guestQuery.trim())}&pageSize=30`
        );
        setGuestResults(res.guests);
      } catch {
        // ignore
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [activeTab, guestQuery, selectedEventId, apiFetch]);

  const stopCamera = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  // ── fast continuous scanner ───────────────────────────────────────────
  // One request per code: find + check + record the entry. The verdict is drawn
  // on top of the camera, the camera never stops, and the next code is read as
  // soon as the previous answer arrives.
  const busyRef = useRef(false);
  const lastCodeRef = useRef<{ code: string; at: number; hold: number }>({ code: '', at: 0, hold: 4000 });
  // scans whose answer never arrived: rescanning the same code reuses the id
  const unansweredRef = useRef(new Map<string, { id: string; at: number }>());
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flash, setFlash] = useState<Record<string, any> | null>(null);
  const [scanCount, setScanCount] = useState(0);

  const scanCode = useCallback(
    async (raw: string, opts: { reentry?: boolean; passId?: string } = {}) => {
      const code = raw.trim();
      if (!code || busyRef.current) return;
      busyRef.current = true;
      // one id per scan: if the answer is lost and the ticket is scanned again,
      // the server recognises the same entry (green, never a false "already used")
      const pending = unansweredRef.current.get(code);
      const scanId = pending && Date.now() - pending.at < 5 * 60_000 ? pending.id : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      const isNetwork = (e: unknown) => /OFFLINE|unavailable/i.test(String((e as { code?: string })?.code || '')) || /ინტერნეტ|network|fetch/i.test(String((e as Error)?.message || ''));
      setVerifying(true);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      setFlash({ status: 'CHECKING' });
      try {
        let res: Record<string, any>;
        if (opts.reentry && opts.passId) {
          await apiFetch('/checkin/admit', {
            method: 'POST',
            body: JSON.stringify({ passId: opts.passId, gateId: selectedGateId || null, method: 'qr', peopleCount: 1, isReentry: true, idempotencyKey: `re_${opts.passId}_${Date.now()}` }),
          });
          res = { ...(flash || {}), status: 'ADMITTED', admitted: true, messageKa: 'ხელახალი შესვლა დადასტურებულია', messageEn: 'Re-entry confirmed' };
        } else {
          const send = () =>
            apiFetch<Record<string, any>>('/checkin/scan', {
              method: 'POST',
              body: JSON.stringify({
                code,
                scanId,
                gateId: selectedGateId || null,
                zoneId: isZoneCheckpoint ? selectedZoneId || null : null,
                isZoneCheckpoint,
                zoneDirection,
                hintEventId: selectedEventId || null,
              }),
            });
          // the door never waits more than 10 s: after that the scanner is free again
          // (the request is resent automatically inside; a late answer is harmless)
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            res = await Promise.race([
              send(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'OFFLINE' })), 10_000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          unansweredRef.current.delete(code);
        }
        setFlash({ ...res, code });
        // the ticket may stay in front of the camera: after a verdict, the same code is ignored for a while
        lastCodeRef.current = { code, at: Date.now(), hold: res.admitted ? 20_000 : 5_000 };
        if (res.admitted) {
          playTone('success');
          navigator.vibrate?.(90);
          if (!res.zoneOnly) setLocalAdmitted((n) => n + 1);
          setScanCount((n) => n + 1);
          loadRecentLogsSoon();
        } else {
          playTone('error');
          navigator.vibrate?.([140, 70, 140]);
        }
        flashTimer.current = setTimeout(() => setFlash(null), res.admitted ? 2200 : res.canReenter ? 6000 : 3500);
      } catch (err) {
        playTone('error');
        navigator.vibrate?.([140, 70, 140]);
        const network = isNetwork(err) || /timeout/i.test(String((err as Error)?.message || ''));
        if (network && !opts.reentry) unansweredRef.current.set(code, { id: scanId, at: Date.now() });
        setFlash({
          status: network ? 'NETWORK' : 'ERROR', admitted: false, code,
          messageKa: network ? 'ინტერნეტი არ მუშაობს — ბილეთი არ შემოწმდა. სცადეთ ისევ.' : err instanceof Error ? err.message : 'შეცდომა',
          messageEn: network ? 'No connection — the ticket was not checked. Scan again.' : err instanceof Error ? err.message : 'Error',
        });
        // after an error the same ticket can be scanned again right away
        lastCodeRef.current = { code: '', at: 0, hold: 0 };
        flashTimer.current = setTimeout(() => setFlash(null), 4000);
      } finally {
        busyRef.current = false;
        setVerifying(false);
        setManualCode('');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [online, apiFetch, selectedGateId, selectedZoneId, isZoneCheckpoint, zoneDirection, selectedEventId, t, showToast, loadRecentLogsSoon]
  );
  // the camera loop always calls the latest version
  const scanCodeRef = useRef(scanCode);
  scanCodeRef.current = scanCode;

  const onDecoded = (data: string) => {
    const now = Date.now();
    // the same code still in front of the camera is ignored for a while; a new code is read at once
    if (data === lastCodeRef.current.code && now - lastCodeRef.current.at < lastCodeRef.current.hold) return;
    if (busyRef.current) return;
    lastCodeRef.current = { code: data, at: now, hold: 4000 };
    scanCodeRef.current(data);
  };

  const startCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      try {
        localStorage.setItem('ef_scanner_camera', '1');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 30);

      // Native detector (Android Chrome, newer iOS) is much faster; jsQR is the fallback.
      const Detector = (window as any).BarcodeDetector;
      let detector: any = null;
      if (Detector) {
        try {
          const formats: string[] = await Detector.getSupportedFormats?.();
          if (!formats || formats.includes('qr_code')) detector = new Detector({ formats: ['qr_code'] });
        } catch {
          detector = null;
        }
      }

      let decoding = false;
      const scanFrame = async () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        const nowTs = performance.now();
        if (!decoding && !busyRef.current && video && video.readyState >= video.HAVE_CURRENT_DATA && nowTs - lastDecodeRef.current > 90) {
          lastDecodeRef.current = nowTs;
          decoding = true;
          try {
            if (detector) {
              const codes = await detector.detect(video);
              if (codes?.[0]?.rawValue) onDecoded(codes[0].rawValue);
            } else if (canvas) {
              // decode the centre square (where the frame is), downscaled — fast on phones
              const vw = video.videoWidth;
              const vh = video.videoHeight;
              const side = Math.min(vw, vh) * 0.8;
              const sx = (vw - side) / 2;
              const sy = (vh - side) / 2;
              const target = Math.min(560, side);
              canvas.width = target;
              canvas.height = target;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, sx, sy, side, side, 0, 0, target, target);
                const img = ctx.getImageData(0, 0, target, target);
                const decoded = jsQR(img.data, target, target, { inversionAttempts: 'dontInvert' });
                if (decoded?.data) onDecoded(decoded.data);
              }
            }
          } catch {
            // a bad frame — try the next one
          } finally {
            decoding = false;
          }
        }
        if (streamRef.current) rafRef.current = requestAnimationFrame(scanFrame);
      };
      rafRef.current = requestAnimationFrame(scanFrame);
    } catch {
      setCameraError(
        lang === 'ka'
          ? 'კამერაზე წვდომა უარყოფილია ან კამერა მიუწვდომელია. შეგიძლიათ ატვირთოთ QR სურათი ან შეიყვანოთ კოდი.'
          : 'Camera permission denied or unavailable. You can upload a QR image or paste a code.'
      );
    }
  };

  // Keep the screen on while scanning, and bring the camera back if the phone
  // locked the screen or the app was in the background (iOS stops the stream).
  useEffect(() => {
    if (!cameraActive) return;
    let lock: { release: () => Promise<void> } | null = null;
    const requestLock = async () => {
      try {
        lock = await (navigator as any).wakeLock?.request('screen');
      } catch {
        lock = null;
      }
    };
    void requestLock();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void requestLock();
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        stopCamera();
        void startCameraRef.current();
      } else if (videoRef.current?.paused) {
        videoRef.current.play().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const track = streamRef.current?.getVideoTracks()[0];
    const onEnded = () => {
      stopCamera();
      setTimeout(() => void startCameraRef.current(), 500);
    };
    track?.addEventListener('ended', onEnded);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      track?.removeEventListener('ended', onEnded);
      void lock?.release().catch(() => {});
    };
  }, [cameraActive, stopCamera]);

  // Door phones: reopen the camera automatically if it was on last time.
  useEffect(() => {
    let wanted = false;
    try {
      wanted = localStorage.getItem('ef_scanner_camera') === '1';
    } catch {
      // ignore
    }
    if (wanted && typeof navigator.mediaDevices !== 'undefined') startCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startCameraRef = useRef(startCamera);
  startCameraRef.current = startCamera;

  const handleQrFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(data.data, data.width, data.height);
          if (decoded?.data) {
            scanCodeRef.current(decoded.data);
          } else {
            showToast(lang === 'ka' ? 'სურათში QR კოდი ვერ ამოიცნო' : 'No QR code detected in image', 'warning');
          }
        }
        URL.revokeObjectURL(url);
      };
      img.src = url;
    } finally {
      e.target.value = '';
    }
  };

  const handleManualGuestAdmit = async () => {
    if (!selectedEventId || !selectedGuest) return;
    setAdmitting(true);
    try {
      await apiFetch(`/events/${selectedEventId}/checkin/manual-guest`, {
        method: 'POST',
        body: JSON.stringify({
          guestId: selectedGuest.id,
          gateId: selectedGateId || null,
          peopleCount: guestPeopleCount,
          idempotencyKey: `man_${selectedGuest.id}_${Date.now()}`,
        }),
      });
      playTone('success');
      showToast(`${selectedGuest.full_name} — ${t.scanner.entryConfirmed} (+${guestPeopleCount})`, 'success');
      setSelectedGuest(null);
      const res = await apiFetch<{ guests: Array<Record<string, any>> }>(
        `/events/${selectedEventId}/guests?q=${encodeURIComponent(guestQuery.trim())}&pageSize=30`
      );
      setGuestResults(res.guests);
      await Promise.all([loadRecentLogs(), refreshEventContext()]);
    } catch (err) {
      playTone('error');
      showToast(err instanceof Error ? err.message : 'Error admitting guest', 'error');
    } finally {
      setAdmitting(false);
    }
  };

  const statusTone = (status: string) => {
    if (status === 'VALID') {
      return {
        box: 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100',
        title: t.scanner.statusValid,
        icon: CheckCircle2,
      };
    }
    if (status === 'PARTIALLY_USED') {
      return {
        box: 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100',
        title: t.scanner.statusPartial,
        icon: AlertTriangle,
      };
    }
    if (status === 'WRONG_ZONE' || status === 'WRONG_GATE') {
      return {
        box: 'border-orange-500 bg-orange-50 dark:bg-orange-950/40 text-orange-950 dark:text-orange-100',
        title: status === 'WRONG_ZONE' ? t.scanner.statusWrongZone : t.scanner.statusWrongGate,
        icon: ShieldAlert,
      };
    }
    return {
      box: 'border-red-500 bg-red-50 dark:bg-red-950/40 text-red-950 dark:text-red-100',
      title:
        status === 'ALREADY_USED'
          ? t.scanner.statusUsed
          : status === 'REVOKED'
            ? t.scanner.statusRevoked
            : status === 'WRONG_EVENT'
              ? t.scanner.statusWrongEvent
              : t.scanner.statusInvalid,
      icon: XCircle,
    };
  };

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* Phone-first: one compact line (event · gate · count); details fold open on tap.
          QR codes identify their own event, the event picked here only sets gate/zone and list search. */}
      <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSettingsOpen((o) => !o)}
          aria-expanded={settingsOpen}
          className="flex w-full items-center gap-3 px-4 py-3 text-left"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">{selectedEvent?.name || (lang === 'ka' ? 'ღონისძიება' : 'Event')}</p>
            <p className="truncate text-xs text-slate-500">
              {String(gates.find((g) => String(g.id) === selectedGateId)?.name || '—')}
              {isZoneCheckpoint ? ` · ${String(zones.find((z) => String(z.id) === selectedZoneId)?.name || '')}` : ''}
            </p>
          </div>
          {liveStats && (
            <div className="shrink-0 text-right">
              <p className="font-mono text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {(Number((liveStats as any).totalPeopleAdmitted || 0) + localAdmitted).toLocaleString()}
              </p>
              <p className="text-[10px] text-slate-500">
                / {Number((liveStats as any).totalCapacity || 0).toLocaleString()} {lang === 'ka' ? 'შემოვიდა' : 'in'}
              </p>
            </div>
          )}
          <Settings2 className={`h-5 w-5 shrink-0 text-slate-400 transition ${settingsOpen ? 'rotate-90 text-indigo-500' : ''}`} />
        </button>
        {settingsOpen && (
          <div className="space-y-3 border-t border-slate-100 p-4 dark:border-slate-800">
            <div>
              <label htmlFor="scanner-event" className="mb-1 block text-xs font-medium text-slate-500">
                {lang === 'ka' ? 'ღონისძიება (შესასვლელი და სია)' : 'Event (gate & guest list)'}
              </label>
              <select
                id="scanner-event"
                value={selectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium dark:border-slate-700 dark:bg-slate-950"
              >
                {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label htmlFor="scanner-gate" className="block text-xs font-medium text-slate-500 mb-1">
            {t.scanner.selectGate}
          </label>
          <select
            id="scanner-gate"
            value={selectedGateId}
            onChange={(e) => setSelectedGateId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-medium"
          >
            {gates.map((g) => (
              <option key={String(g.id)} value={String(g.id)}>{String(g.name)}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="scanner-zone" className="block text-xs font-medium text-slate-500 mb-1">
            {t.scanner.selectZone}
          </label>
          <select
            id="scanner-zone"
            value={selectedZoneId}
            onChange={(e) => setSelectedZoneId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-medium"
          >
            {zones.map((z) => (
              <option key={String(z.id)} value={String(z.id)}>{String(z.name)}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-col justify-center gap-1.5 text-xs pt-1">
          <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={isZoneCheckpoint}
              disabled={isVipOnlyRole}
              onChange={(e) => setIsZoneCheckpoint(e.target.checked)}
            />
            <span>{lang === 'ka' ? 'VIP / ბექსთეიჯ ზონის ჩექპოინტი' : 'VIP / Backstage Zone Checkpoint'}</span>
          </label>
          {isZoneCheckpoint ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoneDirection('entry')}
                className={`px-2 py-0.5 rounded border text-[11px] ${
                  zoneDirection === 'entry' ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 dark:border-slate-700'
                }`}
              >
                {lang === 'ka' ? 'ზონაში შესვლა' : 'Zone Entry'}
              </button>
              <button
                type="button"
                onClick={() => setZoneDirection('exit')}
                className={`px-2 py-0.5 rounded border text-[11px] ${
                  zoneDirection === 'exit' ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 dark:border-slate-700'
                }`}
              >
                {lang === 'ka' ? 'ზონიდან გასვლა' : 'Zone Exit'}
              </button>
            </div>
          ) : (
<span className="text-slate-500">{lang === 'ka' ? 'შესვლა დასკანერებისთანავე ავტომატურად დასტურდება' : 'Entry is confirmed automatically on scan'}</span>
          )}
        </div>
      </div>
            <p className="text-[11px] text-slate-500">
              {lang === 'ka'
                ? 'ერთი სკანერი ყველა ღონისძიებისთვის — QR თავად ამოიცნობს, რომელ ღონისძიებას ეკუთვნის.'
                : 'One scanner for every event — each QR knows which event it belongs to.'}
            </p>
          </div>
        )}
      </div>

      {/* Prominent Dual Mode Tabs: QR Scanner | Guest List Search */}
      <div className="grid grid-cols-2 gap-2 p-1.5 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setActiveTab('qr')}
          className={`flex items-center justify-center gap-1.5 py-2.5 px-2 sm:px-4 rounded-lg text-xs sm:text-sm font-bold whitespace-nowrap transition-colors ${
            activeTab === 'qr'
              ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <QrCode className="w-4 h-4 shrink-0" />
          <span>{t.scanner.qrTab}</span>
        </button>
        {can('checkin:manual') && (
          <button
            type="button"
            onClick={() => {
              stopCamera();
              setActiveTab('guest');
            }}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-2 sm:px-4 rounded-lg text-xs sm:text-sm font-bold whitespace-nowrap transition-colors ${
              activeTab === 'guest'
                ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <UserCheck className="w-4 h-4 shrink-0" />
            <span>{t.scanner.guestTab}</span>
          </button>
        )}
      </div>

      {/* TAB 1: QR SCANNER — camera stays on, verdict is drawn over it */}
      {activeTab === 'qr' && (
        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-2xl bg-slate-950">
            {cameraActive ? (
              <div className="relative mx-auto aspect-[3/4] w-full max-h-[68vh] sm:aspect-video sm:max-h-[60vh]">
                <video ref={videoRef} playsInline muted autoPlay className="h-full w-full object-cover" />
                <canvas ref={canvasRef} className="hidden" />
                {!flash && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="aspect-square w-[70%] max-w-80 rounded-3xl border-[3px] border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.38)]" />
                  </div>
                )}
                <ScanFlash flash={flash} lang={lang} onReentry={(id) => scanCode('reentry', { reentry: true, passId: id })} onClose={() => setFlash(null)} />
                <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent px-4 py-3 text-xs font-semibold text-white">
                  <span>{lang === 'ka' ? 'მიმართეთ QR კოდს' : 'Point at a QR code'}</span>
                  <span className="tabular-nums">✓ {scanCount}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    try {
                      localStorage.setItem('ef_scanner_camera', '0');
                    } catch {
                      // ignore
                    }
                  }}
                  aria-label={t.scanner.stopCamera}
                  className="absolute bottom-3 right-3 grid h-11 w-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur"
                >
                  <CameraOff className="h-5 w-5" />
                </button>
              </div>
            ) : (
              <div className="relative grid min-h-64 place-items-center p-6">
                <button
                  type="button"
                  onClick={startCamera}
                  className="inline-flex h-16 w-full max-w-sm items-center justify-center gap-3 rounded-2xl bg-indigo-600 text-lg font-bold text-white shadow-lg shadow-indigo-600/30 hover:bg-indigo-700"
                >
                  <Camera className="h-6 w-6" />
                  <span>{t.scanner.startCamera}</span>
                </button>
                <ScanFlash flash={flash} lang={lang} onReentry={(id) => scanCode('reentry', { reentry: true, passId: id })} onClose={() => setFlash(null)} />
              </div>
            )}
          </div>

          {cameraError && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{cameraError}</div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                scanCode(manualCode);
              }}
              className="flex gap-2"
            >
              <input
                aria-label="QR code or ticket number"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder={lang === 'ka' ? 'ბილეთის ნომერი, მაგ. EF-1B14…' : 'Ticket number, e.g. EF-1B14…'}
                autoCapitalize="characters"
                autoCorrect="off"
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                disabled={verifying || !manualCode.trim()}
                className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 dark:bg-indigo-600"
              >
                {t.scanner.verifyCode}
              </button>
              <input ref={qrImageInputRef} type="file" accept="image/*" onChange={handleQrFileUpload} className="hidden" />
              <button
                type="button"
                onClick={() => qrImageInputRef.current?.click()}
                aria-label={lang === 'ka' ? 'QR სურათის ატვირთვა' : 'Scan QR image'}
                className="grid w-11 shrink-0 place-items-center rounded-xl border border-slate-200 dark:border-slate-700"
              >
                <ImageUp className="h-5 w-5" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: GUEST LIST SEARCH WITHOUT QR */}
      {activeTab === 'guest' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="search"
              autoFocus
              value={guestQuery}
              onChange={(e) => setGuestQuery(e.target.value)}
              placeholder={
                lang === 'ka'
                  ? 'ჩაწერეთ სტუმრის სახელი ან გვარი (მაგ: დავით მაისურაძე)...'
                  : 'Search guest by name (e.g. Davit Maisuradze)...'
              }
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2.5 text-sm"
            />
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
            {guestResults.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-500">{t.common.noData}</p>
            )}
            {guestResults.map((g) => {
              const remaining = Math.max(0, Number(g.allowed_admissions || 1) - Number(g.used_admissions || 0));
              const isSelected = selectedGuest?.id === g.id;
              return (
                <div key={g.id} className="py-3 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-sm">
                        {g.full_name}
                        {g.is_vip === 1 && (
                          <span className="ml-2 text-xs font-bold text-amber-600 dark:text-amber-400">VIP</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        {g.guest_list_name || 'Main'} · {g.category_name || 'General'}
                        {g.company ? ` · ${g.company}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs tabular-nums">
                        {lang === 'ka' ? 'დარჩენილი:' : 'Left:'}{' '}
                        <strong className={remaining > 0 ? 'text-emerald-600' : 'text-red-600'}>
                          {remaining} / {g.allowed_admissions}
                        </strong>
                      </span>
                      <button
                        type="button"
                        disabled={remaining <= 0}
                        onClick={() => {
                          setSelectedGuest(isSelected ? null : g);
                          setGuestPeopleCount(1);
                        }}
                        className="rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                      >
                        {remaining > 0
                          ? lang === 'ka' ? 'არჩევა' : 'Select'
                          : lang === 'ka' ? 'შესულია' : 'Admitted'}
                      </button>
                    </div>
                  </div>

                  {isSelected && remaining > 0 && (
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-semibold">{t.scanner.howManyEntering}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setGuestPeopleCount((c) => Math.max(1, c - 1))}
                            className="w-8 h-8 rounded border border-slate-300 dark:border-slate-700 flex items-center justify-center"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="font-mono font-bold w-6 text-center">{guestPeopleCount}</span>
                          <button
                            type="button"
                            onClick={() => setGuestPeopleCount((c) => Math.min(remaining, c + 1))}
                            className="w-8 h-8 rounded border border-slate-300 dark:border-slate-700 flex items-center justify-center"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={admitting}
                        onClick={handleManualGuestAdmit}
                        className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white"
                      >
                        {admitting ? t.common.loading : `${t.scanner.confirmEntry} (+${guestPeopleCount})`}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Recent Admissions by Operator / Gate */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <h3 className="text-xs font-semibold text-slate-500 mb-3">
          {lang === 'ka' ? 'ბოლო შესვლები' : 'Recent Check-ins'}
        </h3>
        <div className="space-y-2 text-xs">
          {recentAdmissions.length === 0 && <p className="text-slate-400">{t.common.noData}</p>}
          {recentAdmissions.map((a) => (
            <div key={a.id} className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0">
              <div>
                <span className="font-medium">{a.guest_name || a.ticket_number}</span>
                <span className="text-slate-400 ml-2">· {a.category_name} · {a.gate_name || ''}</span>
              </div>
              <div className="font-mono tabular-nums text-right whitespace-nowrap shrink-0">
                <span className={a.people_count < 0 ? 'text-red-600' : 'text-emerald-600 font-semibold'}>
                  {a.people_count > 0 ? `+${a.people_count}` : a.people_count}
                </span>
                <span className="text-slate-400 ml-2">
                  · {new Date(a.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
