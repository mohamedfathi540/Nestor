import { state, saveState, saveUiSession } from './state.js?v=20261219a';
import { calculateWeightCost, resolveMaterialCostConfig, gsmToMetersPerKg, metersPerKgToGsm } from './cost-calculator.js?v=20261215l';
import {
  compressCoverImageFile,
  showToast,
  applyMaterialToRollControls,
  renderMaterialsBar,
  renderGroupPills,
  renderPatternLibrary,
  runAndRenderNesting,
  deleteMaterialByName,
} from './renderer.js?v=20261219a';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeImageDataUrl(url) {
  return typeof url === 'string' && url.startsWith('data:image/');
}

function safeHex(hex) {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(hex.trim())
    ? hex.trim()
    : '#cbd5e1';
}

function normalizeSpecs(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    composition: String(s.composition || ''),
    gsm: String(s.gsm || ''),
    stretch: String(s.stretch || ''),
    supplier: String(s.supplier || ''),
    notes: String(s.notes || ''),
  };
}

function normalizeColors(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(c => c && typeof c === 'object' && String(c.name || '').trim())
    .map(c => ({ name: String(c.name).trim(), hex: safeHex(c.hex) }));
}

export function renderMaterialsView(callbacks = {}) {
  const container = document.getElementById('materials-catalog-container');
  if (!container) return;

  const { onUseInNesting } = callbacks;

  if (
    state.selectedMaterialName &&
    !state.materials.some(m => m.name === state.selectedMaterialName)
  ) {
    state.selectedMaterialName = null;
  }

  // ==================== VIEW 1: MATERIALS OVERVIEW GRID ====================
  if (!state.selectedMaterialName) {
    if (state.materials.length === 0) {
      container.innerHTML = `
        <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
          <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <i data-lucide="layers" class="w-6 h-6"></i>
          </div>
          <h3 class="text-sm font-bold text-slate-800">No fabric materials yet</h3>
          <p class="text-xs text-slate-500 max-w-md mx-auto">Click <strong>Add Fabric Material</strong> above to create your first fabric profile with yield (m/kg), cost per kg, photo, colors, and specs.</p>
        </div>
      `;
      window.lucide?.createIcons();
      return;
    }

    const cardsHtml = state.materials.map(m => {
      const { metersPerKg, costPerKg } = resolveMaterialCostConfig(m, state);
      const specs = normalizeSpecs(m.specs);
      const colors = normalizeColors(m.colors);
      const hasPhoto = isSafeImageDataUrl(m.photoDataUrl);
      const pieceCount = state.patterns.filter(p => p.fabric === m.name).length;
      const safeName = escapeHtml(m.name);

      const photoHtml = hasPhoto
        ? `<img src="${m.photoDataUrl}" alt="${safeName}" class="w-full h-full object-cover group-hover:scale-[1.03] transition duration-300">`
        : `<div class="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-slate-100 to-slate-200/70 text-slate-400">
             <i data-lucide="layers" class="w-8 h-8"></i>
             <span class="text-[11px] font-medium">No fabric photo</span>
           </div>`;

      const swatchesHtml = colors.length > 0
        ? colors.slice(0, 6).map(c =>
            `<span title="${escapeHtml(c.name)}" class="w-4 h-4 rounded-full border border-slate-300/80 shadow-2xs inline-block shrink-0" style="background-color:${safeHex(c.hex)};"></span>`
          ).join('') + (colors.length > 6 ? `<span class="text-[10px] font-semibold text-slate-500 ml-0.5">+${colors.length - 6}</span>` : '')
        : '<span class="text-[11px] text-slate-400">No colors added</span>';

      const specBits = [];
      if (specs.composition) specBits.push(specs.composition);
      if (specs.gsm) specBits.push(`${specs.gsm} GSM`);
      const specPreview = specBits.length > 0 ? escapeHtml(specBits.join(' · ')) : 'Click to add fabric specs &amp; notes';

      return `
        <article data-open-material="${safeName}" class="group bg-white rounded-2xl border border-slate-200 hover:border-blue-400 shadow-sm hover:shadow-md transition overflow-hidden flex flex-col cursor-pointer">
          <div class="relative aspect-[16/10] bg-slate-100 overflow-hidden border-b border-slate-100">
            ${photoHtml}
            <div class="absolute top-2.5 left-2.5">
              <span class="text-[10px] px-2 py-0.5 rounded-full font-semibold backdrop-blur-xs shadow-xs ${m.allow180 !== false ? 'bg-emerald-600/90 text-white' : 'bg-amber-600/90 text-white'}">
                ${m.allow180 !== false ? '0°/180° Flip' : '0° Nap Lock'}
              </span>
            </div>
            <div class="absolute top-2.5 right-2.5">
              <span class="text-[10px] px-2 py-0.5 rounded-full bg-slate-900/75 text-white font-semibold backdrop-blur-xs">
                ${pieceCount} ${pieceCount === 1 ? 'part' : 'parts'}
              </span>
            </div>
          </div>

          <div class="p-4 flex-1 flex flex-col justify-between gap-3">
            <div class="space-y-2">
              <h3 class="text-base font-bold text-slate-900 group-hover:text-blue-600 transition truncate">${safeName}</h3>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold tabular-nums">
                <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">${m.defaultWidthCm || 150} cm</span>
                <span class="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700">${metersPerKg} m/kg</span>
                <span class="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700">${costPerKg} EGP/kg</span>
              </div>
              <div class="flex items-center gap-1.5 pt-0.5">${swatchesHtml}</div>
              <p class="text-[11px] text-slate-500 truncate">${specPreview}</p>
            </div>

            <div class="pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-600">
              <span class="flex items-center gap-1 group-hover:translate-x-0.5 transition">
                <span>Open Material Profile</span>
                <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
              </span>
            </div>
          </div>
        </article>
      `;
    }).join('');

    container.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">${cardsHtml}</div>`;
    window.lucide?.createIcons();

    container.querySelectorAll('[data-open-material]').forEach(card => {
      card.addEventListener('click', () => {
        state.selectedMaterialName = card.getAttribute('data-open-material');
        saveUiSession();
        renderMaterialsView(callbacks);
        document.getElementById('view-materials')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    return;
  }

  // ==================== VIEW 2: PER-MATERIAL DETAIL PROFILE ====================
  const mat = state.materials.find(m => m.name === state.selectedMaterialName);
  if (!mat) {
    state.selectedMaterialName = null;
    renderMaterialsView(callbacks);
    return;
  }

  const { metersPerKg, gsm, costPerKg } = resolveMaterialCostConfig(mat, state);
  const specs = normalizeSpecs(mat.specs);
  const displayGsm = specs.gsm || (gsm > 0 ? String(gsm) : '');
  const colors = normalizeColors(mat.colors);
  const hasPhoto = isSafeImageDataUrl(mat.photoDataUrl);
  const pieceCount = state.patterns.filter(p => p.fabric === mat.name).length;
  const canDelete = state.materials.length > 1;
  const safeName = escapeHtml(mat.name);

  // Default estimator values from active nesting result if available
  const defaultEstLenM = state.lastResult?.markerLengthCm > 0
    ? Number((state.lastResult.markerLengthCm / 100).toFixed(2))
    : 2.0;
  const defaultEstLayers = state.lastResult?.layers > 0 ? state.lastResult.layers : 20;

  const colorsHtml = colors.length > 0
    ? colors.map((c, idx) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700">
          <span class="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0" style="background-color:${safeHex(c.hex)};"></span>
          <span>${escapeHtml(c.name)}</span>
          <button type="button" data-del-color-idx="${idx}" title="Remove color" class="text-slate-400 hover:text-rose-600 ml-0.5"><i data-lucide="x" class="w-3 h-3"></i></button>
        </span>
      `).join('')
    : '<p class="text-xs text-slate-400">No colors added yet. Pick a swatch and enter a color name below.</p>';

  container.innerHTML = `
    <div class="space-y-4">
      <!-- Top Bar -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button type="button" id="btn-back-to-materials" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 flex items-center gap-1.5 shadow-xs transition">
          <i data-lucide="arrow-left" class="w-4 h-4"></i>
          <span>Back to All Materials</span>
        </button>

        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 font-semibold">${pieceCount} assigned ${pieceCount === 1 ? 'part' : 'parts'}</span>
          <button type="button" id="btn-mat-use-nesting" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold flex items-center gap-1.5 shadow-xs transition">
            <i data-lucide="layout-grid" class="w-4 h-4"></i>
            <span>Use in Nesting</span>
          </button>
          ${canDelete ? `
            <button type="button" id="btn-mat-detail-delete" class="px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition">
              <i data-lucide="trash-2" class="w-4 h-4"></i>
              <span>Delete</span>
            </button>
          ` : ''}
        </div>
      </div>

      <!-- Main Detail Grid -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <!-- Left Column: Photo + Colors -->
        <div class="lg:col-span-5 space-y-5">
          <!-- Photo Card -->
          <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <i data-lucide="image" class="w-4 h-4 text-blue-600"></i>
                <span>Fabric Photo</span>
              </h3>
              <div class="flex items-center gap-1.5">
                <label class="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition">
                  <i data-lucide="camera" class="w-3.5 h-3.5"></i>
                  <span>${hasPhoto ? 'Change Photo' : 'Upload Photo'}</span>
                  <input id="mat-detail-photo-input" type="file" accept="image/*" class="hidden">
                </label>
                ${hasPhoto ? `
                  <button type="button" id="btn-mat-remove-photo" title="Remove photo" class="p-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 transition">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  </button>
                ` : ''}
              </div>
            </div>

            <div class="aspect-[16/10] rounded-xl overflow-hidden bg-slate-100 border border-slate-200 flex items-center justify-center">
              ${hasPhoto
                ? `<img src="${mat.photoDataUrl}" alt="${safeName}" class="w-full h-full object-cover">`
                : `<div class="text-center text-slate-400 p-6 space-y-1">
                     <i data-lucide="layers" class="w-10 h-10 mx-auto"></i>
                     <p class="text-xs font-medium">Upload a close-up photo of this fabric</p>
                   </div>`}
            </div>
          </div>

          <!-- Colors Card -->
          <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <h3 class="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <i data-lucide="palette" class="w-4 h-4 text-indigo-600"></i>
              <span>Available Colors (${colors.length})</span>
            </h3>
            <div id="mat-colors-list" class="flex flex-wrap gap-2">${colorsHtml}</div>
            <div class="flex items-center gap-2 pt-2 border-t border-slate-100">
              <input id="mat-new-color-hex" type="color" value="#2563eb" title="Pick color swatch" class="w-9 h-9 rounded-lg border border-slate-300 cursor-pointer p-0.5 bg-white shrink-0">
              <input id="mat-new-color-name" type="text" placeholder="Color name (e.g., Navy / كحلي)" class="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
              <button type="button" id="btn-mat-add-color" class="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shrink-0 transition">Add Color</button>
            </div>
          </div>
        </div>

        <!-- Right Column: Yield/Cost + Estimator + Specs -->
        <div class="lg:col-span-7 space-y-5">
          <!-- Yield, Roll & Cost Card -->
          <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 class="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <i data-lucide="scale" class="w-4 h-4 text-emerald-600"></i>
              <span>Yield, Roll &amp; Weight Costing</span>
            </h3>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="sm:col-span-2">
                <label for="md-name" class="block text-xs font-medium text-slate-700 mb-1">Material Name (English / Arabic)</label>
                <input id="md-name" type="text" value="${safeName}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-width" class="block text-xs font-medium text-slate-700 mb-1">Default Roll Width (cm)</label>
                <input id="md-width" type="number" min="80" max="260" step="5" value="${mat.defaultWidthCm || 150}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-meters-per-kg" class="block text-xs font-medium text-slate-700 mb-1">Meters per Kilo (m/kg) <span class="text-[10px] text-blue-600 font-semibold">⇄ Linked to GSM</span></label>
                <input id="md-meters-per-kg" type="number" min="0.05" max="100" step="0.05" value="${metersPerKg}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-cost-kg" class="block text-xs font-medium text-slate-700 mb-1">Cost per Kilo (EGP / kg)</label>
                <input id="md-cost-kg" type="number" min="0" max="50000" step="5" value="${costPerKg}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div class="flex items-end pb-2">
                <label class="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input id="md-allow180" type="checkbox" ${mat.allow180 !== false ? 'checked' : ''} class="rounded border-slate-300 text-blue-600 focus:ring-blue-500">
                  <span>Allow 180° flip (uncheck for directional nap)</span>
                </label>
              </div>
            </div>

            <!-- Quick Layer Weight Estimator -->
            <div class="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <i data-lucide="calculator" class="w-3.5 h-3.5 text-blue-600"></i>
                  Quick Layer Weight &amp; Cost Estimator
                </span>
                <span class="text-[11px] text-slate-500">1-Layer Weight = Marker Length ÷ Meters/kg</span>
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                <div>
                  <label for="md-est-len" class="block text-[10px] font-medium text-slate-500 mb-0.5">Marker (m)</label>
                  <input id="md-est-len" type="number" min="0.1" max="100" step="0.1" value="${defaultEstLenM}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold tabular-nums">
                </div>
                <div>
                  <label for="md-est-layers" class="block text-[10px] font-medium text-slate-500 mb-0.5">Layers</label>
                  <input id="md-est-layers" type="number" min="1" max="500" step="1" value="${defaultEstLayers}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold tabular-nums">
                </div>
                <div class="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span class="block text-[10px] text-slate-400">1-Layer Wt</span>
                  <span id="md-est-layer-wt" class="text-xs font-bold text-slate-900 tabular-nums">—</span>
                </div>
                <div class="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span class="block text-[10px] text-slate-400">Total Weight</span>
                  <span id="md-est-total-wt" class="text-xs font-bold text-blue-700 tabular-nums">—</span>
                </div>
                <div class="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span class="block text-[10px] text-slate-400">Est. Cost</span>
                  <span id="md-est-cost" class="text-xs font-bold text-emerald-700 tabular-nums">—</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Specifications Card -->
          <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 class="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <i data-lucide="file-text" class="w-4 h-4 text-blue-600"></i>
              <span>Fabric Specifications (Specs)</span>
            </h3>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="md-spec-composition" class="block text-xs font-medium text-slate-700 mb-1">Composition</label>
                <input id="md-spec-composition" type="text" value="${escapeHtml(specs.composition)}" placeholder="e.g., 100% Polyester / Cotton" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-spec-gsm" class="block text-xs font-medium text-slate-700 mb-1">GSM (g/m²) <span class="text-[10px] text-blue-600 font-semibold">⇄ Linked to m/kg</span></label>
                <input id="md-spec-gsm" type="number" min="10" max="2000" step="1" value="${escapeHtml(displayGsm)}" placeholder="e.g., 210" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-spec-stretch" class="block text-xs font-medium text-slate-700 mb-1">Stretch / Nap</label>
                <input id="md-spec-stretch" type="text" value="${escapeHtml(specs.stretch)}" placeholder="e.g., 2-Way Stretch / Directional Nap" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div>
                <label for="md-spec-supplier" class="block text-xs font-medium text-slate-700 mb-1">Supplier</label>
                <input id="md-spec-supplier" type="text" value="${escapeHtml(specs.supplier)}" placeholder="Supplier name or phone" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
              <div class="sm:col-span-2">
                <label for="md-spec-notes" class="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea id="md-spec-notes" rows="3" placeholder="Handling, shrinkage, cutting room notes…" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">${escapeHtml(specs.notes)}</textarea>
              </div>
            </div>

            <div class="flex items-center justify-end pt-2 border-t border-slate-100">
              <button type="button" id="btn-mat-save-detail" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold shadow-sm flex items-center gap-1.5 transition">
                <i data-lucide="save" class="w-4 h-4"></i>
                <span>Save Changes</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  window.lucide?.createIcons();

  // Live estimator updater
  const updateEstimator = () => {
    const lenM = Math.max(0, parseFloat(document.getElementById('md-est-len')?.value || '0') || 0);
    const layers = Math.max(0, parseInt(document.getElementById('md-est-layers')?.value || '0', 10) || 0);
    const mpk = Math.max(0, parseFloat(document.getElementById('md-meters-per-kg')?.value || '0') || 0);
    const cpk = Math.max(0, parseFloat(document.getElementById('md-cost-kg')?.value || '0') || 0);
    const res = calculateWeightCost({
      markerLengthCm: lenM * 100,
      layers,
      metersPerKg: mpk,
      costPerKg: cpk,
    });
    const lwEl = document.getElementById('md-est-layer-wt');
    const twEl = document.getElementById('md-est-total-wt');
    const cEl = document.getElementById('md-est-cost');
    if (lwEl) lwEl.textContent = `${res.layerWeightKg.toFixed(2)} kg`;
    if (twEl) twEl.textContent = `${res.totalWeightKg.toFixed(2)} kg`;
    if (cEl) cEl.textContent = `${Math.round(res.totalCostEgp).toLocaleString()} EGP`;
  };
  updateEstimator();
  const mdWidthEl = document.getElementById('md-width');
  const mdMpkEl = document.getElementById('md-meters-per-kg');
  const mdGsmEl = document.getElementById('md-spec-gsm');

  // Bidirectional link: Meters/kg <-> GSM using Roll Width (cm)
  mdMpkEl?.addEventListener('input', () => {
    const mpk = parseFloat(mdMpkEl.value);
    const w = parseFloat(mdWidthEl?.value || '150') || 150;
    if (Number.isFinite(mpk) && mpk > 0 && mdGsmEl) {
      mdGsmEl.value = String(Math.round(metersPerKgToGsm(mpk, w)));
    }
    updateEstimator();
  });

  mdGsmEl?.addEventListener('input', () => {
    const g = parseFloat(mdGsmEl.value);
    const w = parseFloat(mdWidthEl?.value || '150') || 150;
    if (Number.isFinite(g) && g > 0 && mdMpkEl) {
      mdMpkEl.value = Number(gsmToMetersPerKg(g, w).toFixed(2));
    }
    updateEstimator();
  });

  mdWidthEl?.addEventListener('input', () => {
    const w = parseFloat(mdWidthEl.value);
    const g = parseFloat(mdGsmEl?.value || '0');
    if (Number.isFinite(w) && w > 0 && Number.isFinite(g) && g > 0 && mdMpkEl) {
      mdMpkEl.value = Number(gsmToMetersPerKg(g, w).toFixed(2));
    }
    updateEstimator();
  });

  ['md-est-len', 'md-est-layers', 'md-cost-kg'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', updateEstimator);
  });

  // Back button
  document.getElementById('btn-back-to-materials')?.addEventListener('click', () => {
    state.selectedMaterialName = null;
    saveUiSession();
    renderMaterialsView(callbacks);
  });

  // Use in Nesting
  document.getElementById('btn-mat-use-nesting')?.addEventListener('click', () => {
    applyMaterialToRollControls(mat.name);
    if (typeof onUseInNesting === 'function') {
      onUseInNesting(mat.name);
    }
  });

  // Delete material
  document.getElementById('btn-mat-detail-delete')?.addEventListener('click', () => {
    if (deleteMaterialByName(mat.name)) {
      state.selectedMaterialName = null;
      saveUiSession();
      renderMaterialsView(callbacks);
    }
  });

  // Upload photo (compressed & auto-saved)
  document.getElementById('mat-detail-photo-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressCoverImageFile(file);
      mat.photoDataUrl = dataUrl;
      saveState();
      renderMaterialsView(callbacks);
      showToast(`Updated fabric photo for ${mat.name}`);
    } catch (err) {
      showToast(err?.message || 'Failed to process fabric photo');
    } finally {
      e.target.value = '';
    }
  });

  // Remove photo
  document.getElementById('btn-mat-remove-photo')?.addEventListener('click', () => {
    mat.photoDataUrl = '';
    saveState();
    renderMaterialsView(callbacks);
    showToast(`Removed photo for ${mat.name}`);
  });

  // Add color
  document.getElementById('btn-mat-add-color')?.addEventListener('click', () => {
    const hex = safeHex(document.getElementById('mat-new-color-hex')?.value);
    const cname = (document.getElementById('mat-new-color-name')?.value || '').trim().slice(0, 60);
    if (!cname) return showToast('Enter a color name first');
    const curColors = normalizeColors(mat.colors);
    curColors.push({ name: cname, hex });
    mat.colors = curColors;
    saveState();
    renderMaterialsView(callbacks);
    showToast(`Added color "${cname}"`);
  });

  // Delete color
  container.querySelectorAll('[data-del-color-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-del-color-idx'), 10);
      const curColors = normalizeColors(mat.colors);
      if (idx >= 0 && idx < curColors.length) {
        curColors.splice(idx, 1);
        mat.colors = curColors;
        saveState();
        renderMaterialsView(callbacks);
      }
    });
  });

  // Save Changes button
  document.getElementById('btn-mat-save-detail')?.addEventListener('click', () => {
    const newName = (document.getElementById('md-name')?.value || '').trim();
    if (!newName) return showToast('Material name cannot be empty');
    if (newName.length > 100) return showToast('Material name must be 100 characters or fewer');

    const oldName = mat.name;
    const duplicate = state.materials.some(
      m => m !== mat && m.name.toLowerCase() === newName.toLowerCase()
    );
    if (duplicate) return showToast('Another material with this name already exists');

    const prevAllow180 = mat.allow180 !== false;
    const nextWidth = Math.max(80, Math.min(260, parseInt(document.getElementById('md-width')?.value || '150', 10) || 150));
    const nextMetersPerKg = Math.max(0.05, Math.min(100, parseFloat(document.getElementById('md-meters-per-kg')?.value || '3') || 3));
    const nextCostPerKg = Math.max(0, Math.min(50000, parseFloat(document.getElementById('md-cost-kg')?.value || '180') || 0));
    const nextAllow180 = Boolean(document.getElementById('md-allow180')?.checked);

    mat.name = newName;
    mat.defaultWidthCm = nextWidth;
    mat.metersPerKg = nextMetersPerKg;
    mat.costPerKg = nextCostPerKg;
    mat.allow180 = nextAllow180;
    mat.specs = {
      composition: (document.getElementById('md-spec-composition')?.value || '').trim().slice(0, 200),
      gsm: (document.getElementById('md-spec-gsm')?.value || '').trim().slice(0, 60),
      stretch: (document.getElementById('md-spec-stretch')?.value || '').trim().slice(0, 120),
      supplier: (document.getElementById('md-spec-supplier')?.value || '').trim().slice(0, 160),
      notes: (document.getElementById('md-spec-notes')?.value || '').trim().slice(0, 1000),
    };

    state.patterns.forEach(p => {
      if (p.fabric === oldName) {
        p.fabric = newName;
        if (nextAllow180 !== prevAllow180) {
          p.allow180 = nextAllow180;
        }
      }
    });

    state.selectedMaterialName = newName;
    if (state.activeFabric === oldName || state.activeFabric === newName) {
      applyMaterialToRollControls(newName);
    }

    saveState();
    renderMaterialsBar();
    renderGroupPills();
    renderPatternLibrary();
    runAndRenderNesting();
    renderMaterialsView(callbacks);
    showToast(`Saved material profile: ${newName}`);
  });
}
