import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  InvitationPassPayload,
  InvitationTemplate,
  generateSingleInvitationPng,
} from '../lib/invitationRenderer';

let sharedSampleQrPromise: Promise<string> | null = null;
function getSampleQr(): Promise<string> {
  if (!sharedSampleQrPromise) {
    sharedSampleQrPromise = QRCode.toDataURL('EF1.SAMPLE_PREVIEW.SIGNATURE', {
      margin: 1,
      width: 240,
    });
  }
  return sharedSampleQrPromise;
}

export const TemplateLiveThumb: React.FC<{
  template: InvitationTemplate;
  pass?: Partial<InvitationPassPayload>;
  className?: string;
}> = ({ template, pass, className = '' }) => {
  const [src, setSrc] = useState<string>('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const sampleQr = pass?.qrDataUrl || (await getSampleQr());
        const png = await generateSingleInvitationPng(template, {
          event_name: pass?.event_name || 'EVENTFLOW 2027',
          venue_name: pass?.venue_name || 'Main Arena',
          start_at: pass?.start_at || '2027-08-15T18:00:00',
          guest_name: pass?.guest_name || 'გიორგი ბერიძე',
          category_name: pass?.category_name || 'VIP Invitation',
          ticket_number: pass?.ticket_number || 'EF-1001',
          allowed_admissions: pass?.allowed_admissions ?? 1,
          qrDataUrl: sampleQr,
        });
        if (active) setSrc(png);
      } catch {
        // ignore thumbnail render failure
      }
    })();
    return () => {
      active = false;
    };
  }, [
    template,
    pass?.event_name,
    pass?.venue_name,
    pass?.start_at,
    pass?.guest_name,
    pass?.category_name,
    pass?.ticket_number,
    pass?.allowed_admissions,
    pass?.qrDataUrl,
  ]);

  if (!src) {
    return (
      <div
        className={`flex items-center justify-center rounded-lg bg-slate-900/10 dark:bg-slate-800/50 text-[11px] text-slate-400 ${className}`}
        style={{ aspectRatio: `${template.width} / ${template.height}` }}
      >
        ...
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={template.name}
      className={`w-full h-auto rounded-lg object-contain ${className}`}
    />
  );
};
