/**
 * Conservative page complexity classifier (Precision > Recall).
 * Keeps every page with any meaningful content (text, tables, photos, stamps,
 * small markings) at 'high' by default, and only demotes truly blank/empty
 * pages to 'low'. Users can still adjust any page manually in the UI.
 */

export function classifyCanvas(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width, height } = canvas;
  if (!ctx || width === 0 || height === 0) {
    return { tier: 'high', nonWhiteRatio: 1, edgeDensity: 1 };
  }

  const { data } = ctx.getImageData(0, 0, width, height);
  const totalPixels = width * height;
  let nonWhiteCount = 0;
  let edgeCount = 0;

  const lum = new Uint8Array(totalPixels);
  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const y = (r * 77 + g * 150 + b * 29) >> 8;
    lum[i] = y;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC - minC;
    if (y < 235 || sat > 20) {
      nonWhiteCount++;
    }
  }

  for (let y = 0; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width - 1; x++) {
      const idx = rowOffset + x;
      const dx = Math.abs(lum[idx] - lum[idx + 1]);
      const dy = Math.abs(lum[idx] - lum[idx + width]);
      if (dx > 26 || dy > 26) {
        edgeCount++;
      }
    }
  }

  const nonWhiteRatio = nonWhiteCount / totalPixels;
  const edgeDensity = edgeCount / totalPixels;

  // Only truly blank / solid-background pages are auto-assigned to 'low'.
  // Any page with text, photos, stamps, or markings stays 'high'.
  let tier = 'high';
  if (nonWhiteRatio < 0.006 && edgeDensity < 0.004) {
    tier = 'low';
  }

  return {
    tier,
    nonWhiteRatio: Math.round(nonWhiteRatio * 1000) / 1000,
    edgeDensity: Math.round(edgeDensity * 1000) / 1000,
  };
}
