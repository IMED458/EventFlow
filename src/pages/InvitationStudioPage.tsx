import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Copy,
  Eye,
  Plus,
  QrCode,
  Save,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { compressImageFile } from '../lib/imageCompress';
import {
  InvitationTemplate,
  TemplateElement,
  renderInvitationToCanvas,
} from '../lib/invitationRenderer';
import { num } from '../lib/num';

const PLACEHOLDERS = [
  { key: '{{guest_name}}', label: 'სტუმრის სახელი', sample: 'გიორგი ბერიძე' },
  { key: '{{event_name}}', label: 'ღონისძიება', sample: 'SUMMER FESTIVAL 2027' },
  { key: '{{event_date}}', label: 'თარიღი / ადგილი', sample: '15 Aug 2027 · Main Arena' },
  { key: '{{ticket_type}}', label: 'კატეგორია', sample: 'VIP Invitation' },
  { key: '{{ticket_number}}', label: 'ბილეთის #', sample: 'EF-SF-1001' },
  { key: '{{admission_count}}', label: 'დაშვება', sample: 'დაშვება: 2 პერსონა' },
];

export const InvitationStudioPage: React.FC = () => {
  const { selectedEventId, selectedEvent, apiFetch, can, t, lang, showToast, studioTemplateId, setStudioTemplateId } = useApp();

  const [templates, setTemplates] = useState<InvitationTemplate[]>([]);
  const [activeTpl, setActiveTpl] = useState<InvitationTemplate | null>(null);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [sampleQr, setSampleQr] = useState('');
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const dragRef = useRef<{
    mode: 'move' | 'resize';
    elId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    scale: number;
  } | null>(null);

  useEffect(() => {
    QRCode.toDataURL('EF1.PREVIEW_DEMO_TOKEN.SIGNATURE', { margin: 1, width: 320 }).then(setSampleQr);
  }, []);

  const loadTemplates = useCallback(async () => {
    if (!selectedEventId) return;
    const res = await apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`);
    setTemplates(res.templates);
    if (res.templates.length > 0) {
      if (studioTemplateId) {
        const targeted = res.templates.find((tpl) => tpl.id === studioTemplateId);
        if (targeted) {
          setActiveTpl(targeted);
          setSelectedElId(targeted.elements[0]?.id || null);
          setStudioTemplateId('');
          return;
        }
      }
      setActiveTpl((prev) => {
        if (prev && res.templates.some((tpl) => tpl.id === prev.id)) return prev;
        setSelectedElId(res.templates[0].elements[0]?.id || null);
        return res.templates[0];
      });
    } else {
      setActiveTpl(null);
    }
  }, [selectedEventId, apiFetch, studioTemplateId, setStudioTemplateId]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  useEffect(() => {
    if (!previewMode || !activeTpl || !previewCanvasRef.current) return;
    renderInvitationToCanvas(previewCanvasRef.current, activeTpl, {
      event_name: selectedEvent?.name || 'SUMMER FESTIVAL 2027',
      venue_name: selectedEvent?.venue_name || 'Main Arena',
      start_at: selectedEvent?.start_at || '2027-08-15T18:00:00',
      guest_name: 'გიორგი ბერიძე',
      category_name: 'VIP Invitation',
      ticket_number: 'EF-SF-1001',
      allowed_admissions: 2,
      qrDataUrl: sampleQr,
    });
  }, [previewMode, activeTpl, selectedEvent, sampleQr]);

  // Pointer drag/resize handlers
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !activeTpl) return;
      const dx = (ev.clientX - d.startClientX) / d.scale;
      const dy = (ev.clientY - d.startClientY) / d.scale;

      setActiveTpl((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          elements: prev.elements.map((el) => {
            if (el.id !== d.elId) return el;
            if (d.mode === 'move') {
              return {
                ...el,
                x: Math.round(Math.max(0, Math.min(prev.width - el.width, d.origX + dx))),
                y: Math.round(Math.max(0, Math.min(prev.height - el.height, d.origY + dy))),
              };
            }
            const nextW = Math.round(Math.max(60, Math.min(prev.width - el.x, d.origW + dx)));
            const nextH =
              el.element_type === 'qr'
                ? nextW
                : Math.round(Math.max(30, Math.min(prev.height - el.y, d.origH + dy)));
            return { ...el, width: nextW, height: nextH };
          }),
        };
      });
    };

    const onUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [activeTpl]);

  const startDrag = (e: React.PointerEvent, el: TemplateElement, mode: 'move' | 'resize') => {
    e.stopPropagation();
    setSelectedElId(el.id);
    if (!stageRef.current || !activeTpl) return;
    const rect = stageRef.current.getBoundingClientRect();
    const scale = rect.width / activeTpl.width;
    dragRef.current = {
      mode,
      elId: el.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: el.x,
      origY: el.y,
      origW: el.width,
      origH: el.height,
      scale,
    };
  };

  // Artwork is compressed in the browser and saved inside the design in Firestore
  // (free plan friendly — no Storage bucket needed). Press "Save" to keep it.
  const handleUploadBg = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeTpl) return;
    try {
      const dataUrl = await compressImageFile(file);
      setActiveTpl({ ...activeTpl, background_url: dataUrl });
      showToast(lang === 'ka' ? 'ფონი აიტვირთა — დააჭირეთ „შენახვას“' : 'Artwork uploaded — press Save', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  };

  const addElement = (type: 'qr' | 'placeholder' | 'text', placeholderKey = '', sampleText = '') => {
    if (!activeTpl) return;
    const newEl: TemplateElement = {
      id: `tmp_${Math.random().toString(36).slice(2)}`,
      element_type: type,
      placeholder_key: placeholderKey,
      text_content: sampleText || (type === 'text' ? 'საკუთარი ტექსტი' : ''),
      x: Math.round(activeTpl.width / 2 - (type === 'qr' ? 140 : 250)),
      y: Math.round(activeTpl.height / 2 - (type === 'qr' ? 140 : 30)),
      width: type === 'qr' ? 280 : 500,
      height: type === 'qr' ? 280 : 56,
      font_family: 'Noto Sans Georgian',
      font_size: 32,
      font_weight: '700',
      color: activeTpl.background_color === '#F8FAFC' ? '#0F172A' : '#FFFFFF',
      align: 'center',
      z_index: activeTpl.elements.length + 1,
    };
    setActiveTpl({ ...activeTpl, elements: [...activeTpl.elements, newEl] });
    setSelectedElId(newEl.id);
  };

  const updateSelectedEl = (patch: Partial<TemplateElement>) => {
    if (!activeTpl || !selectedElId) return;
    setActiveTpl({
      ...activeTpl,
      elements: activeTpl.elements.map((el) => (el.id === selectedElId ? { ...el, ...patch } : el)),
    });
  };

  const deleteSelectedEl = () => {
    if (!activeTpl || !selectedElId) return;
    setActiveTpl({
      ...activeTpl,
      elements: activeTpl.elements.filter((el) => el.id !== selectedElId),
    });
    setSelectedElId(null);
  };

  const handleCreateNewTemplate = async () => {
    if (!selectedEventId) return;
    try {
      const res = await apiFetch<{ template: InvitationTemplate }>(`/events/${selectedEventId}/templates`, {
        method: 'POST',
        body: JSON.stringify({
          name: `Design ${templates.length + 1}`,
          orientation: 'portrait',
          width: 900,
          height: 1200,
          backgroundColor: '#111827',
          elements: [
            {
              elementType: 'placeholder',
              placeholderKey: '{{event_name}}',
              textContent: selectedEvent?.name || 'EVENT',
              x: 75,
              y: 120,
              width: 750,
              height: 70,
              fontSize: 38,
              color: '#F59E0B',
              align: 'center',
            },
            {
              elementType: 'placeholder',
              placeholderKey: '{{guest_name}}',
              textContent: 'გიორგი ბერიძე',
              x: 75,
              y: 340,
              width: 750,
              height: 70,
              fontSize: 40,
              color: '#FFFFFF',
              align: 'center',
            },
            {
              elementType: 'qr',
              placeholderKey: '{{qr_code}}',
              x: 300,
              y: 620,
              width: 300,
              height: 300,
            },
          ],
        }),
      });
      setTemplates((prev) => [res.template, ...prev]);
      setActiveTpl(res.template);
      setSelectedElId(res.template.elements[0]?.id || null);
      showToast(lang === 'ka' ? 'ახალი შაბლონი შეიქმნა' : 'Template created', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleSaveTemplate = async () => {
    if (!activeTpl || !selectedEventId) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ template: InvitationTemplate }>(
        `/events/${selectedEventId}/templates/${activeTpl.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: activeTpl.name,
            orientation: activeTpl.orientation,
            width: activeTpl.width,
            height: activeTpl.height,
            backgroundUrl: activeTpl.background_url,
            backgroundColor: activeTpl.background_color,
            elements: activeTpl.elements.map((el) => ({
              elementType: el.element_type,
              placeholderKey: el.placeholder_key,
              textContent: el.text_content,
              x: el.x,
              y: el.y,
              width: el.width,
              height: el.height,
              fontFamily: el.font_family,
              fontSize: el.font_size,
              fontWeight: el.font_weight,
              color: el.color,
              align: el.align,
              zIndex: el.z_index,
            })),
          }),
        }
      );
      setActiveTpl(res.template);
      setTemplates((prev) => prev.map((tpl) => (tpl.id === res.template.id ? res.template : tpl)));
      showToast(lang === 'ka' ? 'დიზაინი შენახულია' : 'Design saved', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!activeTpl || !selectedEventId) return;
    try {
      await apiFetch(`/events/${selectedEventId}/templates/${activeTpl.id}/duplicate`, { method: 'POST' });
      const res = await apiFetch<{ templates: InvitationTemplate[] }>(`/events/${selectedEventId}/templates`);
      setTemplates(res.templates);
      setActiveTpl(res.templates[0]);
      showToast(lang === 'ka' ? 'შაბლონის ასლი შეიქმნა' : 'Template duplicated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    }
  };

  const handleRestoreDefaults = async () => {
    if (!selectedEventId) return;
    setRestoring(true);
    try {
      const res = await apiFetch<{ added: number; templates: InvitationTemplate[] }>(
        `/events/${selectedEventId}/templates/restore-defaults`,
        { method: 'POST' }
      );
      setTemplates(res.templates);
      if (res.templates.length > 0 && !activeTpl) {
        setActiveTpl(res.templates[0]);
      }
      showToast(
        lang === 'ka'
          ? res.added > 0
            ? `დაემატა ${res.added} ორიგინალური დიზაინი`
            : 'ყველა სტანდარტული დიზაინი უკვე არსებობს'
          : res.added > 0
            ? `Added ${res.added} original designs`
            : 'All default designs already present',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Restore failed', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const selectedEl = activeTpl?.elements.find((el) => el.id === selectedElId) || null;
  const stageDisplayWidth = activeTpl?.orientation === 'landscape' ? 600 : 420;
  const stageScale = activeTpl ? stageDisplayWidth / activeTpl.width : 1;
  const isTicketStub = Boolean(activeTpl && activeTpl.width >= 1100 && activeTpl.height <= 750);
  const isEdgeCropped = Boolean(
    activeTpl?.background_url &&
      (activeTpl.background_url.includes('design_festival_sunset') ||
        activeTpl.background_url.includes('design_ivory_botanical'))
  );

  return (
    <div className="space-y-5">
      {/* Top Studio Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Select Template"
            value={activeTpl?.id || ''}
            onChange={(e) => {
              const found = templates.find((tpl) => tpl.id === e.target.value) || null;
              setActiveTpl(found);
              setSelectedElId(found?.elements[0]?.id || null);
            }}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-medium"
          >
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
            ))}
          </select>
          {can('template:manage') && (
            <>
              <button
                type="button"
                onClick={handleCreateNewTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? 'ახალი დიზაინი' : 'New Design'}</span>
              </button>
              <button
                type="button"
                onClick={handleDuplicate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? 'ასლი' : 'Duplicate'}</span>
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={handleRestoreDefaults}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                <span>{lang === 'ka' ? 'სტანდარტული დიზაინები' : 'Original Presets'}</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewMode((p) => !p)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${
              previewMode
                ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                : 'border-slate-200 dark:border-slate-700'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{lang === 'ka' ? 'პრევიუ' : 'Preview'}</span>
          </button>
          {can('template:manage') && (
            <button
              type="button"
              disabled={saving || !activeTpl}
              onClick={handleSaveTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? t.common.loading : t.common.save}</span>
            </button>
          )}
        </div>
      </div>

      {activeTpl && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Toolbox */}
          <div className="xl:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <div>
              <label className="block text-xs font-medium mb-1">{lang === 'ka' ? 'შაბლონის სახელი' : 'Template Name'}</label>
              <input
                value={activeTpl.name}
                onChange={(e) => setActiveTpl({ ...activeTpl, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  setActiveTpl({ ...activeTpl, orientation: 'portrait', width: 900, height: 1200 })
                }
                className={`flex-1 min-w-[140px] py-2 px-2.5 rounded-lg text-xs font-medium border whitespace-nowrap ${
                  activeTpl.orientation === 'portrait'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                {lang === 'ka' ? 'ვერტიკალური' : 'Portrait'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setActiveTpl({ ...activeTpl, orientation: 'landscape', width: 1200, height: 900 })
                }
                className={`flex-1 min-w-[140px] py-2 px-2.5 rounded-lg text-xs font-medium border whitespace-nowrap ${
                  activeTpl.orientation === 'landscape'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                {lang === 'ka' ? 'ჰორიზონტალური' : 'Landscape'}
              </button>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-semibold text-slate-500">{lang === 'ka' ? 'ფონი და დიზაინი' : 'Artwork Background'}</p>
              <input
                ref={bgFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleUploadBg}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => bgFileRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 py-2 px-3 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? 'ფონის ატვირთვა (PNG/JPG)' : 'Upload Artwork (PNG/JPG)'}</span>
              </button>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-500">{lang === 'ka' ? 'ფონის ფერი' : 'Background Color'}</span>
                <input
                  type="color"
                  value={activeTpl.background_color}
                  onChange={(e) => setActiveTpl({ ...activeTpl, background_color: e.target.value })}
                  className="h-8 w-14 rounded border border-slate-300"
                />
              </div>
              {activeTpl.background_url && (
                <button
                  type="button"
                  onClick={() => setActiveTpl({ ...activeTpl, background_url: '' })}
                  className="text-xs text-red-600 hover:underline"
                >
                  {lang === 'ka' ? 'ატვირთული ფონის წაშლა' : 'Clear uploaded background'}
                </button>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-semibold text-slate-500">{lang === 'ka' ? 'ელემენტის დამატება' : 'Add Placeholders'}</p>
              <button
                type="button"
                onClick={() => addElement('qr', '{{qr_code}}')}
                className="w-full flex items-center gap-2 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300"
              >
                <QrCode className="w-4 h-4" />
                <span>+ {'{{qr_code}}'} (QR ზონა)</span>
              </button>
              {PLACEHOLDERS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => addElement('placeholder', p.key, p.sample)}
                  className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span>{p.label}</span>
                  <span className="font-mono text-[10px] text-slate-400">{p.key}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => addElement('text', '', 'VIP LOUNGE ACCESS')}
                className="w-full flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Type className="w-3.5 h-3.5" />
                <span>{lang === 'ka' ? '+ ტექსტი' : '+ Custom Text'}</span>
              </button>
            </div>
          </div>

          {/* Center Interactive Canvas */}
          <div className="xl:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 p-6 flex items-center justify-center overflow-auto">
            {previewMode ? (
              <canvas
                ref={previewCanvasRef}
                data-testid="invitation-preview-canvas"
                style={{
                  width: stageDisplayWidth,
                  height: Math.round(activeTpl.height * stageScale),
                }}
                className="rounded-lg shadow-xl border border-slate-300 dark:border-slate-700"
              />
            ) : (
              <div
                ref={stageRef}
                data-testid="invitation-editor-stage"
                onClick={() => setSelectedElId(null)}
                style={{
                  width: stageDisplayWidth,
                  height: Math.round(activeTpl.height * stageScale),
                  backgroundColor: activeTpl.background_color,
                  backgroundImage: activeTpl.background_url ? `url(${activeTpl.background_url})` : undefined,
                  backgroundSize: isEdgeCropped ? '116%' : 'cover',
                  backgroundPosition: 'center',
                }}
                className="relative rounded-lg shadow-xl overflow-hidden select-none border border-slate-300 dark:border-slate-700 shrink-0"
              >
                {activeTpl.background_url?.includes('design_festival_sunset') && (
                  <div
                    aria-hidden="true"
                    style={{
                      background: 'linear-gradient(135deg, rgba(11, 15, 31, 0.52), rgba(11, 15, 31, 0.72))',
                    }}
                    className="absolute inset-0 pointer-events-none"
                  />
                )}
                {isTicketStub && (
                  <div
                    aria-hidden="true"
                    style={{ left: '68%' }}
                    className="absolute top-3 bottom-3 border-l-2 border-dashed border-slate-400/45 pointer-events-none"
                  />
                )}
                {activeTpl.elements.map((el) => {
                  const isSelected = el.id === selectedElId;
                  return (
                    <div
                      key={el.id}
                      onPointerDown={(e) => startDrag(e, el, 'move')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedElId(el.id);
                      }}
                      style={{
                        left: el.x * stageScale,
                        top: el.y * stageScale,
                        width: el.width * stageScale,
                        height: el.height * stageScale,
                        zIndex: el.z_index,
                      }}
                      className={`absolute cursor-move flex items-center justify-center ${
                        isSelected
                          ? 'ring-2 ring-indigo-500 bg-indigo-500/10'
                          : 'hover:ring-1 hover:ring-slate-400/70'
                      }`}
                    >
                      {el.element_type === 'qr' ? (
                        <div className="w-full h-full bg-white p-1.5 flex items-center justify-center">
                          {sampleQr ? (
                            <img src={sampleQr} alt="QR Placeholder" className="w-full h-full object-contain pointer-events-none" />
                          ) : (
                            <span className="text-xs font-mono text-slate-600">QR</span>
                          )}
                        </div>
                      ) : (
                        <div
                          style={{
                            color: el.color,
                            fontSize: Math.max(10, el.font_size * stageScale),
                            fontWeight: el.font_weight,
                            textAlign: el.align,
                            width: '100%',
                          }}
                          className="px-1 truncate pointer-events-none"
                        >
                          {el.placeholder_key || el.text_content}
                        </div>
                      )}

                      {isSelected && (
                        <div
                          onPointerDown={(e) => startDrag(e, el, 'resize')}
                          title="Resize"
                          className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-sm bg-indigo-600 border border-white cursor-nwse-resize"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Element Inspector */}
          <div className="xl:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <h3 className="text-sm font-bold">{lang === 'ka' ? 'ელემენტის პარამეტრები' : 'Element Inspector'}</h3>
            {!selectedEl ? (
              <p className="text-xs text-slate-500">
                {lang === 'ka' ? 'აირჩიეთ ელემენტი კანვასზე რედაქტირებისთვის' : 'Select an element on the canvas to edit'}
              </p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="font-mono text-indigo-600 dark:text-indigo-400 font-semibold">
                  {selectedEl.placeholder_key || selectedEl.element_type}
                </div>

                {selectedEl.element_type !== 'qr' && (
                  <div>
                    <label className="block font-medium mb-1">{lang === 'ka' ? 'ტექსტი / ნიმუში' : 'Text / Fallback'}</label>
                    <input
                      value={selectedEl.text_content}
                      onChange={(e) => updateSelectedEl({ text_content: e.target.value })}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-500 mb-1">X</label>
                    <input
                      type="number"
                      value={Math.round(selectedEl.x)}
                      onChange={(e) => updateSelectedEl({ x: num(e.target.value) })}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Y</label>
                    <input
                      type="number"
                      value={Math.round(selectedEl.y)}
                      onChange={(e) => updateSelectedEl({ y: num(e.target.value) })}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">W</label>
                    <input
                      type="number"
                      value={Math.round(selectedEl.width)}
                      onChange={(e) =>
                        updateSelectedEl({
                          width: num(e.target.value),
                          ...(selectedEl.element_type === 'qr' ? { height: num(e.target.value) } : {}),
                        })
                      }
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">H</label>
                    <input
                      type="number"
                      value={Math.round(selectedEl.height)}
                      onChange={(e) => updateSelectedEl({ height: num(e.target.value) })}
                      className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono"
                    />
                  </div>
                </div>

                {selectedEl.element_type !== 'qr' && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-slate-500 mb-1">{lang === 'ka' ? 'ზომა (px)' : 'Font Size'}</label>
                        <input
                          type="number"
                          min={10}
                          max={120}
                          value={selectedEl.font_size}
                          onChange={(e) => updateSelectedEl({ font_size: num(e.target.value) })}
                          className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-500 mb-1">{lang === 'ka' ? 'ფერი' : 'Color'}</label>
                        <input
                          type="color"
                          value={selectedEl.color}
                          onChange={(e) => updateSelectedEl({ color: e.target.value })}
                          className="w-full h-7 rounded border border-slate-300"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">{lang === 'ka' ? 'განლაგება' : 'Align'}</label>
                      <div className="grid grid-cols-3 gap-1">
                        {(['left', 'center', 'right'] as const).map((a) => (
                          <button
                            key={a}
                            type="button"
                            onClick={() => updateSelectedEl({ align: a })}
                            className={`py-1 rounded border capitalize ${
                              selectedEl.align === a
                                ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {a}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                <button
                  type="button"
                  onClick={deleteSelectedEl}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-600 py-2 hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t.common.delete}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
