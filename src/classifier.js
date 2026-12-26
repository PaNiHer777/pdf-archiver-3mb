/**
 * Automatic page complexity classifier (Precision > Recall).
 * Analyzes a fast low-resolution render of a page:
 * - Blank / background pages -> 'low'
 * - Sparse pages (covers, large text, simple graphics) -> 'medium'
 * - Dense text, small print, tables, photos, codes -> 'high' (safe default)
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

  // Compute luminance and horizontal/vertical contrast on every pixel.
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
    if (y < 235 || sat > 22) {
      nonWhiteCount++;
    }
  }

  for (let y = 0; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width - 1; x++) {
      const idx = rowOffset + x;
      const dx = Math.abs(lum[idx] - lum[idx + 1]);
      const dy = Math.abs(lum[idx] - lum[idx + width]);
      if (dx > 28 || dy > 28) {
        edgeCount++;
      }
    }
  }

  const nonWhiteRatio = nonWhiteCount / totalPixels;
  const edgeDensity = edgeCount / totalPixels;

  // Precision > Recall: only demote when clearly blank or clearly sparse.
  let tier = 'high';
  if (nonWhiteRatio < 0.008 && edgeDensity < 0.005) {
    tier = 'low';
  } else if (edgeDensity < 0.022 && nonWhiteRatio < 0.16) {
    tier = 'medium';
  }

  return {
    tier,
    nonWhiteRatio: Math.round(nonWhiteRatio * 1000) / 1000,
    edgeDensity: Math.round(edgeDensity * 1000) / 1000,
  };
}
