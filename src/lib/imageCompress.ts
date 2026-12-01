/**
 * Cover photos: centre-crop to the exact aspect ratio and save at exactly
 * width×height (e.g. 1800×600), so every event cover looks the same.
 */
export async function cropImageFile(file: File, width: number, height: number, maxBytes = 650_000): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('აირჩიეთ სურათის ფაილი (JPG ან PNG)');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('სურათი ვერ წაიკითხა'));
      i.src = url;
    });
    const target = width / height;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (sw / sh > target) sw = Math.round(sh * target);
    else sh = Math.round(sw / target);
    const sx = Math.round((img.naturalWidth - sw) / 2);
    const sy = Math.round((img.naturalHeight - sh) / 2);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('სურათის დამუშავება ვერ მოხერხდა');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
    for (const quality of [0.9, 0.85, 0.78, 0.7, 0.62, 0.55]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= maxBytes) return dataUrl;
    }
    return canvas.toDataURL('image/jpeg', 0.5);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Shrinks an uploaded design image so it can be stored inside a Firestore
 * document (max 1 MiB per document) — no Firebase Storage / Blaze plan needed.
 * Keeps the longest side ≤ maxSide and lowers JPEG quality until it fits.
 * PNGs with transparency are flattened onto white only if they must be JPEG.
 */
export async function compressImageFile(file: File, opts: { maxSide?: number; maxBytes?: number } = {}): Promise<string> {
  const maxSide = opts.maxSide ?? 1800;
  const maxBytes = opts.maxBytes ?? 650_000; // leaves room for the design's text/QR elements
  if (!file.type.startsWith('image/')) throw new Error('აირჩიეთ სურათის ფაილი (JPG ან PNG)');

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('სურათი ვერ წაიკითხა'));
      i.src = url;
    });
    let scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('სურათის დამუშავება ვერ მოხერხდა');

    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.82, 0.74, 0.66, 0.58]) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        if (dataUrl.length <= maxBytes) return dataUrl;
      }
      scale *= 0.8;
    }
    throw new Error('სურათი ძალიან დიდია — სცადეთ უფრო მცირე ფაილი');
  } finally {
    URL.revokeObjectURL(url);
  }
}
