/**
 * Deterministic client-side PDF compressor using pdfjs-dist + pdf-lib.
 *
 * Pipeline:
 * 1. Render each page to RGB Canvas via PDF.js (handles scans and multi-tile PDFs).
 * 2. Encode each page as baseline JPEG via Canvas at 3-tier quality presets (up to 6 steps).
 * 3. Assemble output PDF directly via pdf-lib embedJpg() (raw /DCTDecode stream, zero bloat).
 * 4. Guarantee 100% preservation of page count, order, and dimensions.
 */

import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
import {
  PRESETS,
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_SEC,
  MAX_CACHED_BASE_PAGES,
  computeRenderScale,
  bytesToMbNumber,
} from './presets.js';
import { classifyCanvas } from './classifier.js';
import { buildCompressedFilename } from './filename.js';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

async function canvasToJpegBytes(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Не удалось закодировать страницу в JPEG'));
          return;
        }
        try {
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        } catch (err) {
          reject(err);
        }
      },
      'image/jpeg',
      quality
    );
  });
}

function resizeCanvas(sourceCanvas, targetW, targetH) {
  const dst = createCanvas(targetW, targetH);
  const ctx = dst.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dst.width, dst.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, dst.width, dst.height);
  return dst;
}

async function renderPageToCanvas(pdfDoc, pageNumber1Based, targetDpi) {
  const page = await pdfDoc.getPage(pageNumber1Based);
  const baseViewport = page.getViewport({ scale: 1.0 });
  const wPt = baseViewport.width;
  const hPt = baseViewport.height;
  const scale = computeRenderScale(wPt, hPt, targetDpi);
  const viewport = page.getViewport({ scale });

  const canvas = createCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    intent: 'print',
  }).promise;

  page.cleanup();
  return { canvas, wPt, hPt };
}

async function openPdfChecked(arrayBuffer) {
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer.slice(0)),
      useSystemFonts: true,
      disableFontFace: false,
    });
    const doc = await loadingTask.promise;
    if (!doc || doc.numPages === 0) {
      if (doc) await doc.destroy();
      return {
        doc: null,
        error: {
          status: 'error',
          errorCode: 'empty_pdf',
          message: 'PDF-файл не содержит страниц (0 страниц).',
        },
      };
    }
    return { doc, error: null };
  } catch (err) {
    const name = String(err?.name || '');
    const msg = String(err?.message || '').toLowerCase();
    if (name === 'PasswordException' || msg.includes('password') || msg.includes('encrypt')) {
      return {
        doc: null,
        error: {
          status: 'error',
          errorCode: 'encrypted',
          message: 'Файл защищён паролем. Снятие пароля не поддерживается.',
        },
      };
    }
    return {
      doc: null,
      error: {
        status: 'error',
        errorCode: 'corrupted',
        message: `Не удалось открыть PDF (файл повреждён или имеет неподдерживаемый формат).`,
      },
    };
  }
}

/**
 * Inspect a PDF: check encryption/emptiness/size, build thumbnails, and auto-classify tiers.
 */
export async function inspectPdf(file, maxBytes = DEFAULT_MAX_BYTES, onProgress = null) {
  const arrayBuffer = await file.arrayBuffer();
  const { doc, error } = await openPdfChecked(arrayBuffer);
  if (error) {
    return {
      ...error,
      originalBytes: file.size,
      originalMb: bytesToMbNumber(file.size),
      maxBytes,
      maxMb: bytesToMbNumber(maxBytes),
    };
  }

  try {
    const pageCount = doc.numPages;
    const origBytes = file.size;
    const pages = [];

    for (let p = 1; p <= pageCount; p++) {
      if (onProgress) {
        onProgress({
          stage: 'inspect',
          page: p,
          totalPages: pageCount,
          text: `Анализ страниц: ${p} из ${pageCount}…`,
        });
      }

      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1.0 });
      const thumbScale = Math.min(560 / Math.max(vp1.width, 1), 780 / Math.max(vp1.height, 1));
      const vp = page.getViewport({ scale: Math.max(thumbScale, 0.2) });

      const canvas = createCanvas(vp.width, vp.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();

      const analysis = classifyCanvas(canvas);
      const thumbUrl = canvas.toDataURL('image/jpeg', 0.84);
      canvas.width = 0;
      canvas.height = 0;

      pages.push({
        pageNumber: p,
        tier: pageCount <= 2 ? 'high' : analysis.tier,
        autoTier: pageCount <= 2 ? 'high' : analysis.tier,
        thumbUrl,
      });

      if (p % 4 === 0) await yieldToMain();
    }

    return {
      status: origBytes <= maxBytes ? 'already_under_limit' : 'needs_compression',
      pageCount,
      originalBytes: origBytes,
      originalMb: bytesToMbNumber(origBytes),
      maxBytes,
      maxMb: bytesToMbNumber(maxBytes),
      pages,
    };
  } finally {
    await doc.destroy();
  }
}

/**
 * Assemble a PDF from raw JPEG byte arrays using pdf-lib (/DCTDecode, zero re-encoding).
 */
async function buildPdfFromJpegs(pageEntries) {
  const { PDFDocument } = window.PDFLib;
  const pdfDoc = await PDFDocument.create();

  for (const entry of pageEntries) {
    const jpgImage = await pdfDoc.embedJpg(entry.jpegBytes);
    const page = pdfDoc.addPage([entry.wPt, entry.hPt]);
    page.drawImage(jpgImage, {
      x: 0,
      y: 0,
      width: entry.wPt,
      height: entry.hPt,
    });
  }

  return pdfDoc.save({ useObjectStreams: true });
}

/**
 * Compress PDF targeting <= maxBytes using up to 6 progressive presets and per-page tiers.
 */
export async function compressPdf(file, options = {}, onProgress = null) {
  const startMs = performance.now();
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutSec = options.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const force = Boolean(options.force);
  const tiersByPage = options.tiersByPage || {}; // { 1: 'high', 2: 'medium', ... }

  const origBytes = file.size;
  if (origBytes <= maxBytes && !force) {
    return {
      status: 'already_under_limit',
      originalBytes: origBytes,
      originalMb: bytesToMbNumber(origBytes),
      maxBytes,
      maxMb: bytesToMbNumber(maxBytes),
    };
  }

  const arrayBuffer = await file.arrayBuffer();
  const { doc, error } = await openPdfChecked(arrayBuffer);
  if (error) {
    return {
      ...error,
      originalBytes: origBytes,
      originalMb: bytesToMbNumber(origBytes),
      maxBytes,
      maxMb: bytesToMbNumber(maxBytes),
    };
  }

  const baseRenders = new Map();
  try {
    const pageCount = doc.numPages;
    const getTier = (p1) => tiersByPage[p1] || 'high';
    const useCache = pageCount <= MAX_CACHED_BASE_PAGES;

    if (useCache) {
      const firstPreset = PRESETS[0].tiers;
      for (let p = 1; p <= pageCount; p++) {
        if ((performance.now() - startMs) / 1000 > timeoutSec) {
          return {
            status: 'timeout',
            pageCount,
            originalBytes: origBytes,
            originalMb: bytesToMbNumber(origBytes),
            maxBytes,
            maxMb: bytesToMbNumber(maxBytes),
            elapsedSec: Math.round(((performance.now() - startMs) / 1000) * 10) / 10,
            message: `Превышен лимит времени (${timeoutSec} с) при рендеринге страниц.`,
          };
        }

        if (onProgress) {
          onProgress({
            stage: 'render',
            page: p,
            totalPages: pageCount,
            percent: Math.round((p / pageCount) * 45),
            text: `Подготовка страниц: ${p} из ${pageCount}…`,
          });
        }

        const baseDpi = firstPreset[getTier(p)].dpi;
        const rendered = await renderPageToCanvas(doc, p, baseDpi);
        baseRenders.set(p, { ...rendered, baseDpi });
        if (p % 2 === 0) await yieldToMain();
      }
    }

    let bestBytes = null;
    let winningPdfBytes = null;
    let winningPreset = null;
    let winningPresetIndex = null;
    let presetsTried = 0;

    for (let idx = 0; idx < PRESETS.length; idx++) {
      const preset = PRESETS[idx];
      const elapsed = (performance.now() - startMs) / 1000;
      if (elapsed > timeoutSec) {
        return {
          status: 'timeout',
          pageCount,
          originalBytes: origBytes,
          originalMb: bytesToMbNumber(origBytes),
          bestBytes,
          bestMb: bestBytes != null ? bytesToMbNumber(bestBytes) : null,
          maxBytes,
          maxMb: bytesToMbNumber(maxBytes),
          presetsTried,
          elapsedSec: Math.round(elapsed * 10) / 10,
          message: `Превышен лимит времени (${timeoutSec} с).`,
        };
      }

      presetsTried = idx + 1;
      const pageEntries = [];

      for (let p = 1; p <= pageCount; p++) {
        if ((p & 3) === 0 && (performance.now() - startMs) / 1000 > timeoutSec) {
          return {
            status: 'timeout',
            pageCount,
            originalBytes: origBytes,
            originalMb: bytesToMbNumber(origBytes),
            bestBytes,
            bestMb: bestBytes != null ? bytesToMbNumber(bestBytes) : null,
            maxBytes,
            maxMb: bytesToMbNumber(maxBytes),
            presetsTried,
            elapsedSec: Math.round(((performance.now() - startMs) / 1000) * 10) / 10,
            message: `Превышен лимит времени (${timeoutSec} с).`,
          };
        }

        if (onProgress) {
          const basePct = useCache ? 45 : 5;
          const stepSpan = (100 - basePct) / PRESETS.length;
          const pct = Math.min(98, Math.round(basePct + idx * stepSpan + (p / pageCount) * stepSpan));
          onProgress({
            stage: 'compress',
            presetIndex: presetsTried,
            totalPresets: PRESETS.length,
            page: p,
            totalPages: pageCount,
            percent: pct,
            text: `Пресет ${presetsTried}/${PRESETS.length}: страница ${p} из ${pageCount}…`,
          });
        }

        const { dpi: targetDpi, quality } = preset.tiers[getTier(p)];
        let workingCanvas;
        let ownsCanvas = false;
        let wPt;
        let hPt;

        if (useCache) {
          const cached = baseRenders.get(p);
          wPt = cached.wPt;
          hPt = cached.hPt;
          if (targetDpi < cached.baseDpi) {
            const ratio = targetDpi / cached.baseDpi;
            workingCanvas = resizeCanvas(
              cached.canvas,
              Math.max(1, Math.round(cached.canvas.width * ratio)),
              Math.max(1, Math.round(cached.canvas.height * ratio))
            );
            ownsCanvas = true;
          } else {
            workingCanvas = cached.canvas;
          }
        } else {
          const rendered = await renderPageToCanvas(doc, p, targetDpi);
          workingCanvas = rendered.canvas;
          wPt = rendered.wPt;
          hPt = rendered.hPt;
          ownsCanvas = true;
        }

        const jpegBytes = await canvasToJpegBytes(workingCanvas, quality);
        if (ownsCanvas) {
          workingCanvas.width = 0;
          workingCanvas.height = 0;
        }

        pageEntries.push({ jpegBytes, wPt, hPt });
        if (p % 3 === 0) await yieldToMain();
      }

      const pdfBytes = await buildPdfFromJpegs(pageEntries);
      const pdfSize = pdfBytes.length;

      if (bestBytes === null || pdfSize < bestBytes) {
        bestBytes = pdfSize;
      }

      if (pdfSize <= maxBytes) {
        winningPdfBytes = pdfBytes;
        winningPreset = preset;
        winningPresetIndex = presetsTried;
        break;
      }
    }

    const elapsedSec = Math.round(((performance.now() - startMs) / 1000) * 10) / 10;

    if (!winningPdfBytes) {
      return {
        status: 'cannot_fit',
        pageCount,
        originalBytes: origBytes,
        originalMb: bytesToMbNumber(origBytes),
        bestBytes,
        bestMb: bytesToMbNumber(bestBytes || 0),
        maxBytes,
        maxMb: bytesToMbNumber(maxBytes),
        presetsTried,
        elapsedSec,
        message:
          'Не удалось уложиться в заданный лимит даже на минимально читаемом пресете без потери разборчивости. Попробуйте разделить документ на части или увеличить лимит.',
      };
    }

    const outputName = await buildCompressedFilename(file.name, `${file.size}:${file.lastModified}`);
    const outputBlob = new Blob([winningPdfBytes], { type: 'application/pdf' });

    return {
      status: 'ok',
      pageCount,
      originalBytes: origBytes,
      originalMb: bytesToMbNumber(origBytes),
      compressedBytes: winningPdfBytes.length,
      compressedMb: bytesToMbNumber(winningPdfBytes.length),
      maxBytes,
      maxMb: bytesToMbNumber(maxBytes),
      presetUsed: winningPreset.id,
      presetLabel: winningPreset.label,
      presetIndex: winningPresetIndex,
      presetsTried,
      elapsedSec,
      outputName,
      outputBlob,
      outputBytes: winningPdfBytes,
    };
  } finally {
    for (const cached of baseRenders.values()) {
      cached.canvas.width = 0;
      cached.canvas.height = 0;
    }
    baseRenders.clear();
    await doc.destroy();
  }
}

/**
 * Render a specific 1-based page from a PDF Uint8Array for readability inspection.
 */
export async function renderPreviewPage(pdfBytes, pageNumber1Based, dpi = 160) {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(pdfBytes.slice(0)) });
  const doc = await loadingTask.promise;
  try {
    const safePage = Math.max(1, Math.min(pageNumber1Based, doc.numPages));
    const { canvas } = await renderPageToCanvas(doc, safePage, dpi);
    const dataUrl = canvas.toDataURL('image/png');
    const width = canvas.width;
    const height = canvas.height;
    canvas.width = 0;
    canvas.height = 0;
    return { dataUrl, width, height, pageNumber: safePage, totalPages: doc.numPages };
  } finally {
    await doc.destroy();
  }
}

/**
 * Render a specific 1-based page from the original uploaded File at high clarity
 * for zoomed inspection in the page-tier selector.
 */
export async function renderOriginalPageZoom(file, pageNumber1Based, dpi = 180) {
  const buf = await file.arrayBuffer();
  return renderPreviewPage(new Uint8Array(buf), pageNumber1Based, dpi);
}
