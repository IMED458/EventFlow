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
        `/events/${selectedEventId}/checkin/logs`
      );
      setRecentAdmissions(res.admissions.slice(0, 8));
    } catch {
      // ignore
    }
  }, [selectedEventId, apiFetch]);

  useEffect(() => {
    loadRecentLogs();
  }, [loadRecentLogs]);

  // Recent-entries list: refresh at most every 6 s while scanning fast.
  const logsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadRecentLogsSoon = useCallback(() => {
    if (logsTimer.current) return;
    logsTimer.current = setTimeout(() => {
      logsTimer.current = null;
      loadRecentLogs();
    }, 6_000);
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

  // Bring the verdict into view on small screens.
  useEffect(() => {
    if (scanResult) resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scanResult]);

  const handleConfirmAdmit = useCallback(
    async (passId: string, count: number, idempKey: string, isReentry = false) => {
      if (admitting) return;
      if (!online) {
        showToast(t.common.offline, 'error');
        return;
      }
      setAdmitting(true);
      try {
        // Universal scanner: the server finds the pass's event itself.
        const res = await apiFetch<{ zoneOnly?: boolean }>(`/checkin/admit`, {
          method: 'POST',
          body: JSON.stringify({
            passId,
            gateId: selectedGateId || null,
            zoneId: isZoneCheckpoint ? selectedZoneId || null : null,
            method: 'qr',
            peopleCount: count,
            idempotencyKey: idempKey,
            isZoneCheckpoint,
            isReentry,
            zoneDirection,
          }),
        });
        playTone('success');
        navigator.vibrate?.(80);
        setConfirmedBanner(
          res.zoneOnly
            ? t.scanner.zoneAccessGranted
            : `${t.scanner.entryConfirmed} (+${count})`
        );
        setScanResult(null);
        setManualCode('');
        setLocalAdmitted((n) => n + (res.zoneOnly ? 0 : count));
        loadRecentLogsSoon();
      } catch (err) {
        playTone('error');
        navigator.vibrate?.([120, 60, 120]);
        showToast(err instanceof Error ? err.message : 'შესვლის დადასტურება ვერ მოხერხდა', 'error');
      } finally {
        setAdmitting(false);
      }
    },
    [
      selectedEventId,
      admitting,
      online,
      apiFetch,
      selectedGateId,
      selectedZoneId,
      isZoneCheckpoint,
      zoneDirection,
      t,
      showToast,
      loadRecentLogs,
      refreshEventContext,
    ]
  );

  const runVerification = useCallback(
    async (code: string) => {
      if (!code.trim() || verifying) return;
      if (!online) {
        showToast(t.common.offline, 'error');
        return;
      }
      setVerifying(true);
      setConfirmedBanner('');
      const newIdemp = `idemp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setCurrentIdempKey(newIdemp);

      try {
        const res = await apiFetch<Record<string, any>>(`/checkin/verify`, {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim(),
            hintEventId: selectedEventId || null,
            gateId: selectedGateId || null,
            zoneId: isZoneCheckpoint ? selectedZoneId || null : null,
            isZoneCheckpoint,
          }),
        });
        setScanResult(res);
        setPeopleCount(1);

        if (res.canAdmit) {
          playTone('success');
          if (autoAdmit && res.pass?.id && (res.pass?.remainingAdmissions === 1 || isZoneCheckpoint)) {
            await handleConfirmAdmit(res.pass.id, 1, newIdemp, false);
          }
        } else {
          playTone('error');
          navigator.vibrate?.([120, 60, 120]);
        }
      } catch (err) {
        playTone('error');
        showToast(err instanceof Error ? err.message : 'შემოწმება ვერ მოხერხდა', 'error');
      } finally {
        setVerifying(false);
      }
    },
    [
      selectedEventId,
      verifying,
      online,
      apiFetch,
      selectedGateId,
      selectedZoneId,
      isZoneCheckpoint,
      autoAdmit,
      handleConfirmAdmit,
      showToast,
      t,
    ]
  );

  const startCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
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
      }, 50);

      const scanFrame = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        const nowTs = performance.now();
        // Decode ~8 times a second on a downscaled frame: fast enough at the door,
        // light enough that phones don't heat up or drain the battery.
        if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA && nowTs - lastDecodeRef.current > 120) {
          lastDecodeRef.current = nowTs;
          const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
              inversionAttempts: 'dontInvert',
            });
            if (decoded?.data) {
              const now = Date.now();
              if (
                decoded.data !== lastScannedCodeRef.current.code ||
                now - lastScannedCodeRef.current.at > 3000
              ) {
                lastScannedCodeRef.current = { code: decoded.data, at: now };
                setManualCode(decoded.data);
                runVerification(decoded.data);
              }
            }
          }
        }
        if (streamRef.current) {
          rafRef.current = requestAnimationFrame(scanFrame);
        }
      };
      rafRef.current = requestAnimationFrame(scanFrame);
    } catch (err) {
      setCameraError(
        lang === 'ka'
          ? 'კამერაზე წვდომა უარყოფილია ან კამერა მიუწვდომელია. შეგიძლიათ ატვირთოთ QR სურათი ან შეიყვანოთ კოდი.'
          : 'Camera permission denied or unavailable. You can upload a QR image or paste a code.'
      );
    }
  };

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
            setManualCode(decoded.data);
            runVerification(decoded.data);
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
            <label className="inline-flex items-center gap-2 text-slate-500 cursor-pointer">
              <input
                type="checkbox"
                checked={autoAdmit}
                onChange={(e) => setAutoAdmit(e.target.checked)}
              />
              <span>{t.scanner.autoAdmit}</span>
            </label>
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

      {/* Confirmed Banner */}
      {confirmedBanner && (
        <div
          role="status"
          className="rounded-xl border-2 border-emerald-500 bg-emerald-600 text-white p-5 flex items-center justify-between shadow-lg"
        >
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-7 h-7 shrink-0" />
            <span className="text-lg font-bold">{confirmedBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setConfirmedBanner('')}
            className="rounded-lg bg-white/20 hover:bg-white/30 px-3 py-1.5 text-xs font-semibold"
          >
            {t.scanner.scanNext}
          </button>
        </div>
      )}

      {/* TAB 1: QR SCANNER */}
      {activeTab === 'qr' && (
        <div className="space-y-4">
          {/* Scan Verification Result Card */}
          {scanResult && (
            <div ref={resultRef} className={`scroll-mt-20 rounded-2xl border-2 p-5 sm:p-6 space-y-4 ${statusTone(scanResult.status).box}`}>
              {(() => {
                const tone = statusTone(scanResult.status);
                const Icon = tone.icon;
                return (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <Icon className="w-8 h-8 shrink-0" />
                      <div className="min-w-0">
                        <h3 className="text-lg sm:text-xl font-bold">{tone.title}</h3>
                        <p className="text-sm opacity-90">{lang === 'ka' ? scanResult.messageKa : scanResult.messageEn}</p>
                      </div>
                    </div>
                    {scanResult.pass?.ticketNumber && (
                      <span className="font-mono text-xs font-semibold px-2.5 py-1 rounded bg-white/60 dark:bg-black/30 whitespace-nowrap shrink-0">
                        {scanResult.pass.ticketNumber}
                      </span>
                    )}
                  </div>
                );
              })()}

              {scanResult.event?.name && (
                <p className="text-xs font-semibold opacity-80">
                  {lang === 'ka' ? 'ღონისძიება' : 'Event'}: <span className="font-bold">{scanResult.event.name}</span>
                </p>
              )}

              {scanResult.pass && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-black/10 dark:border-white/10 text-sm">
                  <div>
                    <span className="text-xs opacity-75 block">{lang === 'ka' ? 'სტუმარი' : 'Guest'}</span>
                    <span className="font-bold">{scanResult.pass.guestName || 'უსახელო ბილეთი'}</span>
                  </div>
                  <div>
                    <span className="text-xs opacity-75 block">{lang === 'ka' ? 'კატეგორია' : 'Category'}</span>
                    <span className="font-bold">{scanResult.pass.categoryName}</span>
                  </div>
                  <div>
                    <span className="text-xs opacity-75 block">{t.scanner.remaining}</span>
                    <span className="font-mono font-bold tabular-nums">
                      {scanResult.pass.remainingAdmissions} / {scanResult.pass.allowedAdmissions}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs opacity-75 block">{lang === 'ka' ? 'ბოლო შესვლა' : 'Last Entry'}</span>
                    <span className="text-xs font-medium">
                      {scanResult.pass.lastEntryAt
                        ? `${new Date(scanResult.pass.lastEntryAt).toLocaleTimeString('en-GB')} · ${scanResult.pass.lastEntryGate || ''}`
                        : '—'}
                    </span>
                  </div>
                </div>
              )}

              {scanResult.canAdmit && scanResult.pass && (
                <div className="pt-3 border-t border-black/10 dark:border-white/10 space-y-4">
                  {!isZoneCheckpoint && scanResult.pass.remainingAdmissions > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 bg-white/70 dark:bg-black/25 rounded-lg p-3">
                      <span className="text-sm font-semibold">{t.scanner.howManyEntering}</span>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          aria-label="Decrease count"
                          onClick={() => setPeopleCount((c) => Math.max(1, c - 1))}
                          className="w-10 h-10 rounded-lg border border-slate-300 bg-white dark:bg-slate-800 flex items-center justify-center"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <span className="text-xl font-mono font-bold w-8 text-center tabular-nums">{peopleCount}</span>
                        <button
                          type="button"
                          aria-label="Increase count"
                          onClick={() =>
                            setPeopleCount((c) => Math.min(scanResult.pass.remainingAdmissions, c + 1))
                          }
                          className="w-10 h-10 rounded-lg border border-slate-300 bg-white dark:bg-slate-800 flex items-center justify-center"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={admitting}
                    onClick={() =>
                      handleConfirmAdmit(scanResult.pass.id, peopleCount, currentIdempKey, false)
                    }
                    className="w-full py-3.5 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-base shadow transition-colors"
                  >
                    {admitting
                      ? t.common.loading
                      : isZoneCheckpoint
                        ? `${lang === 'ka' ? 'ზონაში დაშვების დადასტურება' : 'Confirm Zone Access'}`
                        : `${t.scanner.confirmEntry} (${peopleCount})`}
                  </button>
                </div>
              )}

              {!scanResult.canAdmit && scanResult.canReenter && scanResult.pass && !isZoneCheckpoint && (
                <button
                  type="button"
                  disabled={admitting}
                  onClick={() => handleConfirmAdmit(scanResult.pass.id, 1, currentIdempKey, true)}
                  className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-sm"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>{lang === 'ka' ? 'ხელახალი შესვლის დადასტურება (Re-entry)' : 'Confirm Re-entry'}</span>
                </button>
              )}
            </div>
          )}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              {!cameraActive ? (
                <button
                  type="button"
                  onClick={startCamera}
                  className="inline-flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-base font-bold text-white hover:bg-indigo-700 sm:h-11 sm:w-auto sm:text-sm"
                >
                  <Camera className="h-5 w-5" />
                  <span>{t.scanner.startCamera}</span>
                </button>
              ) : (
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
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-sm font-semibold text-white"
                >
                  <CameraOff className="w-4 h-4" />
                  <span>{t.scanner.stopCamera}</span>
                </button>
              )}

              <div>
                <input
                  ref={qrImageInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleQrFileUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => qrImageInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ImageUp className="w-4 h-4" />
                  <span>{lang === 'ka' ? 'QR სურათის ატვირთვა' : 'Scan QR Image'}</span>
                </button>
              </div>
            </div>

            {cameraError && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
                {cameraError}
              </div>
            )}

            {cameraActive && (
              <div className="relative mx-auto aspect-square w-full max-h-[62vh] overflow-hidden rounded-2xl bg-black sm:aspect-video sm:max-h-80">
                <video ref={videoRef} playsInline muted autoPlay className="h-full w-full object-cover" />
                <canvas ref={canvasRef} className="hidden" />
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="aspect-square w-[62%] max-w-72 rounded-2xl border-[3px] border-white/85 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                </div>
                {verifying && (
                  <div className="absolute inset-x-0 bottom-3 text-center text-xs font-semibold text-white/90">
                    {lang === 'ka' ? 'მოწმდება…' : 'Checking…'}
                  </div>
                )}
              </div>
            )}

            {/* Manual QR Token / Ticket # Entry */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runVerification(manualCode);
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <input
                aria-label="QR code or ticket number"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder={t.scanner.manualCodePlaceholder}
                className="w-full min-w-0 sm:flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono"
              />
              <button
                type="submit"
                disabled={verifying || !manualCode.trim()}
                className="rounded-lg bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white whitespace-nowrap shrink-0"
              >
                {verifying ? t.common.loading : t.scanner.verifyCode}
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
