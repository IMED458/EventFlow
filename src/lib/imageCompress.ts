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
