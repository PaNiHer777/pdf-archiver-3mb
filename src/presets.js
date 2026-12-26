/**
 * Progressive 6-preset, 3-tier PDF compression configuration.
 * Mirrors scripts/compress_pdf.py deterministically.
 */

export const DEFAULT_MAX_BYTES = 2_900_000;
export const DEFAULT_TIMEOUT_SEC = 60;
export const MAX_CACHED_BASE_PAGES = 30;

export const TIER_LABELS = {
  high: 'Высокое',
  medium: 'Среднее',
  low: 'Низкое',
};

export const TIER_DESCRIPTIONS = {
  high: 'Мелкий текст, таблицы, фото, коды',
  medium: 'Крупный текст, штампы, обложки',
  low: 'Пустые или фоновые страницы',
};

/**
 * Up to 6 progressive presets from high clarity down to minimum readable.
 * Each tier maps to { dpi, quality } where quality is 0..1 for Canvas JPEG.
 */
export const PRESETS = [
  {
    id: 'preset_1_high_clarity',
    label: 'Пресет 1 — Высокая чёткость',
    tiers: {
      high: { dpi: 200, quality: 0.82 },
      medium: { dpi: 150, quality: 0.70 },
      low: { dpi: 100, quality: 0.50 },
    },
  },
  {
    id: 'preset_2_balanced',
    label: 'Пресет 2 — Сбалансированный',
    tiers: {
      high: { dpi: 180, quality: 0.75 },
      medium: { dpi: 130, quality: 0.62 },
      low: { dpi: 90, quality: 0.42 },
    },
  },
  {
    id: 'preset_3_standard',
    label: 'Пресет 3 — Стандартный',
    tiers: {
      high: { dpi: 160, quality: 0.68 },
      medium: { dpi: 115, quality: 0.55 },
      low: { dpi: 80, quality: 0.35 },
    },
  },
  {
    id: 'preset_4_compact',
    label: 'Пресет 4 — Компактный',
    tiers: {
      high: { dpi: 145, quality: 0.60 },
      medium: { dpi: 100, quality: 0.48 },
      low: { dpi: 72, quality: 0.30 },
    },
  },
  {
    id: 'preset_5_tight',
    label: 'Пресет 5 — Плотный',
    tiers: {
      high: { dpi: 130, quality: 0.52 },
      medium: { dpi: 90, quality: 0.40 },
      low: { dpi: 65, quality: 0.25 },
    },
  },
  {
    id: 'preset_6_min_readable',
    label: 'Пресет 6 — Минимально читаемый',
    tiers: {
      high: { dpi: 115, quality: 0.45 },
      medium: { dpi: 80, quality: 0.34 },
      low: { dpi: 60, quality: 0.22 },
    },
  },
];

/**
 * Compute render scale with a safety cap for abnormally large MediaBoxes (~13 inches).
 */
export function computeRenderScale(pageWPt, pageHPt, targetDpi) {
  let scale = targetDpi / 72.0;
  const maxSidePx = Math.floor(targetDpi * 13.0);
  const longestPt = Math.max(pageWPt, pageHPt, 1.0);
  if (longestPt * scale > maxSidePx) {
    scale = maxSidePx / longestPt;
  }
  return Math.max(scale, 0.1);
}

/**
 * Format bytes as megabytes (decimal MB, matching compress_pdf.py).
 */
export function formatMb(bytes) {
  return (bytes / 1_000_000).toFixed(2).replace('.', ',');
}

export function bytesToMbNumber(bytes) {
  return Math.round((bytes / 1_000_000) * 100) / 100;
}
