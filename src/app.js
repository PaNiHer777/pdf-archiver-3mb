import { DEFAULT_MAX_BYTES, TIER_LABELS, formatMb } from './presets.js';
import { isAlreadyCompressedName } from './filename.js';
import {
  inspectPdf,
  compressPdf,
  renderPreviewPage,
  renderOriginalPageZoom,
} from './compressor.js';

const state = {
  maxBytes: DEFAULT_MAX_BYTES,
  forceCompress: false,
  items: [],
  isProcessingQueue: false,
  activeTiersItemId: null,
  draftTiers: {},
  gridSize: 'large',
  zoomPage: {
    page: 1,
    totalPages: 1,
  },
  preview: {
    itemId: null,
    page: 1,
    totalPages: 1,
    zoomed: false,
  },
};

let nextId = 1;

// DOM references
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const presetButtons = Array.from(document.querySelectorAll('.pill-btn'));
const customLimitInput = document.getElementById('customLimitInput');
const forceCompressCheckbox = document.getElementById('forceCompressCheckbox');
const resultsSection = document.getElementById('resultsSection');
const resultsBody = document.getElementById('resultsBody');
const summaryCounter = document.getElementById('summaryCounter');
const downloadZipBtn = document.getElementById('downloadZipBtn');
const clearAllBtn = document.getElementById('clearAllBtn');

// Tiers Modal
const tiersModal = document.getElementById('tiersModal');
const tiersGrid = document.getElementById('tiersGrid');
const sizeButtons = Array.from(document.querySelectorAll('.size-btn'));
const setAllHighBtn = document.getElementById('setAllHighBtn');
const resetAutoTiersBtn = document.getElementById('resetAutoTiersBtn');
const applyTiersBtn = document.getElementById('applyTiersBtn');

// Original Page Zoom Modal
const pageZoomModal = document.getElementById('pageZoomModal');
const pageZoomSubtitle = document.getElementById('pageZoomSubtitle');
const zoomPrevBtn = document.getElementById('zoomPrevBtn');
const zoomNextBtn = document.getElementById('zoomNextBtn');
const zoomPageLabel = document.getElementById('zoomPageLabel');
const zoomTierButtons = Array.from(document.querySelectorAll('[data-zoom-tier]'));
const zoomLoading = document.getElementById('zoomLoading');
const zoomImage = document.getElementById('zoomImage');

// Preview Modal
const previewModal = document.getElementById('previewModal');
const previewModalSubtitle = document.getElementById('previewModalSubtitle');
const prevPageBtn = document.getElementById('prevPageBtn');
const nextPageBtn = document.getElementById('nextPageBtn');
const previewPageLabel = document.getElementById('previewPageLabel');
const toggleZoomBtn = document.getElementById('toggleZoomBtn');
const boostPageBtn = document.getElementById('boostPageBtn');
const previewLoading = document.getElementById('previewLoading');
const previewImage = document.getElementById('previewImage');
const previewDownloadBtn = document.getElementById('previewDownloadBtn');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

function getItem(id) {
  return state.items.find((it) => it.id === id) || null;
}

function setLimitBytes(bytes) {
  state.maxBytes = Math.max(300_000, Math.round(bytes));
  customLimitInput.value = (state.maxBytes / 1_000_000).toFixed(2).replace(/\.00$/, '');
  presetButtons.forEach((btn) => {
    const val = Number(btn.dataset.maxBytes);
    btn.classList.toggle('active', val === state.maxBytes);
  });
}

function addFiles(fileList) {
  const incoming = Array.from(fileList || []);
  let added = 0;

  for (const file of incoming) {
    const isPdf =
      file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (!isPdf) continue;

    const alreadyCompressed = isAlreadyCompressedName(file.name);
    state.items.push({
      id: nextId++,
      file,
      status: alreadyCompressed && !state.forceCompress ? 'skipped_compressed' : 'queued',
      progressPercent: 0,
      progressText: 'В очереди…',
      pageCount: null,
      originalBytes: file.size,
      compressedBytes: null,
      bestBytes: null,
      presetLabel: null,
      pages: [], // [{ pageNumber, tier, autoTier, thumbUrl }]
      tiersByPage: {},
      outputName: null,
      outputBlob: null,
      outputBytes: null,
      message: alreadyCompressed && !state.forceCompress
        ? 'Файл уже имеет суффикс _compressed.pdf и пропущен.'
        : null,
    });
    added++;
  }

  if (added > 0) {
    renderTable();
    processQueue();
  }
}

async function processItem(item, forceOverride = null) {
  const force = forceOverride !== null ? forceOverride : state.forceCompress;

  try {
    // Step 1: Inspect if not yet inspected
    if (!item.pages.length || item.pageCount === null) {
      item.status = 'inspecting';
      item.progressPercent = 10;
      item.progressText = 'Проверка PDF…';
      item.message = null;
      renderTable();

      const insp = await inspectPdf(item.file, state.maxBytes, (p) => {
        item.progressText = p.text;
        item.progressPercent = Math.min(25, Math.round((p.page / p.totalPages) * 25));
        renderTable();
      });

      if (insp.status === 'error') {
        item.status = 'error';
        item.message = insp.message;
        renderTable();
        return;
      }

      item.pageCount = insp.pageCount;
      item.pages = insp.pages;
      item.tiersByPage = {};
      for (const pg of insp.pages) {
        item.tiersByPage[pg.pageNumber] = pg.tier;
      }

      if (insp.status === 'already_under_limit' && !force) {
        item.status = 'already_under_limit';
        item.compressedBytes = null;
        item.outputBlob = null;
        item.outputBytes = null;
        item.message = `Уже меньше лимита (${formatMb(state.maxBytes)} МБ).`;
        renderTable();
        return;
      }
    }

    // Step 2: Compress
    item.status = 'compressing';
    item.progressPercent = 25;
    item.progressText = 'Запуск сжатия…';
    item.message = null;
    renderTable();

    const res = await compressPdf(
      item.file,
      {
        maxBytes: state.maxBytes,
        force,
        tiersByPage: item.tiersByPage,
      },
      (p) => {
        item.progressPercent = p.percent ?? item.progressPercent;
        item.progressText = p.text || 'Сжатие…';
        renderTable();
      }
    );

    if (res.status === 'ok') {
      item.status = 'ok';
      item.compressedBytes = res.compressedBytes;
      item.bestBytes = res.compressedBytes;
      item.presetLabel = res.presetLabel;
      item.outputName = res.outputName;
      item.outputBlob = res.outputBlob;
      item.outputBytes = res.outputBytes;
      item.message = `${res.presetLabel} · ${res.elapsedSec} с`;
    } else if (res.status === 'already_under_limit') {
      item.status = 'already_under_limit';
      item.message = `Уже меньше лимита (${formatMb(state.maxBytes)} МБ).`;
    } else if (res.status === 'cannot_fit') {
      item.status = 'cannot_fit';
      item.bestBytes = res.bestBytes;
      item.outputBlob = null;
      item.outputBytes = null;
      item.message = `Минимум: ${formatMb(res.bestBytes)} МБ (лимит ${formatMb(state.maxBytes)} МБ). Разделите файл или увеличьте лимит.`;
    } else if (res.status === 'timeout') {
      item.status = 'timeout';
      item.bestBytes = res.bestBytes ?? null;
      item.message = res.message;
    } else {
      item.status = 'error';
      item.message = res.message || 'Ошибка при сжатии файла.';
    }
  } catch (err) {
    item.status = 'error';
    item.message = `Непредвиденная ошибка: ${err?.message || err}`;
  }

  renderTable();
}

async function processQueue() {
  if (state.isProcessingQueue) return;
  state.isProcessingQueue = true;

  try {
    while (true) {
      const next = state.items.find((it) => it.status === 'queued');
      if (!next) break;
      await processItem(next);
    }
  } finally {
    state.isProcessingQueue = false;
    renderTable();
  }
}

function renderStatusCell(item) {
  if (item.status === 'queued') {
    return `<span class="status-badge status-working">В очереди</span>`;
  }
  if (item.status === 'inspecting' || item.status === 'compressing') {
    return `
      <span class="status-badge status-working">${
        item.status === 'inspecting' ? 'Анализ…' : 'Сжатие…'
      }</span>
      <div class="progress-wrap">
        <div class="progress-bar-bg">
          <div class="progress-bar-fill" style="width: ${item.progressPercent}%"></div>
        </div>
        <div class="progress-text">${escapeHtml(item.progressText)}</div>
      </div>
    `;
  }
  if (item.status === 'ok') {
    return `
      <span class="status-badge status-ok">Сжат</span>
      <div class="status-note">${escapeHtml(item.message || '')}</div>
    `;
  }
  if (item.status === 'already_under_limit') {
    return `
      <span class="status-badge status-under">Уже в лимите</span>
      <div class="status-note">${escapeHtml(item.message || '')}</div>
    `;
  }
  if (item.status === 'skipped_compressed') {
    return `
      <span class="status-badge status-under">Пропущен</span>
      <div class="status-note">${escapeHtml(item.message || '')}</div>
    `;
  }
  if (item.status === 'cannot_fit' || item.status === 'timeout') {
    return `
      <span class="status-badge status-warn">${
        item.status === 'cannot_fit' ? 'Не поместился' : 'Таймаут'
      }</span>
      <div class="status-note">${escapeHtml(item.message || '')}</div>
    `;
  }
  return `
    <span class="status-badge status-error">Ошибка</span>
    <div class="status-note">${escapeHtml(item.message || '')}</div>
  `;
}

function renderSizeCell(item) {
  const orig = `${formatMb(item.originalBytes)} МБ`;
  if (item.status === 'ok' && item.compressedBytes != null) {
    const comp = `${formatMb(item.compressedBytes)} МБ`;
    const pct = Math.round((1 - item.compressedBytes / Math.max(item.originalBytes, 1)) * 100);
    const pctHtml = pct > 0 ? `<span class="size-savings">-${pct}%</span>` : '';
    return `${orig} → <strong>${comp}</strong>${pctHtml}`;
  }
  if (item.status === 'cannot_fit' && item.bestBytes != null) {
    return `${orig} → <span style="color:var(--warn)">мин. ${formatMb(item.bestBytes)} МБ</span>`;
  }
  return orig;
}

function renderActionsCell(item) {
  const busy = item.status === 'inspecting' || item.status === 'compressing';
  const buttons = [];

  if (item.status === 'ok' && item.outputBlob) {
    buttons.push(
      `<button type="button" class="btn btn-sm btn-primary" data-action="download" data-id="${item.id}">Скачать</button>`
    );
    buttons.push(
      `<button type="button" class="btn btn-sm btn-secondary" data-action="preview" data-id="${item.id}">Проверить</button>`
    );
  }

  if (item.pages.length > 0 && !busy) {
    buttons.push(
      `<button type="button" class="btn btn-sm btn-ghost" data-action="tiers" data-id="${item.id}">Страницы</button>`
    );
  }

  if (
    !busy &&
    (item.status === 'already_under_limit' ||
      item.status === 'skipped_compressed' ||
      item.status === 'cannot_fit' ||
      item.status === 'timeout')
  ) {
    buttons.push(
      `<button type="button" class="btn btn-sm btn-ghost" data-action="recompress" data-id="${item.id}">Сжать</button>`
    );
  }

  if (!busy) {
    buttons.push(
      `<button type="button" class="btn btn-sm btn-icon" data-action="remove" data-id="${item.id}" title="Удалить из списка" aria-label="Удалить">✕</button>`
    );
  }

  return `<div class="row-actions">${buttons.join('')}</div>`;
}

function renderTable() {
  if (state.items.length === 0) {
    resultsSection.classList.add('hidden');
    return;
  }

  resultsSection.classList.remove('hidden');

  const okItems = state.items.filter((it) => it.status === 'ok' && it.outputBlob);
  summaryCounter.textContent = `Всего: ${state.items.length} · Сжато: ${okItems.length}`;
  downloadZipBtn.classList.toggle('hidden', okItems.length < 2);

  resultsBody.innerHTML = state.items
    .map(
      (item) => `
      <tr>
        <td class="file-name-cell">
          <div class="file-name">${escapeHtml(item.file.name)}</div>
          ${
            item.outputName
              ? `<div class="file-sub">→ ${escapeHtml(item.outputName)}</div>`
              : ''
          }
        </td>
        <td>${item.pageCount != null ? item.pageCount : '—'}</td>
        <td class="size-cell">${renderSizeCell(item)}</td>
        <td>${renderStatusCell(item)}</td>
        <td class="actions-col">${renderActionsCell(item)}</td>
      </tr>
    `
    )
    .join('');
}

// --- Modal: Page Tiers ---
function openTiersModal(itemId) {
  const item = getItem(itemId);
  if (!item || !item.pages.length) return;

  state.activeTiersItemId = itemId;
  state.draftTiers = { ...item.tiersByPage };
  renderTiersGrid(item);
  tiersModal.classList.remove('hidden');
}

function renderTiersGrid(item) {
  tiersGrid.className = `tiers-grid grid-${state.gridSize}`;
  tiersGrid.innerHTML = item.pages
    .map((pg) => {
      const tier = state.draftTiers[pg.pageNumber] || 'high';
      return `
        <div class="page-card" data-page="${pg.pageNumber}" data-tier="${tier}">
          <div class="page-thumb-wrap" data-zoom-page="${pg.pageNumber}" role="button" tabindex="0" title="Нажмите, чтобы увеличить страницу">
            <span class="page-num-tag">Стр. ${pg.pageNumber}</span>
            <img src="${pg.thumbUrl}" alt="Страница ${pg.pageNumber}" loading="lazy" />
            <span class="page-zoom-hint">🔍 Увеличить</span>
          </div>
          <div class="page-card-footer" role="group" aria-label="Качество страницы ${pg.pageNumber}">
            <button type="button" class="tier-pick-btn ${tier === 'high' ? 'active' : ''}" data-page="${pg.pageNumber}" data-pick-tier="high">Высокое</button>
            <button type="button" class="tier-pick-btn ${tier === 'medium' ? 'active' : ''}" data-page="${pg.pageNumber}" data-pick-tier="medium">Среднее</button>
            <button type="button" class="tier-pick-btn ${tier === 'low' ? 'active' : ''}" data-page="${pg.pageNumber}" data-pick-tier="low">Низкое</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function openPageZoomModal(pageNum) {
  const item = getItem(state.activeTiersItemId);
  if (!item) return;

  state.zoomPage = {
    page: pageNum,
    totalPages: item.pageCount || item.pages.length,
  };
  pageZoomSubtitle.textContent = item.file.name;
  pageZoomModal.classList.remove('hidden');
  await loadZoomPage();
}

function updateZoomTierButtons() {
  const currentTier = state.draftTiers[state.zoomPage.page] || 'high';
  zoomTierButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.zoomTier === currentTier);
  });
}

async function loadZoomPage() {
  const item = getItem(state.activeTiersItemId);
  if (!item) return;

  zoomLoading.classList.remove('hidden');
  zoomImage.classList.add('hidden');
  zoomPrevBtn.disabled = state.zoomPage.page <= 1;
  zoomNextBtn.disabled = state.zoomPage.page >= state.zoomPage.totalPages;
  zoomPageLabel.textContent = `Стр. ${state.zoomPage.page} из ${state.zoomPage.totalPages}`;
  updateZoomTierButtons();

  try {
    const rendered = await renderOriginalPageZoom(item.file, state.zoomPage.page, 180);
    zoomImage.src = rendered.dataUrl;
    zoomImage.classList.remove('hidden');
  } catch (err) {
    zoomLoading.textContent = `Не удалось отрисовать страницу: ${err?.message || err}`;
    return;
  }
  zoomLoading.classList.add('hidden');
}

// --- Modal: Visual Preview ---
async function openPreviewModal(itemId, startPage = 1) {
  const item = getItem(itemId);
  if (!item || !item.outputBytes) return;

  state.preview = {
    itemId,
    page: startPage,
    totalPages: item.pageCount || 1,
    zoomed: false,
  };
  previewImage.classList.remove('zoomed');
  toggleZoomBtn.textContent = 'Увеличить 100%';
  previewModalSubtitle.textContent = `${item.outputName} · ${formatMb(
    item.compressedBytes
  )} МБ (${item.presetLabel})`;
  previewModal.classList.remove('hidden');
  await loadPreviewPage();
}

async function loadPreviewPage() {
  const item = getItem(state.preview.itemId);
  if (!item || !item.outputBytes) return;

  previewLoading.classList.remove('hidden');
  previewImage.classList.add('hidden');
  prevPageBtn.disabled = state.preview.page <= 1;
  nextPageBtn.disabled = state.preview.page >= state.preview.totalPages;
  previewPageLabel.textContent = `Стр. ${state.preview.page} из ${state.preview.totalPages}`;

  const currentTier = item.tiersByPage[state.preview.page] || 'high';
  boostPageBtn.classList.toggle('hidden', currentTier === 'high');

  try {
    const rendered = await renderPreviewPage(item.outputBytes, state.preview.page, 160);
    previewImage.src = rendered.dataUrl;
    previewImage.classList.remove('hidden');
  } catch (err) {
    previewLoading.textContent = `Не удалось отрисовать страницу: ${err?.message || err}`;
    return;
  }
  previewLoading.classList.add('hidden');
}

function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add('hidden');
}

// --- Event Listeners ---
presetButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    setLimitBytes(Number(btn.dataset.maxBytes));
  });
});

customLimitInput.addEventListener('change', () => {
  const val = parseFloat(String(customLimitInput.value).replace(',', '.'));
  if (!Number.isNaN(val) && val >= 0.3 && val <= 50) {
    setLimitBytes(val * 1_000_000);
  } else {
    setLimitBytes(state.maxBytes);
  }
});

forceCompressCheckbox.addEventListener('change', () => {
  state.forceCompress = forceCompressCheckbox.checked;
});

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener('change', () => {
  if (fileInput.files && fileInput.files.length > 0) {
    addFiles(fileInput.files);
    fileInput.value = '';
  }
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag-over');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('drag-over');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  if (e.dataTransfer?.files?.length) {
    addFiles(e.dataTransfer.files);
  }
});

resultsBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const id = Number(btn.dataset.id);
  const item = getItem(id);
  if (!item) return;

  if (action === 'download' && item.outputBlob) {
    triggerDownload(item.outputBlob, item.outputName);
  } else if (action === 'preview') {
    await openPreviewModal(id, 1);
  } else if (action === 'tiers') {
    openTiersModal(id);
  } else if (action === 'recompress') {
    await processItem(item, true);
  } else if (action === 'remove') {
    state.items = state.items.filter((it) => it.id !== id);
    renderTable();
  }
});

clearAllBtn.addEventListener('click', () => {
  if (state.isProcessingQueue) return;
  state.items = [];
  renderTable();
});

downloadZipBtn.addEventListener('click', async () => {
  const okItems = state.items.filter((it) => it.status === 'ok' && it.outputBytes);
  if (okItems.length === 0 || !window.JSZip) return;

  downloadZipBtn.disabled = true;
  downloadZipBtn.textContent = 'Сборка ZIP…';
  try {
    const zip = new window.JSZip();
    for (const item of okItems) {
      zip.file(item.outputName, item.outputBytes);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    triggerDownload(blob, 'compressed_pdfs.zip');
  } finally {
    downloadZipBtn.disabled = false;
    downloadZipBtn.textContent = 'Скачать все (ZIP)';
  }
});

// Tiers modal events
sizeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.gridSize = btn.dataset.gridSize || 'large';
    sizeButtons.forEach((b) => b.classList.toggle('active', b === btn));
    const item = getItem(state.activeTiersItemId);
    if (item) renderTiersGrid(item);
  });
});

tiersGrid.addEventListener('click', (e) => {
  const pickBtn = e.target.closest('button[data-pick-tier]');
  if (pickBtn) {
    const pageNum = Number(pickBtn.dataset.page);
    const tier = pickBtn.dataset.pickTier;
    const item = getItem(state.activeTiersItemId);
    if (!item) return;
    state.draftTiers[pageNum] = tier;
    renderTiersGrid(item);
    return;
  }

  const thumbWrap = e.target.closest('[data-zoom-page]');
  if (thumbWrap) {
    const pageNum = Number(thumbWrap.dataset.zoomPage);
    openPageZoomModal(pageNum);
  }
});

// Original Page Zoom modal events
zoomPrevBtn.addEventListener('click', async () => {
  if (state.zoomPage.page > 1) {
    state.zoomPage.page--;
    await loadZoomPage();
  }
});

zoomNextBtn.addEventListener('click', async () => {
  if (state.zoomPage.page < state.zoomPage.totalPages) {
    state.zoomPage.page++;
    await loadZoomPage();
  }
});

zoomTierButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const item = getItem(state.activeTiersItemId);
    if (!item) return;
    state.draftTiers[state.zoomPage.page] = btn.dataset.zoomTier;
    updateZoomTierButtons();
    renderTiersGrid(item);
  });
});

setAllHighBtn.addEventListener('click', () => {
  const item = getItem(state.activeTiersItemId);
  if (!item) return;
  for (const pg of item.pages) {
    state.draftTiers[pg.pageNumber] = 'high';
  }
  renderTiersGrid(item);
});

resetAutoTiersBtn.addEventListener('click', () => {
  const item = getItem(state.activeTiersItemId);
  if (!item) return;
  for (const pg of item.pages) {
    state.draftTiers[pg.pageNumber] = pg.autoTier;
  }
  renderTiersGrid(item);
});

applyTiersBtn.addEventListener('click', async () => {
  const item = getItem(state.activeTiersItemId);
  if (!item) return;
  item.tiersByPage = { ...state.draftTiers };
  closeModal('tiersModal');
  await processItem(item, true);
});

// Preview modal events
prevPageBtn.addEventListener('click', async () => {
  if (state.preview.page > 1) {
    state.preview.page--;
    await loadPreviewPage();
  }
});

nextPageBtn.addEventListener('click', async () => {
  if (state.preview.page < state.preview.totalPages) {
    state.preview.page++;
    await loadPreviewPage();
  }
});

toggleZoomBtn.addEventListener('click', () => {
  state.preview.zoomed = !state.preview.zoomed;
  previewImage.classList.toggle('zoomed', state.preview.zoomed);
  toggleZoomBtn.textContent = state.preview.zoomed ? 'По ширине окна' : 'Увеличить 100%';
});

boostPageBtn.addEventListener('click', async () => {
  const item = getItem(state.preview.itemId);
  if (!item) return;
  const currentPage = state.preview.page;
  item.tiersByPage[currentPage] = 'high';
  closeModal('previewModal');
  await processItem(item, true);
  if (item.status === 'ok') {
    await openPreviewModal(item.id, currentPage);
  }
});

previewDownloadBtn.addEventListener('click', () => {
  const item = getItem(state.preview.itemId);
  if (item?.outputBlob) {
    triggerDownload(item.outputBlob, item.outputName);
  }
});

// Close modals on backdrop, close button, or Escape
document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-close-modal]');
  if (target) {
    closeModal(target.dataset.closeModal);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!pageZoomModal.classList.contains('hidden')) {
      closeModal('pageZoomModal');
    } else {
      closeModal('tiersModal');
      closeModal('previewModal');
    }
  }
});
