import {
  state, saveState, saveUiSession, saveLastNestResult, getUniqueProducts, getActiveOrderProducts,
  getOrderItem, createDefaultOrderItem, calcItemLayers, applyBestMatchedLayers, getUniqueFabrics, getMaterialObj, isProductPinned, togglePinProduct,
  getProductCategory, setProductCategory, getUniqueCategories, addCustomCategory, renameCategory, deleteCategory, getProductColor
} from './state.js?v=20261219a';
import { nestBatch, transformPoly, getRotatedDims, polyToSmoothSvgPath, buildDirectionMarkSvg } from './nesting-engine.js?v=20261219a';
import { calculateWeightCost, calculateFoamCoreCost, resolveMaterialCostConfig, gsmToMetersPerKg } from './cost-calculator.js?v=20261215l';
import {
  exportProductPartsPNG,
  exportSinglePartPNG,
  exportSinglePartSVG1to1,
  exportSinglePartDXF1to1,
  printSinglePart1to1,
  exportAllProductPartsSVG1to1,
  exportWholeProductUnitSVG1to1,
  exportWholeProductUnitDXF1to1,
  printWholeProductUnit1to1
} from './exporters.js?v=20261219a';

let _onEditMaterial = null;
let _onEditPartShape = null;
let _onOpenModel3D = null;

export function setEditMaterialHandler(handler) {
  _onEditMaterial = handler;
}

export function setEditPartShapeHandler(handler) {
  _onEditPartShape = handler;
}

export function setOpenModel3DHandler(handler) {
  _onOpenModel3D = handler;
}

export function deleteMaterialByName(name) {
  if (!name) return false;
  const inList = state.materials.some(m => m.name === name);
  const inPatterns = state.patterns.some(p => p.fabric === name);
  if (!inList && !inPatterns) return false;
  if (inList && state.materials.length <= 1) {
    showToast('Cannot delete the last remaining fabric material');
    return false;
  }

  if (inList) {
    state.materials = state.materials.filter(x => x.name !== name);
  }
  const fallback = state.materials[0]?.name;
  if (!fallback) return false;
  const fallbackMat = getMaterialObj(fallback);

  let reassigned = 0;
  state.patterns.forEach(p => {
    if (p.fabric === name) {
      p.fabric = fallback;
      if (fallbackMat.allow180 === false) p.allow180 = false;
      reassigned++;
    }
  });

  if (state.activeFabric === name) {
    applyMaterialToRollControls(fallback);
  }

  saveState();
  renderMaterialsBar();
  renderGroupPills();
  renderPatternLibrary();
  runAndRenderNesting();
  showToast(
    reassigned > 0
      ? `Deleted "${name}" (${reassigned} part${reassigned === 1 ? '' : 's'} moved to ${fallback})`
      : `Deleted fabric material "${name}"`
  );
  return true;
}

export function rotatePattern90(patternId) {
  const p = state.patterns.find(x => x.id === patternId);
  if (!p) return null;
  p.poly = (p.poly || [[0, 0], [1, 0], [1, 1], [0, 1]]).map(([nx, ny]) => [
    Math.max(0, Math.min(1, Number((1 - ny).toFixed(4)))),
    Math.max(0, Math.min(1, Number(nx.toFixed(4))))
  ]);
  const prevW = p.widthCm;
  p.widthCm = p.heightCm;
  p.heightCm = prevW;
  p.orientation = p.orientation === 'vertical' ? 'horizontal' : 'vertical';
  const rotDirMap = { up: 'right', right: 'down', down: 'left', left: 'up' };
  if (p.directionMark && rotDirMap[p.directionMark]) {
    p.directionMark = rotDirMap[p.directionMark];
  }
  saveState();
  renderPatternLibrary();
  runAndRenderNesting();
  showToast(`Rotated "${p.name}" 90° (${p.widthCm}×${p.heightCm} cm · ${p.orientation})`);
  return p;
}

function populateSelectOptions(selectEl, options, selectedValue = null) {
  if (!selectEl) return;
  const nodes = options.map(opt => {
    const el = document.createElement('option');
    const val = typeof opt === 'string' ? opt : opt.value;
    const label = typeof opt === 'string' ? opt : opt.label;
    el.value = val;
    el.textContent = label;
    if (selectedValue !== null && val === selectedValue) el.selected = true;
    return el;
  });
  selectEl.replaceChildren(...nodes);
}

export function syncRollMaterialSelect() {
  const sel = document.getElementById('in-roll-material');
  const fabrics = getUniqueFabrics();
  if (!fabrics.includes(state.activeFabric) && fabrics.length > 0) {
    state.activeFabric = fabrics[0];
  }
  populateSelectOptions(sel, fabrics, state.activeFabric);
}

export function applyMaterialToRollControls(materialName) {
  if (!materialName) return;
  state.activeFabric = materialName;
  const mat = getMaterialObj(materialName);
  if (mat) {
    const width = Math.max(80, Math.min(260, Number(mat.defaultWidthCm) || 150));
    const { metersPerKg, gsm, costPerKg } = resolveMaterialCostConfig(mat, state);
    const allow180 = mat.allow180 !== false;
    state.rollWidthCm = width;
    state.metersPerKg = metersPerKg;
    state.gsm = gsm;
    state.costPerKg = costPerKg;
    state.allow180Global = allow180;
    const widthEl = document.getElementById('in-roll-width');
    const mpkEl = document.getElementById('in-meters-per-kg');
    const gsmEl = document.getElementById('in-gsm');
    const costKgEl = document.getElementById('in-cost-kg');
    const allowEl = document.getElementById('chk-allow-180');
    if (widthEl) widthEl.value = String(width);
    if (mpkEl) mpkEl.value = String(metersPerKg);
    if (gsmEl) gsmEl.value = String(Math.round(gsm));
    if (costKgEl) costKgEl.value = String(costPerKg);
    if (allowEl) allowEl.checked = allow180;
    syncRollLabels();
  }
  syncRollMaterialSelect();
}

export function showToast(msg) {
  const t = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 2600);
}

export function syncRollLabels() {
  document.getElementById('lbl-roll-width').textContent = `${state.rollWidthCm} cm`;
  document.getElementById('lbl-usable-width').textContent = `Usable: ${(state.rollWidthCm - 2 * state.selvageCm).toFixed(1)} cm`;
}

export function renderOrderInputs() {
  const container = document.getElementById('order-qty-list');
  const allLibraryProds = getUniqueProducts();
  state.orderItems = state.orderItems.filter(o => allLibraryProds.includes(o.product));

  // Populate Fabric Material Filter for Production Order
  const fabricFilterSel = document.getElementById('sel-order-fabric-filter');
  const fabricCountLbl = document.getElementById('lbl-order-fabric-count');
  const allFabrics = getUniqueFabrics();
  const prodFabricsMap = new Map();
  for (const p of state.patterns) {
    if (!prodFabricsMap.has(p.product)) prodFabricsMap.set(p.product, new Set());
    if (p.fabric) prodFabricsMap.get(p.product).add(p.fabric);
  }
  if (state.orderFabricFilter && !allFabrics.includes(state.orderFabricFilter)) {
    state.orderFabricFilter = '';
  }
  if (fabricFilterSel) {
    const opts = [{ value: '', label: `All Fabrics (${state.orderItems.length} ${state.orderItems.length === 1 ? 'product' : 'products'})` }];
    for (const fab of allFabrics) {
      const cnt = state.orderItems.filter(o => prodFabricsMap.get(o.product)?.has(fab)).length;
      opts.push({ value: fab, label: `${fab} (${cnt} ${cnt === 1 ? 'product' : 'products'})` });
    }
    populateSelectOptions(fabricFilterSel, opts, state.orderFabricFilter || '');
  }

  const activeFilter = state.orderFabricFilter || '';
  const visibleOrderItems = activeFilter
    ? state.orderItems.filter(o => prodFabricsMap.get(o.product)?.has(activeFilter))
    : state.orderItems;

  if (fabricCountLbl) {
    fabricCountLbl.textContent = activeFilter
      ? `${visibleOrderItems.length} of ${state.orderItems.length} shown`
      : `${state.orderItems.length} total`;
  }

  const activeProdOrder = getActiveOrderProducts();

  if (state.orderItems.length === 0) {
    container.innerHTML = '<div class="text-xs text-slate-400 text-center py-4 bg-slate-50 rounded-xl border border-dashed border-slate-200">No products in order. Add a product below.</div>';
  } else if (visibleOrderItems.length === 0) {
    container.innerHTML = `<div class="text-xs text-slate-500 text-center py-4 bg-slate-50 rounded-xl border border-dashed border-slate-200">No ordered products use <strong>${escapeHtml(activeFilter)}</strong>. Switch fabric above or add products.</div>`;
  } else {
    container.innerHTML = visibleOrderItems.map(ord => {
      const prodParts = state.patterns.filter(p => p.product === ord.product);
      const count = activeFilter
        ? prodParts.filter(p => p.fabric === activeFilter).length
        : prodParts.length;
      const calc = calcItemLayers(ord);
      const isAuto = ord.layerMode !== 'manual';
      const extra = calc.unitsCut - ord.targetUnits;
      const formula = isAuto
        ? `${ord.targetUnits} units ÷ ${calc.setsPerLayer}/lay = ${calc.layers} layers` + (extra > 0 ? ` (+${extra})` : '')
        : `${calc.layers} layers × ${calc.setsPerLayer}/lay = ${calc.unitsCut} units`;
      const prodColor = getProductColor(ord.product, activeProdOrder);

      const safeProd = escapeHtml(ord.product);
      return `
        <div class="bg-slate-50 rounded-xl p-3 border border-slate-200/90 space-y-2">
          <div class="space-y-1.5">
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-center gap-2 flex-1 min-w-0">
                <span class="w-3 h-3 rounded-full shrink-0 ring-1 ring-black/10" style="background:${prodColor};" title="Product color on marker"></span>
                <span dir="auto" class="text-sm font-bold text-slate-900 leading-snug break-words flex-1 min-w-0">${safeProd}</span>
              </div>
              <button type="button" data-rem-ord="${safeProd}" class="text-slate-400 hover:text-rose-600 p-0.5 rounded shrink-0" title="Remove ${safeProd} from order">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <div class="flex items-center justify-between gap-1.5 flex-wrap">
              <div class="flex items-center gap-1 flex-wrap">
                <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600 whitespace-nowrap">${count} parts</span>
                <button type="button" data-p-bulk="${safeProd}" title="Pack all copies of this product into neat blocks instead of scattering them across gaps" class="px-1.5 py-0.5 rounded text-[10px] font-semibold transition flex items-center gap-1 whitespace-nowrap ${ord.bulkTogether ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white border border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'}">
                  <i data-lucide="layout-grid" class="w-3 h-3"></i>
                  <span>${ord.bulkTogether ? 'Bulk' : 'Bulk Block'}</span>
                </button>
                ${ord.bulkTogether ? `<label class="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700" title="Number of bulk blocks to split this product into (e.g., 2 blocks)"><span>×</span><input type="number" min="1" value="${Math.max(1, parseInt(ord.bulkBlocks || 2, 10) || 2)}" data-p-bulk-blocks="${safeProd}" class="w-10 rounded border border-indigo-300 bg-white px-1 py-0.5 text-[10px] font-bold tabular-nums text-indigo-800 text-center"></label>` : ''}
              </div>
              <div class="inline-flex bg-white border border-slate-200 p-0.5 rounded-lg text-[10px] shrink-0">
                <button type="button" data-p-lmode="${safeProd}" data-mode="auto" class="px-1.5 py-0.5 rounded font-semibold ${isAuto ? 'bg-slate-900 text-white' : 'text-slate-500'}">Auto</button>
                <button type="button" data-p-lmode="${safeProd}" data-mode="manual" class="px-1.5 py-0.5 rounded font-semibold ${!isAuto ? 'bg-slate-900 text-white' : 'text-slate-500'}">Manual</button>
              </div>
            </div>
          </div>
          <div class="grid grid-cols-3 gap-1.5">
            <div>
              <label class="block text-[10px] font-medium text-slate-500 mb-0.5">Target Qty</label>
              <input type="number" min="0" value="${ord.targetUnits}" data-p-qty="${safeProd}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-semibold tabular-nums">
            </div>
            <div>
              <label class="block text-[10px] font-medium text-slate-500 mb-0.5">Sets / Lay</label>
              <input type="number" min="1" value="${ord.setsPerLayer}" data-p-sets="${safeProd}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-semibold tabular-nums text-blue-700">
            </div>
            <div>
              <label class="block text-[10px] font-medium text-slate-500 mb-0.5">Layers</label>
              <input type="number" min="1" value="${calc.layers}" data-p-layers="${safeProd}" ${isAuto ? 'readonly' : ''} class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold tabular-nums ${isAuto ? 'bg-slate-100 text-slate-600' : 'bg-white text-slate-900'}">
            </div>
          </div>
          <div class="text-[11px] text-slate-500 tabular-nums">${formula}</div>
        </div>
      `;
    }).join('');
  }

  const activeSet = new Set(getActiveOrderProducts());
  const availableToAdd = allLibraryProds.filter(p => !activeSet.has(p));
  const addRow = document.getElementById('add-order-row');
  const emptyHint = document.getElementById('lbl-order-empty-hint');
  const availBadge = document.getElementById('lbl-add-order-avail');

  if (availableToAdd.length > 0) {
    addRow?.classList.remove('hidden');
    emptyHint?.classList.add('hidden');
    if (availBadge) availBadge.textContent = `${availableToAdd.length} available`;
  } else {
    addRow?.classList.add('hidden');
    emptyHint?.classList.remove('hidden');
  }

  const matchInfoEl = document.getElementById('lbl-matched-layers-info');
  if (matchInfoEl) {
    const cap = Math.max(1, parseInt(state.targetLayersCap || 100, 10) || 100);
    const activeLayers = state.orderItems.map(o => calcItemLayers(o).layers).filter(l => l > 0);
    if (activeLayers.length === 0) {
      matchInfoEl.textContent = 'Per-Product Layers';
      matchInfoEl.className = 'text-[11px] font-medium text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full';
    } else {
      const minL = Math.min(...activeLayers);
      const maxL = Math.max(...activeLayers);
      if (minL === maxL && maxL <= cap) {
        matchInfoEl.textContent = `Matched: ${maxL} layers`;
        matchInfoEl.className = 'text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full';
      } else if (maxL > cap) {
        matchInfoEl.textContent = `${minL === maxL ? `${maxL}L` : `${minL}–${maxL}L`} (>${cap}!)`;
        matchInfoEl.className = 'text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full';
      } else {
        matchInfoEl.textContent = `Mixed: ${minL}–${maxL} layers`;
        matchInfoEl.className = 'text-[11px] font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full';
      }
    }
  }

  window.lucide?.createIcons();

  container.querySelectorAll('[data-p-bulk]').forEach(btn => btn.addEventListener('click', () => {
    const ord = getOrderItem(btn.dataset.pBulk);
    if (!ord) return;
    ord.bulkTogether = !ord.bulkTogether;
    if (ord.bulkTogether && (!ord.bulkBlocks || ord.bulkBlocks < 1)) {
      ord.bulkBlocks = 2;
    }
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
    showToast(
      ord.bulkTogether
        ? `Bulk ON for ${ord.product} — split into ${ord.bulkBlocks || 2} compact block(s)`
        : `Bulk OFF for ${ord.product} — pieces can fill gaps freely`
    );
  }));
  container.querySelectorAll('[data-p-bulk-blocks]').forEach(inp => inp.addEventListener('change', () => {
    const ord = getOrderItem(inp.dataset.pBulkBlocks);
    if (!ord) return;
    ord.bulkBlocks = Math.max(1, parseInt(inp.value || '2', 10) || 2);
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
    showToast(`Bulk ${ord.product} updated to ${ord.bulkBlocks} block(s)`);
  }));
  container.querySelectorAll('[data-p-lmode]').forEach(btn => btn.addEventListener('click', () => {
    const ord = getOrderItem(btn.dataset.pLmode);
    if (!ord) return;
    if (btn.dataset.mode === 'manual' && ord.layerMode !== 'manual') {
      ord.manualLayers = Math.max(1, calcItemLayers(ord).layers || 1);
    }
    ord.layerMode = btn.dataset.mode;
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
  }));
  container.querySelectorAll('[data-p-qty]').forEach(inp => inp.addEventListener('change', () => {
    const ord = getOrderItem(inp.dataset.pQty);
    if (!ord) return;
    ord.targetUnits = Math.max(0, parseInt(inp.value || '0', 10) || 0);
    if (state.autoMatchLayers) applyBestMatchedLayers();
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
  }));
  container.querySelectorAll('[data-p-sets]').forEach(inp => inp.addEventListener('change', () => {
    const ord = getOrderItem(inp.dataset.pSets);
    if (!ord) return;
    ord.setsPerLayer = Math.max(1, parseInt(inp.value || '1', 10) || 1);
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
  }));
  container.querySelectorAll('[data-p-layers]').forEach(inp => inp.addEventListener('change', () => {
    const ord = getOrderItem(inp.dataset.pLayers);
    if (!ord || ord.layerMode !== 'manual') return;
    ord.manualLayers = Math.max(1, parseInt(inp.value || '1', 10) || 1);
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
  }));
  container.querySelectorAll('[data-rem-ord]').forEach(btn => btn.addEventListener('click', () => {
    const prod = btn.dataset.remOrd;
    state.orderItems = state.orderItems.filter(o => o.product !== prod);
    if (state.autoMatchLayers) applyBestMatchedLayers();
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
    showToast(`Removed ${prod} from production order`);
  }));
}

export function renderGroupPills() {
  const container = document.getElementById('fabric-pills');
  const hint = document.getElementById('layout-mode-hint');

  document.querySelectorAll('[data-layout-mode]').forEach(btn => {
    const active = btn.dataset.layoutMode === state.layoutMode;
    btn.classList.toggle('active', active);
    btn.classList.toggle('text-slate-600', !active);
  });

  const activeProds = getActiveOrderProducts();
  const fabrics = getUniqueFabrics();
  if (!fabrics.includes(state.activeFabric) && fabrics.length > 0) state.activeFabric = fabrics[0];
  syncRollMaterialSelect();

  if (state.layoutMode === 'product') {
    if (state.activeProduct !== '__ALL__' && !activeProds.includes(state.activeProduct)) {
      state.activeProduct = activeProds[0] || '__ALL__';
    }
    const items = [
      ...activeProds.map(p => {
        const c = calcItemLayers(getOrderItem(p));
        return { key: p, text: `${p} (${c.setsPerLayer}/lay · ${c.layers}L)` };
      }),
      ...(activeProds.length > 1 ? [{ key: '__ALL__', text: 'All Ordered Merged' }] : [])
    ];
    if (items.length > 0) {
      container.replaceChildren(...items.map(it => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `fabric-pill ${it.key === state.activeProduct ? 'active' : 'bg-white text-slate-700 hover:bg-slate-50'} px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold transition`;
        btn.textContent = it.text;
        btn.addEventListener('click', () => {
          state.activeProduct = it.key;
          renderGroupPills();
          runAndRenderNesting();
        });
        return btn;
      }));
    } else {
      const emptySpan = document.createElement('span');
      emptySpan.className = 'text-xs text-slate-400';
      emptySpan.textContent = 'Add a product to the order to generate a marker';
      container.replaceChildren(emptySpan);
    }
    const hintIcon = document.createElement('i');
    hintIcon.setAttribute('data-lucide', 'info');
    hintIcon.className = 'w-3.5 h-3.5 text-blue-500';
    const hintText = document.createElement('span');
    hintText.textContent = 'All parts of each product merged with its own sets/lay & layers';
    hint.replaceChildren(hintIcon, hintText);
  } else {
    container.replaceChildren(...fabrics.map(f => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `fabric-pill ${f === state.activeFabric ? 'active' : 'bg-white text-slate-700 hover:bg-slate-50'} px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold transition`;
      btn.textContent = f;
      btn.addEventListener('click', () => {
        state.orderFabricFilter = f;
        applyMaterialToRollControls(f);
        renderOrderInputs();
        renderGroupPills();
        runAndRenderNesting();
      });
      return btn;
    }));
    const hintIcon = document.createElement('i');
    hintIcon.setAttribute('data-lucide', 'info');
    hintIcon.className = 'w-3.5 h-3.5 text-blue-500';
    const hintText = document.createElement('span');
    hintText.textContent = 'Ordered parts grouped strictly by fabric roll material';
    hint.replaceChildren(hintIcon, hintText);
  }

  window.lucide?.createIcons();

  const optSel = document.getElementById('opt-fabric-select');
  const currentKey = state.layoutMode === 'product' ? `product::${state.activeProduct}` : `fabric::${state.activeFabric}`;
  const prodGroup = document.createElement('optgroup');
  prodGroup.label = 'By Product (Merged)';
  activeProds.forEach(p => {
    const opt = document.createElement('option');
    opt.value = `product::${p}`;
    opt.textContent = `${p} — All Parts Merged`;
    opt.selected = currentKey === opt.value;
    prodGroup.appendChild(opt);
  });
  const fabGroup = document.createElement('optgroup');
  fabGroup.label = 'By Fabric Material';
  fabrics.forEach(f => {
    const opt = document.createElement('option');
    opt.value = `fabric::${f}`;
    opt.textContent = f;
    opt.selected = currentKey === opt.value;
    fabGroup.appendChild(opt);
  });
  optSel.replaceChildren(prodGroup, fabGroup);
}

// ==================== MANUAL MOVE / INTERACTIVE ARRANGE STATE ====================
const manualMove = {
  active: false,
  selectedIdx: -1,
  selectedIndices: new Set(),
  multiSelectMode: false,
  history: [],
  originalSnapshot: null,
  originalBadge: '',
  listenersBound: false,
  drag: null,
  marquee: null
};

function getSelectedIndicesList(res) {
  const maxLen = res?.placed?.length || 0;
  const out = [];
  for (const idx of manualMove.selectedIndices) {
    if (idx >= 0 && idx < maxLen) out.push(idx);
  }
  if (out.length === 0 && manualMove.selectedIdx >= 0 && manualMove.selectedIdx < maxLen) {
    manualMove.selectedIndices.add(manualMove.selectedIdx);
    out.push(manualMove.selectedIdx);
  }
  return out;
}

function clearManualSelection() {
  manualMove.selectedIdx = -1;
  manualMove.selectedIndices.clear();
}

function setSingleSelection(idx) {
  manualMove.selectedIndices.clear();
  if (idx >= 0) {
    manualMove.selectedIdx = idx;
    manualMove.selectedIndices.add(idx);
  } else {
    manualMove.selectedIdx = -1;
  }
}

function toggleSelectionIdx(idx) {
  if (manualMove.selectedIndices.has(idx)) {
    manualMove.selectedIndices.delete(idx);
    if (manualMove.selectedIdx === idx) {
      const next = manualMove.selectedIndices.values().next();
      manualMove.selectedIdx = next.done ? -1 : next.value;
    }
  } else {
    manualMove.selectedIndices.add(idx);
    manualMove.selectedIdx = idx;
  }
}

function getGroupBounds(res, indices) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const idx of indices) {
    const it = res.placed?.[idx];
    if (!it) continue;
    const { w, h } = getRotatedDims(it.pattern.widthCm, it.pattern.heightCm, it.angle);
    const x0 = Number(it.xCm) || 0;
    const y0 = Number(it.yCm) || 0;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x0 + w > maxX) maxX = x0 + w;
    if (y0 + h > maxY) maxY = y0 + h;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function snapshotPlaced(placed) {
  return (placed || []).map(it => ({
    xCm: Number(it.xCm) || 0,
    yCm: Number(it.yCm) || 0,
    angle: Number(it.angle) || 0,
    mirror: Boolean(it.mirror)
  }));
}

function getPlacedWorldPoly(item) {
  const p = item.pattern;
  const pts = transformPoly(p.poly, p.widthCm, p.heightCm, item.angle, Boolean(item.mirror));
  const x0 = Number(item.xCm) || 0;
  const y0 = Number(item.yCm) || 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const world = pts.map(([x, y]) => {
    const wx = x0 + x;
    const wy = y0 + y;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    return [wx, wy];
  });
  return { pts: world, minX, maxX, minY, maxY };
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsProperlyIntersect(a, b, c, d, eps = 0.04) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cross(a, b, c), d2 = cross(a, b, d);
  const d3 = cross(c, d, a), d4 = cross(c, d, b);
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
         ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

function shrinkPolySlightly(pts, margin = 0.06) {
  let cx = 0, cy = 0;
  for (const [x, y] of pts) { cx += x; cy += y; }
  cx /= pts.length; cy /= pts.length;
  return pts.map(([x, y]) => {
    const dx = x - cx, dy = y - cy;
    const len = Math.hypot(dx, dy);
    if (len <= margin * 2) return [cx, cy];
    const s = (len - margin) / len;
    return [cx + dx * s, cy + dy * s];
  });
}

function findOverlappingIndices(res) {
  const placed = res?.placed || [];
  const polys = placed.map(getPlacedWorldPoly);
  const shrunk = polys.map(p => shrinkPolySlightly(p.pts, 0.06));
  const overlapping = new Set();
  let pairCount = 0;

  for (let i = 0; i < polys.length; i++) {
    const a = polys[i];
    for (let j = i + 1; j < polys.length; j++) {
      const b = polys[j];
      if (a.maxX <= b.minX + 0.08 || b.maxX <= a.minX + 0.08 || a.maxY <= b.minY + 0.08 || b.maxY <= a.minY + 0.08) {
        continue;
      }
      // Exact polygon check on slightly inset polygons so flush touching edges are allowed
      const pa = shrunk[i], pb = shrunk[j];
      let hit = false;
      for (const [x, y] of pa) {
        if (pointInPoly(x, y, pb)) { hit = true; break; }
      }
      if (!hit) {
        for (const [x, y] of pb) {
          if (pointInPoly(x, y, pa)) { hit = true; break; }
        }
      }
      if (!hit) {
        outerLoop:
        for (let e1 = 0; e1 < pa.length; e1++) {
          const a1 = pa[e1], a2 = pa[(e1 + 1) % pa.length];
          for (let e2 = 0; e2 < pb.length; e2++) {
            const b1 = pb[e2], b2 = pb[(e2 + 1) % pb.length];
            if (segmentsProperlyIntersect(a1, a2, b1, b2, 0.02)) {
              hit = true;
              break outerLoop;
            }
          }
        }
      }
      if (hit) {
        overlapping.add(i);
        overlapping.add(j);
        pairCount++;
      }
    }
  }
  return { overlapping, pairCount };
}

function recomputeAndCommitManualLayout(res, pushUndo = false, prevSnap = null) {
  if (!res || !Array.isArray(res.placed)) return;
  if (pushUndo && prevSnap) {
    manualMove.history.push(prevSnap);
    if (manualMove.history.length > 40) manualMove.history.shift();
  }
  let maxRightX = 0;
  for (const item of res.placed) {
    const p = item.pattern;
    const { w: rotW } = getRotatedDims(p.widthCm, p.heightCm, item.angle);
    const rightX = (Number(item.xCm) || 0) + rotW;
    if (rightX > maxRightX) maxRightX = rightX;
  }
  res.markerLengthCm = Number(maxRightX.toFixed(2));
  res.totalRollLengthCm = Number((res.markerLengthCm * (res.layers || 0)).toFixed(2));
  const trueArea = res.placed.reduce((acc, it) => acc + (Number(it.areaCm2) || 0), 0);
  res.trueAreaCm2 = Number(trueArea.toFixed(2));
  const totalCanvas = Math.max(1, res.markerLengthCm * (Number(res.rollWidthCm) || 150));
  res.utilization = res.placed.length > 0 ? Number(Math.min(99.8, (trueArea / totalCanvas) * 100).toFixed(2)) : 0;
  res.waste = res.placed.length > 0 ? Number(Math.max(0, 100 - res.utilization).toFixed(2)) : 0;

  const baseEng = String(manualMove.originalBadge || res.engine || 'Marker').replace(/\s*\(Manual\)$/, '');
  res.engine = `${baseEng} (Manual)`;
  renderNestingResult(res, res.engine, { keepManualHistory: true });
}

function updateManualMoveUI(res, pairCount = 0) {
  const btn = document.getElementById('btn-manual-move');
  const bar = document.getElementById('manual-move-bar');
  const selLbl = document.getElementById('manual-selected-label');
  const ovBadge = document.getElementById('manual-overlap-badge');
  const undoBtn = document.getElementById('btn-manual-undo');
  const multiBtn = document.getElementById('btn-manual-multiselect');
  const clearSelBtn = document.getElementById('btn-manual-clear-sel');

  if (btn) {
    btn.classList.toggle('bg-indigo-600', manualMove.active);
    btn.classList.toggle('text-white', manualMove.active);
    btn.classList.toggle('border-indigo-600', manualMove.active);
    btn.classList.toggle('bg-indigo-50', !manualMove.active);
    btn.classList.toggle('text-indigo-700', !manualMove.active);
    btn.classList.toggle('border-indigo-300', !manualMove.active);
  }
  if (bar) {
    bar.classList.toggle('hidden', !manualMove.active);
  }
  if (multiBtn) {
    const on = Boolean(manualMove.multiSelectMode);
    multiBtn.classList.toggle('bg-indigo-600', on);
    multiBtn.classList.toggle('text-white', on);
    multiBtn.classList.toggle('border-indigo-600', on);
    multiBtn.classList.toggle('bg-white', !on);
    multiBtn.classList.toggle('text-indigo-800', !on);
    multiBtn.classList.toggle('border-indigo-300', !on);
  }
  const selList = getSelectedIndicesList(res);
  if (clearSelBtn) {
    clearSelBtn.classList.toggle('hidden', selList.length < 2);
  }
  if (undoBtn) {
    undoBtn.disabled = manualMove.history.length === 0;
    undoBtn.classList.toggle('opacity-45', manualMove.history.length === 0);
  }
  if (ovBadge) {
    if (pairCount > 0) {
      ovBadge.textContent = `⚠ ${pairCount} Overlap${pairCount === 1 ? '' : 's'}`;
      ovBadge.className = 'px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-semibold text-[11px]';
    } else {
      ovBadge.textContent = '✓ 0 Overlaps';
      ovBadge.className = 'px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold text-[11px]';
    }
  }
  if (selLbl && res) {
    if (selList.length > 1) {
      const gb = getGroupBounds(res, selList);
      const dimTxt = gb ? ` (${gb.w.toFixed(1)}×${gb.h.toFixed(1)} cm)` : '';
      selLbl.textContent = `Selected: ${selList.length} pieces${dimTxt} · Drag any selected piece or use Arrows to move together`;
    } else if (selList.length === 1) {
      const it = res.placed?.[selList[0]];
      const p = it.pattern;
      const { w: rotW, h: rotH } = getRotatedDims(p.widthCm, p.heightCm, it.angle);
      selLbl.textContent = `Selected: ${p.id} (${rotW.toFixed(1)}×${rotH.toFixed(1)} cm · ${it.angle}°) @ X=${it.xCm.toFixed(1)}, Y=${it.yCm.toFixed(1)} cm · Shift+Click or drag box to multi-select`;
    } else {
      selLbl.textContent = 'Drag piece · Shift+Click or drag box on background to select multiple · R = +90° · F = 180° · Arrows = Nudge';
    }
  }
}

function rotateSelectedPiece(deltaDeg) {
  const res = state.lastResult;
  const selList = getSelectedIndicesList(res);
  if (!manualMove.active || !res || selList.length === 0) {
    showToast('Click or box-select piece(s) on the marker first to rotate');
    return;
  }
  const usableW = Number(res.usableW || (res.rollWidthCm - 2 * (res.selvageCm || 0)));

  if (selList.length === 1) {
    const it = res.placed[selList[0]];
    const p = it.pattern;
    const nextAngle = ((Number(it.angle) || 0) + deltaDeg + 360) % 360;
    const { h: newH } = getRotatedDims(p.widthCm, p.heightCm, nextAngle);
    if (newH > usableW + 0.05) {
      showToast(`Cannot rotate ${p.id} to ${nextAngle}° — height (${newH.toFixed(1)} cm) exceeds usable width (${usableW.toFixed(1)} cm)`);
      return;
    }
    const prevSnap = snapshotPlaced(res.placed);
    it.angle = nextAngle;
    it.yCm = Number(Math.max(0, Math.min(usableW - newH, it.yCm)).toFixed(2));
    recomputeAndCommitManualLayout(res, true, prevSnap);
    return;
  }

  // Group rotation around the group's bounding-box center
  const gb = getGroupBounds(res, selList);
  if (!gb) return;
  const normDelta = ((deltaDeg % 360) + 360) % 360;
  const proposals = [];
  for (const idx of selList) {
    const it = res.placed[idx];
    const p = it.pattern;
    const { w: oldW, h: oldH } = getRotatedDims(p.widthCm, p.heightCm, it.angle);
    const nextAngle = ((Number(it.angle) || 0) + normDelta) % 360;
    const { w: newW, h: newH } = getRotatedDims(p.widthCm, p.heightCm, nextAngle);
    const lx = (Number(it.xCm) || 0) - gb.minX;
    const ly = (Number(it.yCm) || 0) - gb.minY;
    let nx, ny;
    if (normDelta === 180) {
      nx = gb.minX + (gb.w - lx - oldW);
      ny = gb.minY + (gb.h - ly - oldH);
    } else if (normDelta === 90) {
      nx = gb.minX + (gb.h - ly - oldH);
      ny = gb.minY + lx;
    } else if (normDelta === 270) {
      nx = gb.minX + ly;
      ny = gb.minY + (gb.w - lx - oldW);
    } else {
      nx = Number(it.xCm) || 0;
      ny = Number(it.yCm) || 0;
    }
    proposals.push({ idx, nx, ny, nextAngle, newW, newH });
  }

  const newMinX = Math.min(...proposals.map(pr => pr.nx));
  const newMinY = Math.min(...proposals.map(pr => pr.ny));
  const newMaxY = Math.max(...proposals.map(pr => pr.ny + pr.newH));
  if (newMaxY - newMinY > usableW + 0.05) {
    showToast(`Cannot rotate ${selList.length} pieces by ${normDelta}° — rotated group height (${(newMaxY - newMinY).toFixed(1)} cm) exceeds usable width (${usableW.toFixed(1)} cm)`);
    return;
  }
  const shiftX = newMinX < 0 ? -newMinX : 0;
  let shiftY = 0;
  if (newMinY < 0) shiftY = -newMinY;
  else if (newMaxY > usableW) shiftY = usableW - newMaxY;

  const prevSnap = snapshotPlaced(res.placed);
  for (const pr of proposals) {
    const it = res.placed[pr.idx];
    it.angle = pr.nextAngle;
    it.xCm = Number(Math.max(0, pr.nx + shiftX).toFixed(2));
    it.yCm = Number(Math.max(0, Math.min(Math.max(0, usableW - pr.newH), pr.ny + shiftY)).toFixed(2));
  }
  recomputeAndCommitManualLayout(res, true, prevSnap);
}

function nudgeSelectedPiece(dxCm, dyCm) {
  const res = state.lastResult;
  const selList = getSelectedIndicesList(res);
  if (!manualMove.active || !res || selList.length === 0) return;
  const gb = getGroupBounds(res, selList);
  if (!gb) return;
  const usableW = Number(res.usableW || (res.rollWidthCm - 2 * (res.selvageCm || 0)));
  const clampedDx = Math.max(-gb.minX, dxCm);
  const clampedDy = Math.max(-gb.minY, Math.min(Math.max(0, usableW - gb.maxY), dyCm));
  if (Math.abs(clampedDx) < 1e-6 && Math.abs(clampedDy) < 1e-6) return;

  const prevSnap = snapshotPlaced(res.placed);
  for (const idx of selList) {
    const it = res.placed[idx];
    it.xCm = Number(Math.max(0, (Number(it.xCm) || 0) + clampedDx).toFixed(2));
    it.yCm = Number(Math.max(0, (Number(it.yCm) || 0) + clampedDy).toFixed(2));
  }
  recomputeAndCommitManualLayout(res, true, prevSnap);
}

function mirrorSelectedPieces(axis = 'x') {
  const res = state.lastResult;
  const selList = getSelectedIndicesList(res);
  if (!manualMove.active || !res || selList.length === 0) {
    showToast('Click or box-select piece(s) on the marker first to mirror');
    return;
  }
  const prevSnap = snapshotPlaced(res.placed);
  const gb = selList.length > 1 ? getGroupBounds(res, selList) : null;

  for (const idx of selList) {
    const it = res.placed[idx];
    const p = it.pattern;
    const curAng = ((Number(it.angle) || 0) % 360 + 360) % 360;
    const { w: rotW, h: rotH } = getRotatedDims(p.widthCm, p.heightCm, curAng);

    it.mirror = !Boolean(it.mirror);
    if (axis === 'x') {
      if (curAng === 90 || curAng === 270) {
        it.angle = (curAng + 180) % 360;
      }
      if (gb) {
        const lx = (Number(it.xCm) || 0) - gb.minX;
        it.xCm = Number(Math.max(0, gb.minX + (gb.w - lx - rotW)).toFixed(2));
      }
    } else {
      if (curAng === 0 || curAng === 180) {
        it.angle = (curAng + 180) % 360;
      }
      if (gb) {
        const ly = (Number(it.yCm) || 0) - gb.minY;
        it.yCm = Number(Math.max(0, gb.minY + (gb.h - ly - rotH)).toFixed(2));
      }
    }
  }
  recomputeAndCommitManualLayout(res, true, prevSnap);
}

function undoManualMove() {
  const res = state.lastResult;
  if (!res || manualMove.history.length === 0) return;
  const prev = manualMove.history.pop();
  prev.forEach((st, i) => {
    if (res.placed[i]) {
      res.placed[i].xCm = st.xCm;
      res.placed[i].yCm = st.yCm;
      res.placed[i].angle = st.angle;
      res.placed[i].mirror = Boolean(st.mirror);
    }
  });
  recomputeAndCommitManualLayout(res, false);
}

function bindManualMoveControlsOnce() {
  if (manualMove.listenersBound) return;
  manualMove.listenersBound = true;

  const toggleManual = (forceState = null) => {
    const res = state.lastResult;
    if (!res || !res.placed || res.placed.length === 0) {
      showToast('Run nesting first before moving pieces');
      return;
    }
    const next = forceState === null ? !manualMove.active : Boolean(forceState);
    manualMove.active = next;
    if (next && !manualMove.originalSnapshot) {
      manualMove.originalSnapshot = snapshotPlaced(res.placed);
      manualMove.originalBadge = document.getElementById('marker-engine-badge')?.textContent || res.engine || '';
    }
    if (!next) {
      clearManualSelection();
      manualMove.multiSelectMode = false;
    }
    renderMarkerSVG(res);
  };

  document.getElementById('btn-manual-move')?.addEventListener('click', () => toggleManual());
  document.getElementById('btn-manual-done')?.addEventListener('click', () => toggleManual(false));
  document.getElementById('btn-manual-multiselect')?.addEventListener('click', () => {
    manualMove.multiSelectMode = !manualMove.multiSelectMode;
    const res = state.lastResult;
    if (res) updateManualMoveUI(res, findOverlappingIndices(res).pairCount);
    showToast(manualMove.multiSelectMode ? 'Multi-Select ON — click parts to add/remove, then drag any selected part to move together' : 'Multi-Select OFF');
  });
  document.getElementById('btn-manual-clear-sel')?.addEventListener('click', () => {
    clearManualSelection();
    if (state.lastResult) renderMarkerSVG(state.lastResult);
  });
  document.getElementById('btn-piece-rot90')?.addEventListener('click', () => rotateSelectedPiece(90));
  document.getElementById('btn-piece-rot180')?.addEventListener('click', () => rotateSelectedPiece(180));
  document.getElementById('btn-piece-mirror-x')?.addEventListener('click', () => mirrorSelectedPieces('x'));
  document.getElementById('btn-piece-mirror-y')?.addEventListener('click', () => mirrorSelectedPieces('y'));
  document.getElementById('btn-manual-undo')?.addEventListener('click', () => undoManualMove());
  document.getElementById('btn-manual-reset')?.addEventListener('click', () => {
    const res = state.lastResult;
    if (!res || !manualMove.originalSnapshot) return;
    const prevSnap = snapshotPlaced(res.placed);
    manualMove.originalSnapshot.forEach((st, i) => {
      if (res.placed[i]) {
        res.placed[i].xCm = st.xCm;
        res.placed[i].yCm = st.yCm;
        res.placed[i].angle = st.angle;
        res.placed[i].mirror = Boolean(st.mirror);
      }
    });
    manualMove.history.push(prevSnap);
    recomputeAndCommitManualLayout(res, false);
    showToast('Restored original auto-nested layout');
  });

  window.addEventListener('keydown', (e) => {
    if (!manualMove.active) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoManualMove();
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      rotateSelectedPiece(90);
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      rotateSelectedPiece(180);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      mirrorSelectedPieces(e.shiftKey ? 'y' : 'x');
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      if (getSelectedIndicesList(state.lastResult).length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 0.1 : 0.5;
        if (e.key === 'ArrowLeft') nudgeSelectedPiece(-step, 0);
        if (e.key === 'ArrowRight') nudgeSelectedPiece(step, 0);
        if (e.key === 'ArrowUp') nudgeSelectedPiece(0, -step);
        if (e.key === 'ArrowDown') nudgeSelectedPiece(0, step);
      }
    } else if (e.key === 'Escape') {
      if (getSelectedIndicesList(state.lastResult).length > 0) {
        clearManualSelection();
        if (state.lastResult) renderMarkerSVG(state.lastResult);
      } else {
        toggleManual(false);
      }
    }
  });
}

function snapDraggedPosition(res, excludedSet, rawX, rawY, rotW, rotH) {
  const snapEnabled = document.getElementById('chk-manual-snap')?.checked !== false;
  const usableW = Number(res.usableW || (res.rollWidthCm - 2 * (res.selvageCm || 0)));
  let x = Math.max(0, rawX);
  let y = Math.max(0, Math.min(Math.max(0, usableW - rotH), rawY));
  if (!snapEnabled) return { x, y };

  const skip = excludedSet instanceof Set ? excludedSet : new Set([excludedSet]);
  const gap = Math.max(0, Number(state.spacingCm) || 0);
  const thresh = 1.8;
  let bestDx = thresh + 1, snapX = x;
  let bestDy = thresh + 1, snapY = y;

  const tryX = (cand) => {
    if (cand < 0) return;
    const d = Math.abs(cand - x);
    if (d < bestDx) { bestDx = d; snapX = cand; }
  };
  const tryY = (cand) => {
    if (cand < 0 || cand > Math.max(0, usableW - rotH)) return;
    const d = Math.abs(cand - y);
    if (d < bestDy) { bestDy = d; snapY = cand; }
  };

  // Snap to roll boundaries
  tryX(0);
  tryY(0);
  tryY(Math.max(0, usableW - rotH));

  // Snap to neighbor edges (+/- blade gap) and flush alignments
  for (let j = 0; j < res.placed.length; j++) {
    if (skip.has(j)) continue;
    const o = res.placed[j];
    const { w: ow, h: oh } = getRotatedDims(o.pattern.widthCm, o.pattern.heightCm, o.angle);
    const ox = Number(o.xCm) || 0;
    const oy = Number(o.yCm) || 0;
    // Vertical overlap check for horizontal snapping (and vice versa)
    const yNear = !(y + rotH < oy - 2 || y > oy + oh + 2);
    const xNear = !(x + rotW < ox - 2 || x > ox + ow + 2);
    if (yNear) {
      tryX(ox + ow + gap);
      tryX(ox - rotW - gap);
    }
    tryX(ox);
    tryX(ox + ow - rotW);
    if (xNear) {
      tryY(oy + oh + gap);
      tryY(oy - rotH - gap);
    }
    tryY(oy);
    tryY(oy + oh - rotH);
  }
  return { x: snapX, y: snapY };
}

export function renderNestingResult(res, badgeOverride = null, opts = {}) {
  bindManualMoveControlsOnce();
  if (!opts.keepManualHistory) {
    manualMove.history = [];
    manualMove.originalSnapshot = snapshotPlaced(res?.placed || []);
    manualMove.originalBadge = badgeOverride || res?.engine || '';
    const maxLen = res?.placed?.length || 0;
    if (manualMove.selectedIdx >= maxLen) {
      manualMove.selectedIdx = -1;
    }
    for (const idx of [...manualMove.selectedIndices]) {
      if (idx >= maxLen) manualMove.selectedIndices.delete(idx);
    }
  }
  state.lastResult = res;

  const markerMeters = res.markerLengthCm / 100;
  const totalMeters = res.totalRollLengthCm / 100;
  const {
    layerWeightKg,
    totalWeightKg,
    usedLayerWeightKg,
    wasteLayerWeightKg,
    usedWeightKg,
    wasteWeightKg,
    totalCostEgp,
    wasteCostEgp,
    costPerUnit
  } = calculateWeightCost({
    markerLengthCm: res.markerLengthCm,
    layers: res.layers,
    metersPerKg: state.metersPerKg,
    costPerKg: state.costPerKg,
    unitsCut: res.unitsCut,
    utilization: res.utilization
  });

  const calcWeightEl = document.getElementById('lbl-calc-layer-weight');
  if (calcWeightEl) {
    calcWeightEl.textContent = `Layer: ${layerWeightKg.toFixed(2)} kg · Total: ${totalWeightKg.toFixed(2)} kg (Used ${usedWeightKg.toFixed(2)} · Lost ${wasteWeightKg.toFixed(2)} kg)`;
  }

  document.getElementById('kpi-layers').textContent = `${res.layers}`;
  document.getElementById('kpi-layers-sub').textContent = `${markerMeters.toFixed(2)} m / layer · ${res.setsSummary}`;
  document.getElementById('kpi-length').textContent = `${totalMeters.toFixed(2)} m`;
  document.getElementById('kpi-length-sub').textContent = `Cuts ${res.unitsCut} units (${res.layers} × ${markerMeters.toFixed(2)} m)`;
  document.getElementById('kpi-util').textContent = `${res.utilization.toFixed(1)}%`;
  const kpiUtilSub = document.getElementById('kpi-util-sub');
  if (kpiUtilSub) {
    kpiUtilSub.textContent = `Used: ${usedWeightKg.toFixed(2)} kg (${usedLayerWeightKg.toFixed(2)} kg/lay)`;
  }
  document.getElementById('kpi-waste').textContent = `${res.waste.toFixed(1)}%`;
  const kpiWasteSub = document.getElementById('kpi-waste-sub');
  if (kpiWasteSub) {
    kpiWasteSub.textContent = `Lost: ${wasteWeightKg.toFixed(2)} kg (${wasteLayerWeightKg.toFixed(2)} kg/lay) · ${Math.round(wasteCostEgp).toLocaleString()} EGP`;
  }
  document.getElementById('kpi-cost').textContent = `${Math.round(totalCostEgp).toLocaleString()} EGP`;
  let pcsSubText = `${totalWeightKg.toFixed(2)} kg (${layerWeightKg.toFixed(2)} kg/lay) · ${costPerUnit.toFixed(1)} EGP/unit`;
  if (state.layoutMode === 'product' && state.activeProduct && state.activeProduct !== '__ALL__') {
    const m3dSum = state.model3dSummaries?.[state.activeProduct];
    const estWeightG = Number(m3dSum?.metrics?.estFoamWeightG || 0);
    if (estWeightG > 0) {
      const foamInfo = calculateFoamCoreCost({
        estFoamWeightG: estWeightG,
        foamCostPerKg: m3dSum?.foamCostPerKg ?? state.foamCostPerKg ?? 145,
        unitsCut: res.unitsCut,
      });
      pcsSubText += ` · +Foam ${Math.round(estWeightG)}g (${foamInfo.foamCostPerUnitEgp.toFixed(1)} EGP/u)`;
    }
  }
  document.getElementById('kpi-pcs-sub').textContent = pcsSubText;

  const resolvedBadge = badgeOverride || (
    state.truePoly ? 'True Polygon · LNS Bitset' : 'Bounding-Box Mode'
  );
  document.getElementById('marker-title').textContent = `${res.label} — ${res.rollWidthCm} cm Roll`;
  document.getElementById('marker-engine-badge').textContent = resolvedBadge;
  document.getElementById('marker-layer-badge').textContent = `Final Cut: ${res.markerLengthCm.toFixed(1)} × ${res.rollWidthCm} cm (${markerMeters.toFixed(2)} m) · ×${res.layers} layers`;

  renderMarkerSVG(res);
  saveLastNestResult(res, resolvedBadge);
  return res;
}

export function runAndRenderNesting(quality = 'standard') {
  saveUiSession();
  const groupKey = state.layoutMode === 'product' ? state.activeProduct : state.activeFabric;
  const res = nestBatch(
    state.layoutMode,
    groupKey,
    state.rollWidthCm,
    state.selvageCm,
    state.spacingCm,
    state.truePoly,
    state.allow180Global,
    { quality, allow90Global: state.allow90Global, allowMirrorGlobal: state.allowMirrorGlobal, groupByProduct: state.groupByProduct, largePartsAtEdges: state.largePartsAtEdges, rectSnap: state.rectSnap }
  );
  const badge = res.engine || (
    state.truePoly
      ? (quality === 'deep' ? 'True Polygon · AccuNest LNS' : 'True Polygon · LNS Bitset')
      : 'Bounding-Box Mode'
  );
  return renderNestingResult(res, badge);
}

function renderMarkerSVG(res) {
  const svg = document.getElementById('marker-svg');
  const showGrid = Boolean(state.showRulerGrid);
  const padL = showGrid ? 58 : 48;
  const padT = 32;
  const padR = 96;
  const padB = showGrid ? 44 : 22;
  const scale = 2.4;
  const displayLenCm = Math.max(120, Math.ceil(res.markerLengthCm + 18));
  const rollWpx = displayLenCm * scale;
  const rollHpx = res.rollWidthCm * scale;
  const svgW = Math.max(680, padL + rollWpx + padR);
  const svgH = padT + rollHpx + padB;

  svg.setAttribute('width', svgW);
  svg.setAttribute('height', svgH);
  svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);

  const isDark = document.documentElement.classList.contains('dark');
  const rollBg = isDark ? '#1c1c1c' : '#f1f5f9';
  const rollStroke = isDark ? '#525252' : '#334155';
  const selvFill = isDark ? '#2b2b2b' : '#cbd5e1';
  const selvLine = isDark ? '#525252' : '#64748b';
  const axisColor = isDark ? '#d4d4d4' : '#1e293b';
  const labelPrimary = isDark ? '#fafafa' : '#090d16';
  const labelSecondary = isDark ? '#d4d4d4' : '#334155';
  const gridMinor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
  const gridMajor = isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.20)';

  const selvPx = res.selvageCm * scale;
  let html = `<rect x="${padL}" y="${padT}" width="${rollWpx}" height="${rollHpx}" fill="${rollBg}" stroke="${rollStroke}" stroke-width="1.5" rx="3"/>`;
  if (selvPx > 0) {
    html += `<rect x="${padL}" y="${padT}" width="${rollWpx}" height="${selvPx}" fill="${selvFill}" fill-opacity="0.6"/>`;
    html += `<rect x="${padL}" y="${padT + rollHpx - selvPx}" width="${rollWpx}" height="${selvPx}" fill="${selvFill}" fill-opacity="0.6"/>`;
    html += `<line x1="${padL}" y1="${padT + selvPx}" x2="${padL + rollWpx}" y2="${padT + selvPx}" stroke="${selvLine}" stroke-dasharray="4 3" stroke-width="1"/>`;
    html += `<line x1="${padL}" y1="${padT + rollHpx - selvPx}" x2="${padL + rollWpx}" y2="${padT + rollHpx - selvPx}" stroke="${selvLine}" stroke-dasharray="4 3" stroke-width="1"/>`;
  }

  // Optional 10 cm / 50 cm Measurement Ruler Grid (behind pieces)
  if (showGrid) {
    html += '<g class="ruler-grid" pointer-events="none">';
    for (let cm = 10; cm < displayLenCm; cm += 10) {
      const x = padL + cm * scale;
      const isMajor = cm % 50 === 0;
      html += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${(padT + rollHpx).toFixed(1)}" stroke="${isMajor ? gridMajor : gridMinor}" stroke-width="${isMajor ? '1' : '0.7'}"${isMajor ? '' : ' stroke-dasharray="2 3"'}/>`;
      if (!isMajor) {
        html += `<line x1="${x.toFixed(1)}" y1="${padT - 3.5}" x2="${x.toFixed(1)}" y2="${padT}" stroke="${rollStroke}" stroke-width="0.7" opacity="0.65"/>`;
      }
    }
    for (let cm = 10; cm < res.rollWidthCm; cm += 10) {
      const y = padT + cm * scale;
      const isMajor = cm % 50 === 0;
      html += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${(padL + rollWpx).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${isMajor ? gridMajor : gridMinor}" stroke-width="${isMajor ? '1' : '0.7'}"${isMajor ? '' : ' stroke-dasharray="2 3"'}/>`;
    }
    // Left-edge Y-axis cm ticks every 25 cm + bottom roll width
    for (let cm = 0; cm <= res.rollWidthCm; cm += 25) {
      const y = padT + cm * scale;
      const isMajor = cm % 50 === 0;
      html += `<line x1="${padL - (isMajor ? 6 : 4)}" y1="${y.toFixed(1)}" x2="${padL}" y2="${y.toFixed(1)}" stroke="${rollStroke}" stroke-width="${isMajor ? '1' : '0.8'}"/>`;
      html += `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="${isMajor ? '10' : '9'}" font-weight="${isMajor ? '600' : '500'}" fill="${axisColor}">${cm}</text>`;
    }
    if (res.rollWidthCm % 25 !== 0) {
      const yEnd = padT + rollHpx;
      html += `<line x1="${padL - 6}" y1="${yEnd.toFixed(1)}" x2="${padL}" y2="${yEnd.toFixed(1)}" stroke="${rollStroke}" stroke-width="1"/>`;
      html += `<text x="${padL - 8}" y="${(yEnd + 3.5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="700" fill="${axisColor}">${res.rollWidthCm}</text>`;
    }
    if (res.selvageCm > 0) {
      html += `<text x="${padL + 6}" y="${(padT + selvPx - 2).toFixed(1)}" font-size="8.5" font-weight="600" fill="${axisColor}" opacity="0.8">Selvage ${res.selvageCm}cm</text>`;
    }
    html += '</g>';
  }

  for (let cm = 0; cm <= displayLenCm; cm += 50) {
    const x = padL + cm * scale;
    html += `<line x1="${x}" y1="${padT - 6}" x2="${x}" y2="${padT}" stroke="${rollStroke}" stroke-width="1"/>`;
    html += `<text x="${x}" y="${padT - 10}" text-anchor="middle" font-size="11" fill="${axisColor}">${cm === 0 ? '0' : (cm / 100).toFixed(1) + 'm'}</text>`;
  }
  if (!showGrid) {
    html += `<text x="${padL - 8}" y="${padT + rollHpx / 2 + 4}" text-anchor="end" font-size="11" font-weight="600" fill="${axisColor}">${res.rollWidthCm}cm</text>`;
  }

  if (res.markerLengthCm > 0) {
    const cutX = padL + res.markerLengthCm * scale;
    const cutLabel = `${res.markerLengthCm.toFixed(1)} cm (${(res.markerLengthCm / 100).toFixed(2)} m)`;
    const badgeW = Math.max(92, cutLabel.length * 6.8 + 12);
    const badgeX = cutX + 5;
    const badgeY = padT + 2;
    const badgeBg = isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
    const badgeText = isDark ? '#fca5a5' : '#dc2626';
    html += `<line x1="${cutX}" y1="${padT - 4}" x2="${cutX}" y2="${padT + rollHpx + 4}" stroke="#ef4444" stroke-width="1.8" stroke-dasharray="5 3"/>`;
    html += `<rect x="${badgeX}" y="${badgeY}" width="${badgeW.toFixed(1)}" height="18" rx="4" fill="${badgeBg}" stroke="#ef4444" stroke-width="0.9"/>`;
    html += `<text x="${badgeX + 6}" y="${badgeY + 12.5}" font-size="11" font-weight="700" fill="${badgeText}">${cutLabel}</text>`;
  }

  // Compute 1-based part number within each product
  const partNumInProduct = new Map();
  const prodCounters = new Map();
  for (const pat of state.patterns) {
    const nextNum = (prodCounters.get(pat.product) || 0) + 1;
    prodCounters.set(pat.product, nextNum);
    partNumInProduct.set(pat.id, nextNum);
  }

  const { overlapping, pairCount } = findOverlappingIndices(res);
  updateManualMoveUI(res, pairCount);

  const seenProducts = new Map();
  const colorRefList = [...new Set([
    ...getActiveOrderProducts(),
    ...(res.placed || []).map(it => it.pattern?.product).filter(Boolean),
  ])];

  res.placed.forEach((item, idx) => {
    const p = item.pattern;
    const prodKey = p.product || p.id || 'Product';
    const prodColor = getProductColor(prodKey, colorRefList);
    if (!seenProducts.has(prodKey)) {
      seenProducts.set(prodKey, { product: prodKey, color: prodColor, count: 0 });
    }
    seenProducts.get(prodKey).count++;

    const pts = transformPoly(p.poly, p.widthCm * scale, p.heightCm * scale, item.angle, Boolean(item.mirror));
    const { w: rotW, h: rotH } = getRotatedDims(p.widthCm * scale, p.heightCm * scale, item.angle);
    const ox = padL + item.xCm * scale;
    const oy = padT + selvPx + item.yCm * scale;
    const d = polyToSmoothSvgPath(pts.map(([x, y]) => [ox + x, oy + y]), 1);
    const cx = ox + rotW / 2;
    const cy = oy + rotH / 2;
    const arrow = p.orientation === 'vertical' ? '↕' : '↔';
    const partNo = partNumInProduct.get(p.id) || 1;
    const codeLabel = `${p.product} #${partNo}`;
    const rawName = String(p.name || p.id || '').trim();
    const isSelected = manualMove.active && (manualMove.selectedIndices.has(idx) || manualMove.selectedIdx === idx);
    const isOverlapping = overlapping.has(idx);
    const strokeCol = isOverlapping ? '#ef4444' : (isSelected ? '#f59e0b' : prodColor);
    const strokeW = isSelected ? '2.6' : (isOverlapping ? '2.2' : '1.6');
    const cursorCls = manualMove.active ? 'cursor-grab' : 'cursor-pointer';

    html += `<g class="placed-piece ${cursorCls}" data-pidx="${idx}">`;
    html += `<path d="${d}" fill="${isOverlapping ? '#ef4444' : prodColor}" fill-opacity="${isOverlapping ? '0.35' : (isDark ? '0.32' : '0.24')}" stroke="${strokeCol}" stroke-width="${strokeW}"${isSelected ? ' stroke-dasharray="5 3"' : ''}/>`;
    const livePat =
      (p.id ? state.patterns.find((x) => x && x.id === p.id) : null) ||
      (p.product && p.name ? state.patterns.find((x) => x && x.product === p.product && x.name === p.name) : null);
    const resolvedDirMark = livePat ? (livePat.directionMark || '') : (p.directionMark || '');
    if (resolvedDirMark) {
      html += buildDirectionMarkSvg(
        resolvedDirMark,
        ox,
        oy,
        p.widthCm * scale,
        p.heightCm * scale,
        item.angle,
        Boolean(item.mirror),
        { color: isDark ? '#fbbf24' : '#dc2626' }
      );
    }

    // Rotate text -90° along tall narrow vertical strips so every piece gets a clear label
    const showLabels = state.userSettings?.showMarkerLabels !== false;
    const rotateLabel = rotH > rotW * 1.65 && rotH > 32;
    const availW = rotateLabel ? rotH : rotW;
    const availH = rotateLabel ? rotW : rotH;

    if (showLabels && availW >= 18 && availH >= 10) {
      const transformAttr = rotateLabel ? ` transform="rotate(-90 ${cx.toFixed(1)} ${cy.toFixed(1)})"` : '';
      const maxChars = Math.max(4, Math.floor((availW - 8) / 5.2));
      const clipText = (txt, limit) => (txt.length > limit ? txt.slice(0, Math.max(2, limit - 1)) + '…' : txt);

      html += `<g${transformAttr} pointer-events="none">`;
      if (availH >= 36 && availW >= 36) {
        const fs1 = Math.max(8, Math.min(11, availW / 9.5, availH / 3.8));
        const fs2 = Math.max(7.5, Math.min(9.5, fs1 * 0.86));
        const fs3 = Math.max(7, Math.min(8.5, fs1 * 0.78));
        const line1 = escapeHtml(clipText(codeLabel, Math.max(5, Math.floor((availW - 8) / (fs1 * 0.62)))));
        const line2 = escapeHtml(clipText(rawName, Math.max(5, Math.floor((availW - 8) / (fs2 * 0.58)))));
        html += `<text x="${cx.toFixed(1)}" y="${(cy - fs2 * 0.85).toFixed(1)}" text-anchor="middle" font-size="${fs1.toFixed(1)}" font-weight="700" fill="${labelPrimary}">${line1}</text>`;
        html += `<text x="${cx.toFixed(1)}" y="${(cy + fs2 * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fs2.toFixed(1)}" font-weight="500" fill="${labelPrimary}">${line2}</text>`;
        html += `<text x="${cx.toFixed(1)}" y="${(cy + fs2 * 0.35 + fs3 * 1.25).toFixed(1)}" text-anchor="middle" font-size="${fs3.toFixed(1)}" fill="${labelSecondary}">${arrow} ${item.angle}°${item.mirror ? ' · M' : ''}</text>`;
      } else if (availH >= 22 && availW >= 28) {
        const fs1 = Math.max(7.5, Math.min(9.8, availH * 0.38));
        const fs2 = Math.max(7, Math.min(8.5, availH * 0.32));
        const line1 = escapeHtml(clipText(codeLabel, Math.max(4, Math.floor((availW - 6) / (fs1 * 0.6)))));
        const line2 = escapeHtml(clipText(rawName, Math.max(4, Math.floor((availW - 6) / (fs2 * 0.58)))));
        html += `<text x="${cx.toFixed(1)}" y="${(cy - 1.5).toFixed(1)}" text-anchor="middle" font-size="${fs1.toFixed(1)}" font-weight="700" fill="${labelPrimary}">${line1}</text>`;
        html += `<text x="${cx.toFixed(1)}" y="${(cy + fs2 * 1.05).toFixed(1)}" text-anchor="middle" font-size="${fs2.toFixed(1)}" fill="${labelSecondary}">${line2}</text>`;
      } else {
        const fs = Math.max(6.5, Math.min(9, availH * 0.65));
        const combined = clipText(`${codeLabel} · ${rawName}`, maxChars);
        html += `<text x="${cx.toFixed(1)}" y="${(cy + fs * 0.34).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="700" fill="${labelPrimary}">${escapeHtml(combined)}</text>`;
      }
      html += '</g>';
    }
    html += '</g>';
  });

  if (res.placed.length === 0) {
    html += `<text x="${svgW / 2}" y="${svgH / 2}" text-anchor="middle" font-size="14" fill="#64748b">No pieces scheduled. Add a product to the order or increase Target Qty.</text>`;
  }

  // Per-50cm Column Width & Safety Margin Strip along the bottom when Ruler Grid is ON
  if (showGrid && res.placed.length > 0 && res.markerLengthCm > 0) {
    const usableW = Math.max(1, Number(res.usableW) || (res.rollWidthCm - 2 * res.selvageCm));
    const colStep = 50;
    const totalCols = Math.max(1, Math.ceil(res.markerLengthCm / colStep));
    const pieceBoxes = res.placed.map((item) => {
      const p = item.pattern;
      const { w: rw, h: rh } = getRotatedDims(p.widthCm, p.heightCm, item.angle);
      return {
        minX: item.xCm,
        maxX: item.xCm + rw,
        minY: item.yCm,
        maxY: item.yCm + rh,
      };
    });

    const barY = padT + rollHpx + 10;
    html += '<g class="column-margin-strip" pointer-events="none">';
    html += `<text x="${padL - 8}" y="${(barY + 13).toFixed(1)}" text-anchor="end" font-size="9" font-weight="700" fill="${axisColor}">Width</text>`;
    for (let c = 0; c < totalCols; c++) {
      const cx0 = c * colStep;
      const cx1 = Math.min(res.markerLengthCm, (c + 1) * colStep);
      const colWpx = Math.max(40, (cx1 - cx0) * scale);
      const bx = padL + cx0 * scale + 2;
      const bw = Math.max(36, colWpx - 4);
      let colMinY = Infinity;
      let colMaxY = -Infinity;
      for (const b of pieceBoxes) {
        if (b.maxX > cx0 + 0.5 && b.minX < cx1 - 0.5) {
          if (b.minY < colMinY) colMinY = b.minY;
          if (b.maxY > colMaxY) colMaxY = b.maxY;
        }
      }
      if (!Number.isFinite(colMinY) || !Number.isFinite(colMaxY)) continue;
      const usedCm = Math.max(0, Math.min(usableW, colMaxY) - Math.max(0, colMinY));
      const freeCm = usableW - usedCm;

      let pillFill, pillStroke, pillTxt;
      if (freeCm >= 2.0) {
        pillFill = isDark ? 'rgba(16, 185, 129, 0.20)' : '#d1fae5';
        pillStroke = isDark ? '#34d399' : '#10b981';
        pillTxt = isDark ? '#6ee7b7' : '#065f46';
      } else if (freeCm >= 0.5) {
        pillFill = isDark ? 'rgba(245, 158, 11, 0.22)' : '#fef3c7';
        pillStroke = isDark ? '#fbbf24' : '#d97706';
        pillTxt = isDark ? '#fcd34d' : '#92400e';
      } else {
        pillFill = isDark ? 'rgba(244, 63, 94, 0.22)' : '#ffe4e6';
        pillStroke = isDark ? '#fb7185' : '#e11d48';
        pillTxt = isDark ? '#fda4af' : '#9f1239';
      }

      const label = bw >= 86
        ? `${usedCm.toFixed(1)}cm (${freeCm >= 0 ? '+' : ''}${freeCm.toFixed(1)})`
        : `${usedCm.toFixed(0)}cm`;
      html += `<rect x="${bx.toFixed(1)}" y="${barY.toFixed(1)}" width="${bw.toFixed(1)}" height="20" rx="5" fill="${pillFill}" stroke="${pillStroke}" stroke-width="1"/>`;
      html += `<text x="${(bx + bw / 2).toFixed(1)}" y="${(barY + 13.5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${pillTxt}">${label}</text>`;
    }
    html += '</g>';
  }

  svg.innerHTML = html;

  const pieceElByIdx = new Map();
  svg.querySelectorAll('.placed-piece').forEach(el => {
    pieceElByIdx.set(parseInt(el.dataset.pidx, 10), el);
  });

  // Marquee Box-Select on empty roll background in Manual Move Mode
  svg.onpointerdown = (e) => {
    if (!manualMove.active || e.button !== 0) return;
    if (e.target.closest && e.target.closest('.placed-piece')) return;
    e.preventDefault();
    const svgRect = svg.getBoundingClientRect();
    const pxPerUnit = svgRect.width > 0 ? (svgRect.width / svgW) : 1;
    const startX = (e.clientX - svgRect.left) / pxPerUnit;
    const startY = (e.clientY - svgRect.top) / pxPerUnit;

    const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    box.setAttribute('x', startX.toFixed(1));
    box.setAttribute('y', startY.toFixed(1));
    box.setAttribute('width', '0');
    box.setAttribute('height', '0');
    box.setAttribute('fill', 'rgba(99, 102, 241, 0.16)');
    box.setAttribute('stroke', '#6366f1');
    box.setAttribute('stroke-width', '1.5');
    box.setAttribute('stroke-dasharray', '4 3');
    box.setAttribute('pointer-events', 'none');
    svg.appendChild(box);

    manualMove.marquee = {
      startX,
      startY,
      curX: startX,
      curY: startY,
      pxPerUnit,
      svgRect,
      additive: Boolean(e.shiftKey || e.ctrlKey || e.metaKey || manualMove.multiSelectMode),
      moved: false,
      box
    };
    try { svg.setPointerCapture(e.pointerId); } catch (_) {}
  };

  svg.onpointermove = (e) => {
    const mq = manualMove.marquee;
    if (!mq) return;
    mq.curX = (e.clientX - mq.svgRect.left) / mq.pxPerUnit;
    mq.curY = (e.clientY - mq.svgRect.top) / mq.pxPerUnit;
    const x = Math.min(mq.startX, mq.curX);
    const y = Math.min(mq.startY, mq.curY);
    const w = Math.abs(mq.curX - mq.startX);
    const h = Math.abs(mq.curY - mq.startY);
    if (w > 4 || h > 4) mq.moved = true;
    mq.box.setAttribute('x', x.toFixed(1));
    mq.box.setAttribute('y', y.toFixed(1));
    mq.box.setAttribute('width', w.toFixed(1));
    mq.box.setAttribute('height', h.toFixed(1));
  };

  const finishMarquee = (e) => {
    const mq = manualMove.marquee;
    if (!mq) return;
    manualMove.marquee = null;
    mq.box.remove();
    try { svg.releasePointerCapture(e.pointerId); } catch (_) {}

    if (!mq.moved) {
      if (!mq.additive) {
        clearManualSelection();
        renderMarkerSVG(res);
      }
      return;
    }

    const bx0 = (Math.min(mq.startX, mq.curX) - padL) / scale;
    const bx1 = (Math.max(mq.startX, mq.curX) - padL) / scale;
    const by0 = (Math.min(mq.startY, mq.curY) - padT - selvPx) / scale;
    const by1 = (Math.max(mq.startY, mq.curY) - padT - selvPx) / scale;

    if (!mq.additive) manualMove.selectedIndices.clear();
    let lastHit = manualMove.selectedIdx;
    res.placed.forEach((item, i) => {
      const { w: rw, h: rh } = getRotatedDims(item.pattern.widthCm, item.pattern.heightCm, item.angle);
      const px0 = Number(item.xCm) || 0;
      const py0 = Number(item.yCm) || 0;
      if (px0 + rw >= bx0 && px0 <= bx1 && py0 + rh >= by0 && py0 <= by1) {
        manualMove.selectedIndices.add(i);
        lastHit = i;
      }
    });
    manualMove.selectedIdx = manualMove.selectedIndices.size > 0 ? lastHit : -1;
    renderMarkerSVG(res);
  };
  svg.onpointerup = finishMarquee;
  svg.onpointercancel = finishMarquee;

  svg.querySelectorAll('.placed-piece').forEach(g => {
    const pidx = parseInt(g.dataset.pidx, 10);

    // Interactive Drag-and-Drop (Single & Multi-Select Group Move) in Manual Move Mode
    g.addEventListener('pointerdown', (e) => {
      if (!manualMove.active || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const item = res.placed[pidx];
      if (!item) return;

      const isMultiGesture = Boolean(e.shiftKey || e.ctrlKey || e.metaKey || manualMove.multiSelectMode);
      const wasAlreadySelected = manualMove.selectedIndices.has(pidx);

      if (isMultiGesture) {
        if (!wasAlreadySelected) {
          manualMove.selectedIndices.add(pidx);
          manualMove.selectedIdx = pidx;
        }
      } else if (!wasAlreadySelected) {
        setSingleSelection(pidx);
      } else {
        manualMove.selectedIdx = pidx;
      }

      const activeIndices = getSelectedIndicesList(res);
      const activeSet = new Set(activeIndices);
      const gb = getGroupBounds(res, activeIndices);
      if (!gb) return;

      const svgRect = svg.getBoundingClientRect();
      const pxPerUnit = svgRect.width > 0 ? (svgRect.width / svgW) : 1;

      const itemsMeta = activeIndices.map(idx => ({
        idx,
        origX: Number(res.placed[idx].xCm) || 0,
        origY: Number(res.placed[idx].yCm) || 0,
        el: pieceElByIdx.get(idx) || null
      }));

      manualMove.drag = {
        idx: pidx,
        activeIndices,
        activeSet,
        itemsMeta,
        toggleOffOnClick: isMultiGesture && wasAlreadySelected,
        startClientX: e.clientX,
        startClientY: e.clientY,
        groupOrigX: gb.minX,
        groupOrigY: gb.minY,
        groupW: gb.w,
        groupH: gb.h,
        dxApplied: 0,
        dyApplied: 0,
        pxPerCmScreen: scale * pxPerUnit,
        prevSnap: snapshotPlaced(res.placed),
        moved: false,
        el: g
      };

      for (const m of itemsMeta) {
        if (m.el) {
          m.el.classList.add('cursor-grabbing');
          svg.appendChild(m.el); // Bring all dragged pieces to front
        }
      }
      try { g.setPointerCapture(e.pointerId); } catch (_) {}
      updateManualMoveUI(res, pairCount);
    });

    g.addEventListener('pointermove', (e) => {
      const dr = manualMove.drag;
      if (!dr || dr.idx !== pidx) return;
      const dxCm = (e.clientX - dr.startClientX) / dr.pxPerCmScreen;
      const dyCm = (e.clientY - dr.startClientY) / dr.pxPerCmScreen;
      if (Math.hypot(dxCm, dyCm) > 0.15) dr.moved = true;

      const snapped = snapDraggedPosition(
        res,
        dr.activeSet,
        dr.groupOrigX + dxCm,
        dr.groupOrigY + dyCm,
        dr.groupW,
        dr.groupH
      );
      dr.dxApplied = snapped.x - dr.groupOrigX;
      dr.dyApplied = snapped.y - dr.groupOrigY;

      const txPx = dr.dxApplied * scale;
      const tyPx = dr.dyApplied * scale;
      const tfStr = `translate(${txPx.toFixed(2)}, ${tyPx.toFixed(2)})`;
      for (const m of dr.itemsMeta) {
        if (m.el) m.el.setAttribute('transform', tfStr);
      }

      const selLbl = document.getElementById('manual-selected-label');
      if (selLbl) {
        if (dr.activeIndices.length > 1) {
          selLbl.textContent = `Moving ${dr.activeIndices.length} pieces (${dr.groupW.toFixed(1)}×${dr.groupH.toFixed(1)} cm) @ X=${snapped.x.toFixed(1)}, Y=${snapped.y.toFixed(1)} cm`;
        } else {
          const it = res.placed[pidx];
          selLbl.textContent = `Moving: ${it.pattern.id} (${dr.groupW.toFixed(1)}×${dr.groupH.toFixed(1)} cm · ${it.angle}°) @ X=${snapped.x.toFixed(1)}, Y=${snapped.y.toFixed(1)} cm`;
        }
      }
    });

    const finishDrag = (e) => {
      const dr = manualMove.drag;
      if (!dr || dr.idx !== pidx) return;
      manualMove.drag = null;
      for (const m of dr.itemsMeta) {
        if (m.el) m.el.classList.remove('cursor-grabbing');
      }
      try { g.releasePointerCapture(e.pointerId); } catch (_) {}
      if (dr.moved) {
        for (const m of dr.itemsMeta) {
          res.placed[m.idx].xCm = Number(Math.max(0, m.origX + dr.dxApplied).toFixed(2));
          res.placed[m.idx].yCm = Number(Math.max(0, m.origY + dr.dyApplied).toFixed(2));
        }
        recomputeAndCommitManualLayout(res, true, dr.prevSnap);
      } else {
        if (dr.toggleOffOnClick) {
          toggleSelectionIdx(pidx);
        }
        renderMarkerSVG(res);
      }
    };
    g.addEventListener('pointerup', finishDrag);
    g.addEventListener('pointercancel', finishDrag);

    g.addEventListener('click', () => {
      const item = res.placed[pidx];
      const p = state.patterns.find(x => x.id === item.pattern.id) || item.pattern;
      const insp = document.getElementById('piece-inspector');
      const infoSpan = document.createElement('span');
      infoSpan.textContent = `${p.id} (${p.name}) [${p.fabric}] · X=${item.xCm.toFixed(1)}, Y=${(item.yCm + res.selvageCm).toFixed(1)} cm · ${item.angle}°`;

      const isPaired = Boolean(p.pairOpposite);
      const pairBtn = document.createElement('button');
      pairBtn.type = 'button';
      pairBtn.className = isPaired
        ? 'ml-2 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition inline-flex items-center gap-1'
        : 'ml-2 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition inline-flex items-center gap-1';
      pairBtn.textContent = isPaired
        ? `⇄ ${p.id}: Opposite 0°/180° ON (Click to Lock 0°)`
        : `⇄ Pair ${p.id} Opposite (0°/180°)`;
      pairBtn.addEventListener('click', () => {
        p.pairOpposite = !p.pairOpposite;
        if (p.pairOpposite) p.allow180 = true;
        saveState();
        renderPatternLibrary();
        runAndRenderNesting();
        showToast(
          p.pairOpposite
            ? `Enabled opposite 0°/180° pairing for ${p.id} to minimize waste`
            : `Disabled opposite override for ${p.id}`
        );
      });

      insp.replaceChildren(infoSpan, pairBtn);
      insp.classList.add('text-blue-700');
    });
  });

  const legendEl = document.getElementById('marker-legend');
  if (legendEl) {
    const legendNodes = [...seenProducts.values()].map(entry => {
      const pill = document.createElement('span');
      pill.className = 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-50 border border-slate-200 text-slate-800';
      const swatch = document.createElement('span');
      swatch.className = 'w-3 h-3 rounded-full inline-block shrink-0';
      swatch.style.backgroundColor = entry.color;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'font-bold';
      nameSpan.setAttribute('dir', 'auto');
      nameSpan.textContent = entry.product;
      const cntSpan = document.createElement('span');
      cntSpan.className = 'text-slate-500 tabular-nums';
      cntSpan.textContent = `(${entry.count} pcs)`;
      pill.append(swatch, nameSpan, cntSpan);
      return pill;
    });
    legendEl.replaceChildren(...legendNodes);
  }
}

export function renderMaterialsBar() {
  const list = document.getElementById('materials-list');
  const chips = state.materials.map(m => {
    const count = state.patterns.filter(p => p.fabric === m.name).length;

    const chip = document.createElement('div');
    chip.className = 'inline-flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'font-semibold text-slate-800';
    nameSpan.textContent = m.name;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'text-slate-400';
    const { metersPerKg, costPerKg } = resolveMaterialCostConfig(m, state);
    metaSpan.textContent = `${m.defaultWidthCm}cm · ${metersPerKg} m/kg · ${costPerKg} EGP/kg · ${m.allow180 ? '0°/180°' : '0° Lock'}`;

    const countSpan = document.createElement('span');
    countSpan.className = 'px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 font-semibold';
    countSpan.textContent = `${count} pcs`;

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.title = `Edit ${m.name}`;
    editBtn.className = 'text-slate-400 hover:text-blue-600 p-0.5 rounded transition';
    const editIcon = document.createElement('i');
    editIcon.setAttribute('data-lucide', 'pencil');
    editIcon.className = 'w-3.5 h-3.5';
    editBtn.appendChild(editIcon);
    editBtn.addEventListener('click', () => {
      if (_onEditMaterial) _onEditMaterial(m.name);
    });

    chip.append(nameSpan, metaSpan, countSpan, editBtn);

    if (state.materials.length > 1) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.title = `Delete ${m.name}`;
      delBtn.className = 'text-slate-400 hover:text-rose-600 p-0.5 rounded transition';
      const delIcon = document.createElement('i');
      delIcon.setAttribute('data-lucide', 'trash-2');
      delIcon.className = 'w-3.5 h-3.5';
      delBtn.appendChild(delIcon);
      delBtn.addEventListener('click', () => {
        deleteMaterialByName(m.name);
      });
      chip.appendChild(delBtn);
    }

    return chip;
  });
  list.replaceChildren(...chips);

  const fabrics = getUniqueFabrics();
  populateSelectOptions(document.getElementById('dig-fabric'), fabrics);
  populateSelectOptions(document.getElementById('new-prod-fabric'), fabrics);
  syncRollMaterialSelect();
  const delRollMatBtn = document.getElementById('btn-delete-roll-material');
  if (delRollMatBtn) {
    const canDel = state.materials.length > 1;
    delRollMatBtn.disabled = !canDel;
    delRollMatBtn.classList.toggle('opacity-40', !canDel);
    delRollMatBtn.classList.toggle('cursor-not-allowed', !canDel);
  }
  window.lucide?.createIcons();
}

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

export function compressCoverImageFile(file, maxW = 800, maxH = 600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function buildPartSvg(p, svgW = 164, svgH = 116, pad = 12) {
  const maxW = svgW - pad * 2, maxH = svgH - pad * 2;
  const wCm = Math.max(0.5, Number(p.widthCm) || 1);
  const hCm = Math.max(0.5, Number(p.heightCm) || 1);
  const poly = Array.isArray(p.poly) && p.poly.length >= 3 ? p.poly : [[0, 0], [1, 0], [1, 1], [0, 1]];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [nx, ny] of poly) {
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);
  const scale = Math.min(maxW / wCm, maxH / hCm);
  const boxW = Math.max(12, wCm * scale);
  const boxH = Math.max(12, hCm * scale);
  const ox = (svgW - boxW) / 2;
  const oy = (svgH - boxH) / 2;
  const d = polyToSmoothSvgPath(
    poly.map(([nx, ny]) => [
      ox + ((nx - minX) / spanX) * boxW,
      oy + ((ny - minY) / spanY) * boxH
    ]),
    1
  );
  const safeColor = escapeHtml(p.color || '#2563eb');
  const dirMarkSvg = p.directionMark
    ? buildDirectionMarkSvg(p.directionMark, ox, oy, boxW, boxH, 0, false, { color: '#dc2626' })
    : '';
  return `<svg width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" preserveAspectRatio="xMidYMid meet" class="w-full max-w-[${svgW}px] h-[${svgH}px] block"><path d="${d}" fill="${safeColor}" fill-opacity="0.22" stroke="${safeColor}" stroke-width="1.8" stroke-linejoin="round"/>${dirMarkSvg}</svg>`;
}

let savedLibraryScrollY = null;
let lastOpenedLibraryProduct = null;

function makeUniquePatternId(baseId) {
  const used = new Set(state.patterns.map(p => p.id));
  const cleanBase = String(baseId || 'PART').trim().slice(0, 72) || 'PART';
  if (!used.has(cleanBase)) return cleanBase;
  let n = 2;
  while (used.has(`${cleanBase}-${n}`)) n++;
  return `${cleanBase}-${n}`;
}

function openCopyPatternModal({ mode, partId = null, productName = null }) {
  document.getElementById('copy-pattern-modal')?.remove();

  const fabrics = getUniqueFabrics();
  const prods = [...new Set(state.patterns.map(p => p.product).filter(Boolean))];
  const srcPart = mode === 'part' ? state.patterns.find(p => p.id === partId) : null;
  const srcParts = mode === 'product' ? state.patterns.filter(p => p.product === productName) : [];
  if (mode === 'part' && !srcPart) return;
  if (mode === 'product' && srcParts.length === 0) return;

  const currentFab = mode === 'part' ? srcPart.fabric : (srcParts[0]?.fabric || fabrics[0] || '');
  const altFab = fabrics.find(f => f !== currentFab) || currentFab || (state.materials[0]?.name || 'Heidi (هايدي)');

  const overlay = document.createElement('div');
  overlay.id = 'copy-pattern-modal';
  overlay.className = 'fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4';

  const card = document.createElement('div');
  card.className = 'bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden';

  const header = document.createElement('div');
  header.className = 'px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between gap-2';
  const hTitle = document.createElement('h3');
  hTitle.className = 'text-sm font-bold';
  hTitle.textContent = mode === 'part'
    ? `Copy Part: ${srcPart.name || srcPart.id}`
    : `Copy Product: ${productName} (${srcParts.length} parts)`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'text-slate-300 hover:text-white px-1.5 py-0.5 rounded-lg text-sm font-bold';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => overlay.remove());
  header.append(hTitle, closeBtn);

  const form = document.createElement('form');
  form.className = 'p-5 space-y-4 text-xs';

  const makeField = (labelText, inputEl, hintText = '') => {
    const wrap = document.createElement('div');
    wrap.className = 'space-y-1';
    const lbl = document.createElement('label');
    lbl.className = 'block text-xs font-semibold text-slate-700';
    lbl.textContent = labelText;
    wrap.append(lbl, inputEl);
    if (hintText) {
      const hint = document.createElement('p');
      hint.className = 'text-[11px] text-slate-500';
      hint.textContent = hintText;
      wrap.appendChild(hint);
    }
    return wrap;
  };

  // Fabric Material Selector
  const fabSel = document.createElement('select');
  fabSel.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500';
  if (mode === 'product') {
    const keepOpt = document.createElement('option');
    keepOpt.value = '__KEEP__';
    keepOpt.textContent = 'Keep original fabric for each part';
    fabSel.appendChild(keepOpt);
  }
  for (const f of fabrics) {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    if (f === altFab) opt.selected = true;
    fabSel.appendChild(opt);
  }

  let nameInput, prodInput;
  if (mode === 'part') {
    nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.required = true;
    nameInput.dir = 'auto';
    nameInput.value = `${srcPart.name || srcPart.id} (${altFab})`;
    nameInput.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500';

    let nameEdited = false;
    nameInput.addEventListener('input', () => { nameEdited = true; });
    fabSel.addEventListener('change', () => {
      if (!nameEdited) nameInput.value = `${srcPart.name || srcPart.id} (${fabSel.value})`;
    });

    const dlId = 'copy-part-prod-datalist';
    const dl = document.createElement('datalist');
    dl.id = dlId;
    for (const pr of prods) {
      const opt = document.createElement('option');
      opt.value = pr;
      dl.appendChild(opt);
    }
    prodInput = document.createElement('input');
    prodInput.type = 'text';
    prodInput.required = true;
    prodInput.dir = 'auto';
    prodInput.setAttribute('list', dlId);
    prodInput.value = srcPart.product;
    prodInput.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500';

    form.append(
      makeField('Target Fabric Material', fabSel, 'Exact dimensions & curves are preserved; fabric grain/flip rules apply automatically.'),
      makeField('New Part Name', nameInput),
      makeField('Target Product (same or different product)', prodInput, 'Keep the same product name or type another/new product name.'),
      dl
    );
  } else {
    prodInput = document.createElement('input');
    prodInput.type = 'text';
    prodInput.required = true;
    prodInput.dir = 'auto';
    prodInput.value = `${productName} - ${altFab}`;
    prodInput.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500';

    let prodEdited = false;
    prodInput.addEventListener('input', () => { prodEdited = true; });
    fabSel.addEventListener('change', () => {
      if (!prodEdited) {
        prodInput.value = fabSel.value === '__KEEP__' ? `${productName} (Copy)` : `${productName} - ${fabSel.value}`;
      }
    });

    form.append(
      makeField('Target Fabric Material', fabSel, 'All parts of this product will be copied with their exact dimensions & shapes.'),
      makeField('New Product Name', prodInput)
    );
  }

  const footer = document.createElement('div');
  footer.className = 'flex items-center justify-end gap-2 pt-2 border-t border-slate-100';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => overlay.remove());

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition';
  submitBtn.textContent = mode === 'part' ? 'Copy Part' : 'Copy Product';
  footer.append(cancelBtn, submitBtn);
  form.appendChild(footer);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const targetFab = fabSel.value;
    if (mode === 'part') {
      const targetProd = prodInput.value.trim() || srcPart.product;
      const newName = nameInput.value.trim() || `${srcPart.name || srcPart.id} (Copy)`;
      const mat = getMaterialObj(targetFab);
      const newId = makeUniquePatternId(`${targetProd}-${srcPart.id.split('-').pop() || 'copy'}`);
      const clone = {
        ...srcPart,
        id: newId,
        product: targetProd,
        name: newName,
        fabric: targetFab,
        allow180: mat.allow180 === false ? false : Boolean(srcPart.allow180),
        pairOpposite: mat.allow180 === false ? false : Boolean(srcPart.pairOpposite),
        poly: Array.isArray(srcPart.poly) ? srcPart.poly.map(([x, y]) => [x, y]) : [[0, 0], [1, 0], [1, 1], [0, 1]]
      };
      state.patterns.push(clone);
      state.selectedLibraryProduct = targetProd;
      saveState();
      renderMaterialsBar();
      renderOrderInputs();
      renderGroupPills();
      renderPatternLibrary();
      runAndRenderNesting();
      overlay.remove();
      showToast(`Copied "${newName}" to ${targetFab} (${clone.widthCm}×${clone.heightCm} cm)`);
    } else {
      const newProd = prodInput.value.trim();
      if (!newProd) return;
      if (state.patterns.some(p => p.product === newProd)) {
        showToast(`Product "${newProd}" already exists — choose a different name`);
        prodInput.focus();
        return;
      }
      const keepOrigFab = targetFab === '__KEEP__';
      const targetMat = keepOrigFab ? null : getMaterialObj(targetFab);
      srcParts.forEach((sp, idx) => {
        const fab = keepOrigFab ? sp.fabric : targetFab;
        const allow180 = keepOrigFab
          ? Boolean(sp.allow180)
          : (targetMat && targetMat.allow180 === false ? false : Boolean(sp.allow180));
        const clone = {
          ...sp,
          id: makeUniquePatternId(`${newProd}-${idx + 1}`),
          product: newProd,
          fabric: fab,
          allow180,
          pairOpposite: allow180 ? Boolean(sp.pairOpposite) : false,
          poly: Array.isArray(sp.poly) ? sp.poly.map(([x, y]) => [x, y]) : [[0, 0], [1, 0], [1, 1], [0, 1]]
        };
        state.patterns.push(clone);
      });
      if (state.productCovers && state.productCovers[productName]) {
        state.productCovers[newProd] = state.productCovers[productName];
      }
      const cat = getProductCategory(productName);
      if (cat) setProductCategory(newProd, cat);

      state.selectedLibraryProduct = newProd;
      saveUiSession();
      saveState();
      renderMaterialsBar();
      renderOrderInputs();
      renderGroupPills();
      renderPatternLibrary();
      runAndRenderNesting();
      overlay.remove();
      showToast(`Copied "${productName}" → "${newProd}" (${srcParts.length} parts${keepOrigFab ? '' : ` · ${targetFab}`})`);
    }
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  card.append(header, form);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
}

function openBulkCopyProductsModal(selectedProds, presetCat = '') {
  document.getElementById('bulk-copy-products-modal')?.remove();
  const prodsToCopy = (selectedProds || []).filter(p => state.patterns.some(pat => pat.product === p));
  if (prodsToCopy.length === 0) {
    showToast('Select at least one model first');
    return;
  }

  const fabrics = getUniqueFabrics();
  const categories = getUniqueCategories();

  const overlay = document.createElement('div');
  overlay.id = 'bulk-copy-products-modal';
  overlay.className = 'fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4';

  const card = document.createElement('div');
  card.className = 'bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden';

  const header = document.createElement('div');
  header.className = 'px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between gap-2';
  const hTitle = document.createElement('h3');
  hTitle.className = 'text-sm font-bold';
  hTitle.textContent = `Copy ${prodsToCopy.length} Model${prodsToCopy.length === 1 ? '' : 's'} to Category`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'text-slate-300 hover:text-white px-1.5 py-0.5 rounded-lg text-sm font-bold';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => overlay.remove());
  header.append(hTitle, closeBtn);

  const form = document.createElement('form');
  form.className = 'p-5 space-y-4 text-xs';

  const previewBox = document.createElement('div');
  previewBox.className = 'rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-600';
  const previewNames = prodsToCopy.slice(0, 5).join(', ') + (prodsToCopy.length > 5 ? ` +${prodsToCopy.length - 5} more` : '');
  previewBox.textContent = `Selected: ${previewNames}`;

  const makeField = (labelText, inputEl, hintText = '') => {
    const wrap = document.createElement('div');
    wrap.className = 'space-y-1';
    const lbl = document.createElement('label');
    lbl.className = 'block text-xs font-semibold text-slate-700';
    lbl.textContent = labelText;
    wrap.append(lbl, inputEl);
    if (hintText) {
      const hint = document.createElement('p');
      hint.className = 'text-[11px] text-slate-500';
      hint.textContent = hintText;
      wrap.appendChild(hint);
    }
    return wrap;
  };

  // Target Category input (creates a new category automatically if it doesn't exist yet)
  const catDlId = 'bulk-copy-cat-datalist';
  const catDl = document.createElement('datalist');
  catDl.id = catDlId;
  for (const c of categories) {
    const opt = document.createElement('option');
    opt.value = c;
    catDl.appendChild(opt);
  }
  const catInput = document.createElement('input');
  catInput.type = 'text';
  catInput.required = true;
  catInput.dir = 'auto';
  catInput.maxLength = 80;
  catInput.setAttribute('list', catDlId);
  catInput.placeholder = 'e.g., Summer Collection, شنط كبيرة...';
  catInput.value = String(presetCat || '').trim();
  catInput.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500';

  // Optional name suffix so copied models get distinct names
  const suffixInput = document.createElement('input');
  suffixInput.type = 'text';
  suffixInput.dir = 'auto';
  suffixInput.maxLength = 60;
  suffixInput.placeholder = 'e.g., - Category Name (leave blank for "(Copy)")';
  suffixInput.value = catInput.value ? ` - ${catInput.value}` : '';
  suffixInput.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500';

  let suffixEdited = false;
  suffixInput.addEventListener('input', () => { suffixEdited = true; });
  catInput.addEventListener('input', () => {
    if (!suffixEdited) {
      const v = catInput.value.trim();
      suffixInput.value = v ? ` - ${v}` : '';
    }
  });

  // Optional Fabric Material override
  const fabSel = document.createElement('select');
  fabSel.className = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500';
  const keepOpt = document.createElement('option');
  keepOpt.value = '__KEEP__';
  keepOpt.textContent = 'Keep original fabric for each part';
  fabSel.appendChild(keepOpt);
  for (const f of fabrics) {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    fabSel.appendChild(opt);
  }

  const errMsg = document.createElement('p');
  errMsg.className = 'hidden text-xs font-semibold text-rose-600';

  const footer = document.createElement('div');
  footer.className = 'flex items-center justify-end gap-2 pt-2 border-t border-slate-100';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => overlay.remove());

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition';
  submitBtn.textContent = `Copy ${prodsToCopy.length} Model${prodsToCopy.length === 1 ? '' : 's'}`;
  footer.append(cancelBtn, submitBtn);

  form.append(
    previewBox,
    makeField('Target Category (New or Existing)', catInput, 'Type a new category name to create it automatically, or pick an existing one.'),
    catDl,
    makeField('Name Suffix for Copied Models', suffixInput, 'Added to each copied model name so originals stay untouched (auto-numbered if duplicate).'),
    makeField('Fabric Material for Copies', fabSel, 'All parts, curves, and handle direction marks are preserved.'),
    errMsg,
    footer
  );

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const targetCat = catInput.value.trim();
    if (!targetCat) {
      errMsg.textContent = 'Please enter a target category name.';
      errMsg.classList.remove('hidden');
      catInput.focus();
      return;
    }

    addCustomCategory(targetCat);
    const rawSuffix = suffixInput.value;
    const suffix = rawSuffix.trim() ? rawSuffix : ' (Copy)';
    const targetFab = fabSel.value;
    const keepOrigFab = targetFab === '__KEEP__';
    const targetMat = keepOrigFab ? null : getMaterialObj(targetFab);

    const existingNames = new Set(state.patterns.map(p => p.product));
    let copiedModels = 0;
    let copiedParts = 0;

    for (const origProd of prodsToCopy) {
      const srcParts = state.patterns.filter(p => p.product === origProd);
      if (srcParts.length === 0) continue;

      const baseNewName = `${origProd}${suffix}`.trim();
      let newProd = baseNewName;
      let counter = 2;
      while (existingNames.has(newProd)) {
        newProd = `${baseNewName} (${counter++})`;
      }
      existingNames.add(newProd);

      srcParts.forEach((sp, idx) => {
        const fab = keepOrigFab ? sp.fabric : targetFab;
        const allow180 = keepOrigFab
          ? Boolean(sp.allow180)
          : (targetMat && targetMat.allow180 === false ? false : Boolean(sp.allow180));
        const clone = {
          ...sp,
          id: makeUniquePatternId(`${newProd}-${idx + 1}`),
          product: newProd,
          fabric: fab,
          allow180,
          pairOpposite: allow180 ? Boolean(sp.pairOpposite) : false,
          poly: Array.isArray(sp.poly) ? sp.poly.map(([x, y]) => [x, y]) : [[0, 0], [1, 0], [1, 1], [0, 1]]
        };
        state.patterns.push(clone);
        copiedParts++;
      });

      if (state.productCovers && state.productCovers[origProd]) {
        state.productCovers[newProd] = state.productCovers[origProd];
      }
      setProductCategory(newProd, targetCat);
      copiedModels++;
    }

    librarySelectedProducts.clear();
    libraryBulkDeleteConfirm = false;
    state.libraryCategoryFilter = targetCat;
    saveUiSession();
    saveState();
    renderMaterialsBar();
    renderOrderInputs();
    renderGroupPills();
    renderPatternLibrary();
    overlay.remove();
    showToast(`Copied ${copiedModels} model${copiedModels === 1 ? '' : 's'} (${copiedParts} parts) into "${targetCat}"`);
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  card.append(header, form);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  setTimeout(() => catInput.focus(), 20);
}

let librarySelectMode = false;
const librarySelectedProducts = new Set();
let libraryBulkDeleteConfirm = false;
let libraryBulkListenersBound = false;
let lastRenderedLibraryFilteredProds = [];

function syncLibrarySelectionBar() {
  const selectModeBtn = document.getElementById('btn-library-select-mode');
  const bulkBar = document.getElementById('library-bulk-bar');
  const countEl = document.getElementById('lbl-library-sel-count');
  const delLbl = document.getElementById('lbl-lib-bulk-delete');
  const delBtn = document.getElementById('btn-lib-bulk-delete');

  const count = librarySelectedProducts.size;
  const inDetail = Boolean(state.selectedLibraryProduct);

  if (selectModeBtn) {
    const active = librarySelectMode || count > 0;
    selectModeBtn.classList.toggle('bg-blue-600', active);
    selectModeBtn.classList.toggle('text-white', active);
    selectModeBtn.classList.toggle('border-blue-600', active);
    selectModeBtn.classList.toggle('bg-blue-50', !active);
    selectModeBtn.classList.toggle('text-blue-700', !active);
    selectModeBtn.classList.toggle('border-blue-200', !active);
  }
  if (bulkBar) {
    bulkBar.classList.toggle('hidden', inDetail || (!librarySelectMode && count === 0));
  }
  if (countEl) {
    countEl.textContent = `${count} selected`;
  }
  if (delLbl && delBtn) {
    delLbl.textContent = libraryBulkDeleteConfirm ? `Confirm Delete (${count})` : 'Delete';
    delBtn.classList.toggle('bg-rose-600', libraryBulkDeleteConfirm);
    delBtn.classList.toggle('text-white', libraryBulkDeleteConfirm);
    delBtn.classList.toggle('bg-rose-50', !libraryBulkDeleteConfirm);
    delBtn.classList.toggle('text-rose-700', !libraryBulkDeleteConfirm);
  }
}

function bindLibraryBulkActionsOnce() {
  if (libraryBulkListenersBound) return;
  libraryBulkListenersBound = true;

  document.getElementById('btn-library-select-mode')?.addEventListener('click', () => {
    librarySelectMode = !librarySelectMode;
    libraryBulkDeleteConfirm = false;
    if (!librarySelectMode) librarySelectedProducts.clear();
    renderPatternLibrary();
  });

  document.getElementById('btn-lib-sel-all')?.addEventListener('click', () => {
    libraryBulkDeleteConfirm = false;
    for (const p of lastRenderedLibraryFilteredProds) librarySelectedProducts.add(p);
    renderPatternLibrary();
  });

  document.getElementById('btn-lib-sel-clear')?.addEventListener('click', () => {
    libraryBulkDeleteConfirm = false;
    librarySelectedProducts.clear();
    renderPatternLibrary();
  });

  document.getElementById('btn-lib-bulk-add-order')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    let added = 0;
    for (const prod of librarySelectedProducts) {
      if (!getOrderItem(prod)) {
        state.orderItems.push(createDefaultOrderItem(prod));
        added++;
      }
    }
    if (added > 0) {
      saveState();
      renderOrderInputs();
      renderGroupPills();
      renderPatternLibrary();
      runAndRenderNesting();
      showToast(`Added ${added} model${added === 1 ? '' : 's'} to Production Order`);
    } else {
      showToast('All selected models are already in the Production Order');
    }
  });

  document.getElementById('btn-lib-bulk-set-cat')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    const cat = (document.getElementById('in-lib-bulk-cat')?.value || '').trim();
    for (const prod of librarySelectedProducts) {
      setProductCategory(prod, cat);
    }
    saveState();
    renderPatternLibrary();
    showToast(cat ? `Assigned ${librarySelectedProducts.size} models to "${cat}"` : `Cleared category on ${librarySelectedProducts.size} models`);
  });

  document.getElementById('btn-lib-bulk-copy-cat')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    const presetCat = (document.getElementById('in-lib-bulk-cat')?.value || '').trim();
    openBulkCopyProductsModal([...librarySelectedProducts], presetCat);
  });

  document.getElementById('btn-lib-bulk-pin')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    if (!Array.isArray(state.pinnedProducts)) state.pinnedProducts = [];
    for (const prod of librarySelectedProducts) {
      if (!state.pinnedProducts.includes(prod)) state.pinnedProducts.unshift(prod);
    }
    saveState();
    renderPatternLibrary();
    showToast(`Pinned ${librarySelectedProducts.size} model${librarySelectedProducts.size === 1 ? '' : 's'}`);
  });

  document.getElementById('btn-lib-bulk-unpin')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    state.pinnedProducts = (state.pinnedProducts || []).filter(p => !librarySelectedProducts.has(p));
    saveState();
    renderPatternLibrary();
    showToast(`Unpinned ${librarySelectedProducts.size} model${librarySelectedProducts.size === 1 ? '' : 's'}`);
  });

  document.getElementById('btn-lib-bulk-delete')?.addEventListener('click', () => {
    if (librarySelectedProducts.size === 0) return showToast('Select at least one model first');
    if (!libraryBulkDeleteConfirm) {
      libraryBulkDeleteConfirm = true;
      syncLibrarySelectionBar();
      return;
    }
    const toDelete = new Set(librarySelectedProducts);
    state.patterns = state.patterns.filter(p => !toDelete.has(p.product));
    state.orderItems = state.orderItems.filter(o => !toDelete.has(o.product));
    state.pinnedProducts = (state.pinnedProducts || []).filter(p => !toDelete.has(p));
    for (const prod of toDelete) {
      if (state.productCovers) delete state.productCovers[prod];
      if (state.productCategories) delete state.productCategories[prod];
    }
    librarySelectedProducts.clear();
    libraryBulkDeleteConfirm = false;
    saveState();
    renderOrderInputs();
    renderGroupPills();
    renderPatternLibrary();
    runAndRenderNesting();
    showToast(`Deleted ${toDelete.size} model${toDelete.size === 1 ? '' : 's'}`);
  });
}

export function renderPatternLibrary() {
  bindLibraryBulkActionsOnce();
  renderMaterialsBar();
  const fabrics = getUniqueFabrics();
  const prods = getUniqueProducts();
  const grid = document.getElementById('pattern-grid');
  if (!grid) return;

  const existingSet = new Set(prods);
  for (const sp of [...librarySelectedProducts]) {
    if (!existingSet.has(sp)) librarySelectedProducts.delete(sp);
  }
  syncLibrarySelectionBar();

  if (state.selectedLibraryProduct && !prods.includes(state.selectedLibraryProduct)) {
    state.selectedLibraryProduct = null;
  }

  // Show search & pin bar only on the Products overview grid
  const searchBar = document.getElementById('library-search-bar');
  if (searchBar) {
    searchBar.classList.toggle('hidden', Boolean(state.selectedLibraryProduct));
  }

  const bindPinHandlers = () => {
    grid.querySelectorAll('[data-toggle-pin]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const prod = btn.dataset.togglePin;
        const nowPinned = togglePinProduct(prod);
        saveState();
        renderPatternLibrary();
        showToast(nowPinned ? `Pinned "${prod}" to top` : `Unpinned "${prod}"`);
      });
    });
  };

  const bindCategoryHandlers = () => {
    grid.querySelectorAll('[data-set-cat]').forEach(inp => {
      inp.addEventListener('click', (e) => e.stopPropagation());
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          inp.blur();
        }
      });
      inp.addEventListener('change', (e) => {
        e.stopPropagation();
        const prod = inp.dataset.setCat;
        const nextCat = inp.value.trim();
        const prevCat = getProductCategory(prod);
        if (nextCat === prevCat) return;
        setProductCategory(prod, nextCat);
        saveState();
        renderPatternLibrary();
        showToast(nextCat ? `Moved "${prod}" to "${nextCat}"` : `Cleared category for "${prod}"`);
      });
    });
  };

  // Populate category datalist suggestions (user's categories + helpful starter defaults)
  const catDatalist = document.getElementById('product-category-suggestions');
  if (catDatalist) {
    const existingCats = getUniqueCategories();
    const starterCats = ['Pillows', 'Seats', 'Supports', 'شنط'];
    const allSuggestions = [...new Set([...existingCats, ...starterCats])];
    catDatalist.innerHTML = allSuggestions.map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  }

  const bindCoverHandlers = () => {
    grid.querySelectorAll('[data-upload-cover]').forEach(inp => {
      inp.addEventListener('click', (e) => e.stopPropagation());
      inp.addEventListener('change', async (e) => {
        e.stopPropagation();
        const file = inp.files?.[0];
        const prod = inp.dataset.uploadCover;
        if (!file || !prod) return;
        try {
          const dataUrl = await compressCoverImageFile(file);
          if (!state.productCovers || typeof state.productCovers !== 'object') {
            state.productCovers = {};
          }
          state.productCovers[prod] = dataUrl;
          saveState();
          renderPatternLibrary();
          showToast(`Updated cover photo for ${prod}`);
        } catch (err) {
          showToast(err?.message || 'Failed to load cover image');
        } finally {
          inp.value = '';
        }
      });
    });

    grid.querySelectorAll('[data-cover-label]').forEach(lbl => {
      lbl.addEventListener('click', (e) => e.stopPropagation());
    });

    grid.querySelectorAll('[data-remove-cover]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const prod = btn.dataset.removeCover;
        if (state.productCovers && state.productCovers[prod]) {
          delete state.productCovers[prod];
          saveState();
          renderPatternLibrary();
          showToast(`Removed cover photo for ${prod}`);
        }
      });
    });
  };

  // ==================== VIEW 1: PRODUCTS GRID ====================
  if (!state.selectedLibraryProduct) {
    const pinnedSet = new Set(Array.isArray(state.pinnedProducts) ? state.pinnedProducts : []);
    const activePinnedCount = prods.filter(p => pinnedSet.has(p)).length;
    const rawQuery = String(state.librarySearchQuery || '').trim();
    const query = rawQuery.toLowerCase();
    const pinnedOnly = Boolean(state.libraryPinnedOnly);
    const categories = getUniqueCategories();
    const uncategorizedCount = prods.filter(p => !getProductCategory(p)).length;

    // Validate active category filter
    if (
      state.libraryCategoryFilter &&
      state.libraryCategoryFilter !== '__NONE__' &&
      !categories.includes(state.libraryCategoryFilter)
    ) {
      state.libraryCategoryFilter = '';
    }
    const activeCatFilter = state.libraryCategoryFilter || '';
    const groupByCategory = Boolean(state.libraryGroupByCategory);

    const clearBtn = document.getElementById('btn-clear-library-search');
    if (clearBtn) clearBtn.classList.toggle('hidden', rawQuery.length === 0);

    const pinnedCountEl = document.getElementById('lbl-library-pinned-count');
    if (pinnedCountEl) pinnedCountEl.textContent = String(activePinnedCount);

    const pinnedBtn = document.getElementById('btn-library-pinned-only');
    if (pinnedBtn) {
      pinnedBtn.classList.toggle('bg-amber-50', pinnedOnly);
      pinnedBtn.classList.toggle('border-amber-400', pinnedOnly);
      pinnedBtn.classList.toggle('text-amber-700', pinnedOnly);
      pinnedBtn.classList.toggle('bg-white', !pinnedOnly);
      pinnedBtn.classList.toggle('border-slate-200', !pinnedOnly);
      pinnedBtn.classList.toggle('text-slate-700', !pinnedOnly);
    }

    const groupCatBtn = document.getElementById('btn-library-group-cat');
    if (groupCatBtn) {
      groupCatBtn.classList.toggle('bg-indigo-50', groupByCategory);
      groupCatBtn.classList.toggle('border-indigo-400', groupByCategory);
      groupCatBtn.classList.toggle('text-indigo-700', groupByCategory);
      groupCatBtn.classList.toggle('bg-white', !groupByCategory);
      groupCatBtn.classList.toggle('border-slate-200', !groupByCategory);
      groupCatBtn.classList.toggle('text-slate-700', !groupByCategory);
    }

    // Render Category Filter Pills
    const catPillsEl = document.getElementById('library-category-pills');
    if (catPillsEl) {
      const catCounts = new Map();
      for (const p of prods) {
        const c = getProductCategory(p);
        if (c) catCounts.set(c, (catCounts.get(c) || 0) + 1);
      }
      const pillBtn = (val, label, count) => {
        const active = activeCatFilter === val;
        const cls = active
          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
          : 'bg-slate-50 hover:bg-indigo-50 text-slate-700 border-slate-200 hover:border-indigo-300';
        return `<button type="button" data-cat-filter="${escapeHtml(val)}" class="px-2.5 py-1 rounded-full border text-xs font-semibold transition flex items-center gap-1.5 ${cls}">
          <span dir="auto">${escapeHtml(label)}</span>
          <span class="px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums ${active ? 'bg-white/20 text-white' : 'bg-slate-200/80 text-slate-600'}">${count}</span>
        </button>`;
      };
      const pills = [
        `<span class="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mr-1">Categories:</span>`,
        pillBtn('', 'All', prods.length),
        ...categories.map(c => pillBtn(c, c, catCounts.get(c) || 0)),
      ];
      if (categories.length > 0 && uncategorizedCount > 0) {
        pills.push(pillBtn('__NONE__', 'Uncategorized', uncategorizedCount));
      }
      pills.push(
        `<button type="button" data-open-cat-mgr="1" class="px-2.5 py-1 rounded-full border border-dashed border-indigo-300 bg-indigo-50/60 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition flex items-center gap-1" title="Add or manage categories">
          <i data-lucide="plus" class="w-3 h-3"></i>
          <span>Add Category</span>
        </button>`
      );
      catPillsEl.innerHTML = pills.join('');
      catPillsEl.querySelectorAll('[data-cat-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.libraryCategoryFilter = btn.dataset.catFilter || '';
          saveUiSession();
          renderPatternLibrary();
        });
      });
      catPillsEl.querySelector('[data-open-cat-mgr]')?.addEventListener('click', () => {
        document.getElementById('btn-manage-categories')?.click();
      });
    }

    // Sort pinned products to the top (preserving pin order), then unpinned in original order
    const pinnedOrder = new Map((state.pinnedProducts || []).map((p, idx) => [p, idx]));
    const sortedProds = [...prods].sort((a, b) => {
      const pa = pinnedSet.has(a);
      const pb = pinnedSet.has(b);
      if (pa && pb) return (pinnedOrder.get(a) ?? 0) - (pinnedOrder.get(b) ?? 0);
      if (pa) return -1;
      if (pb) return 1;
      return 0;
    });

    const filteredProds = sortedProds.filter(prod => {
      if (pinnedOnly && !pinnedSet.has(prod)) return false;
      const cat = getProductCategory(prod);
      if (activeCatFilter === '__NONE__' && cat) return false;
      if (activeCatFilter && activeCatFilter !== '__NONE__' && cat !== activeCatFilter) return false;
      if (!query) return true;
      if (prod.toLowerCase().includes(query)) return true;
      if (cat && cat.toLowerCase().includes(query)) return true;
      const parts = state.patterns.filter(p => p.product === prod);
      return parts.some(p =>
        (p.name && p.name.toLowerCase().includes(query)) ||
        (p.fabric && p.fabric.toLowerCase().includes(query))
      );
    });

    const countEl = document.getElementById('lbl-library-count');
    if (countEl) {
      const hasFilters = Boolean(query || pinnedOnly || activeCatFilter);
      const partsCountText = hasFilters
        ? `Showing ${filteredProds.length} of ${prods.length} products`
        : `${prods.length} product${prods.length === 1 ? '' : 's'}`;
      countEl.textContent = activePinnedCount > 0 ? `${partsCountText} · ${activePinnedCount} pinned` : partsCountText;
    }

    if (prods.length === 0) {
      grid.innerHTML = `
        <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
          <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <i data-lucide="package" class="w-6 h-6"></i>
          </div>
          <h3 class="text-sm font-bold text-slate-800">No products yet</h3>
          <p class="text-xs text-slate-500 max-w-md mx-auto">Click <strong>New Product</strong>, <strong>Add Part from Photo</strong>, or <strong>Import PatternCut JSON</strong> above to create your first product.</p>
        </div>
      `;
      window.lucide?.createIcons();
      return;
    }

    if (filteredProds.length === 0) {
      grid.innerHTML = `
        <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <i data-lucide="${pinnedOnly && !query ? 'pin-off' : 'search-x'}" class="w-6 h-6"></i>
          </div>
          <h3 class="text-sm font-bold text-slate-800">${pinnedOnly && !query && !activeCatFilter ? 'No pinned products yet' : 'No matching products found'}</h3>
          <p class="text-xs text-slate-500 max-w-md mx-auto">
            ${pinnedOnly && !query && !activeCatFilter
              ? 'Click the pin icon on any product card to keep it pinned at the top of your library.'
              : 'No products match the current search or category filter. Try clearing your filters.'}
          </p>
          <button type="button" id="btn-reset-library-filters" class="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">
            Clear Filters
          </button>
        </div>
      `;
      window.lucide?.createIcons();
      document.getElementById('btn-reset-library-filters')?.addEventListener('click', () => {
        state.librarySearchQuery = '';
        state.libraryPinnedOnly = false;
        state.libraryCategoryFilter = '';
        const inp = document.getElementById('in-library-search');
        if (inp) inp.value = '';
        saveUiSession();
        renderPatternLibrary();
      });
      return;
    }

    lastRenderedLibraryFilteredProds = filteredProds;

    const renderProductCard = (prod) => {
      const parts = state.patterns.filter(p => p.product === prod);
      const totalCutsPerUnit = parts.reduce((s, p) => s + (Number(p.qtyPerUnit) || 1), 0);
      const inOrder = Boolean(getOrderItem(prod));
      const isPinned = pinnedSet.has(prod);
      const isSelected = librarySelectedProducts.has(prod);
      const category = getProductCategory(prod);
      const prodFabrics = [...new Set(parts.map(p => p.fabric).filter(Boolean))];
      const coverUrl = state.productCovers?.[prod];
      const hasCover = isSafeImageDataUrl(coverUrl);
      const safeProd = escapeHtml(prod);
      const safeCat = escapeHtml(category);

      const coverMediaHtml = hasCover
        ? `<img src="${coverUrl}" alt="${safeProd}" class="w-full h-full object-cover group-hover:scale-[1.03] transition duration-300">`
        : `<div class="w-full h-full flex flex-col items-center justify-center gap-1.5 p-4 bg-gradient-to-br from-slate-100 to-slate-200/70">
             ${parts[0] ? buildPartSvg(parts[0], 130, 84, 8) : '<i data-lucide="image" class="w-8 h-8 text-slate-400"></i>'}
             <span class="text-[11px] font-medium text-slate-400">No cover photo</span>
           </div>`;

      const fabricTagsHtml = prodFabrics.slice(0, 2).map(f =>
        `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-medium truncate max-w-[140px]">${escapeHtml(f)}</span>`
      ).join('') + (prodFabrics.length > 2 ? `<span class="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px] font-medium">+${prodFabrics.length - 2}</span>` : '');

      const cardBorderCls = isSelected
        ? 'border-blue-500 ring-2 ring-blue-500/35'
        : (isPinned ? 'border-amber-400 ring-1 ring-amber-400/30' : 'border-slate-200 hover:border-blue-400');

      return `
        <article data-open-prod="${safeProd}" class="group bg-white rounded-2xl border ${cardBorderCls} shadow-sm hover:shadow-md transition overflow-hidden flex flex-col cursor-pointer">
          <div class="relative aspect-[16/10] bg-slate-100 overflow-hidden border-b border-slate-100">
            ${coverMediaHtml}
            <div class="absolute top-2.5 left-2.5 flex items-center gap-1.5 flex-wrap">
              <label data-sel-prod-wrap="${safeProd}" title="Select ${safeProd}" class="inline-flex items-center justify-center w-6 h-6 rounded-lg ${isSelected ? 'bg-blue-600 border-blue-600' : 'bg-white/90 border-slate-300 hover:border-blue-500'} border shadow-xs cursor-pointer transition">
                <input type="checkbox" data-sel-prod="${safeProd}" ${isSelected ? 'checked' : ''} class="w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer">
              </label>
              ${isPinned
                ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500 text-white font-semibold shadow-xs flex items-center gap-1"><i data-lucide="pin" class="w-2.5 h-2.5"></i>Pinned</span>'
                : ''}
              ${category
                ? `<span dir="auto" class="text-[10px] px-2 py-0.5 rounded-full bg-indigo-600/90 text-white font-semibold shadow-xs backdrop-blur-xs">${safeCat}</span>`
                : ''}
              ${inOrder
                ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-600/90 text-white font-semibold shadow-xs backdrop-blur-xs">In Active Order</span>'
                : '<span class="text-[10px] px-2 py-0.5 rounded-full bg-slate-900/70 text-slate-100 font-medium backdrop-blur-xs">Not in Order</span>'}
            </div>
            <div class="absolute top-2.5 right-2.5 flex items-center gap-1">
              <button type="button" data-toggle-pin="${safeProd}" title="${isPinned ? 'Unpin product' : 'Pin product to top'}" class="p-1 rounded-lg ${isPinned ? 'bg-amber-500 hover:bg-amber-600 text-white' : 'bg-slate-900/75 hover:bg-amber-500 text-white'} transition backdrop-blur-xs shadow-xs">
                <i data-lucide="pin" class="w-3.5 h-3.5"></i>
              </button>
              <label data-cover-label="1" title="${hasCover ? 'Change cover photo' : 'Add cover photo'}" class="px-2 py-1 rounded-lg bg-slate-900/75 hover:bg-blue-600 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition backdrop-blur-xs shadow-xs">
                <i data-lucide="camera" class="w-3.5 h-3.5"></i>
                <span>${hasCover ? 'Change' : 'Cover'}</span>
                <input type="file" accept="image/*" data-upload-cover="${safeProd}" class="hidden">
              </label>
              ${hasCover
                ? `<button type="button" data-remove-cover="${safeProd}" title="Remove cover photo" class="p-1 rounded-lg bg-slate-900/75 hover:bg-rose-600 text-white transition backdrop-blur-xs shadow-xs"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>`
                : ''}
            </div>
          </div>

          <div class="p-4 flex-1 flex flex-col justify-between gap-3">
            <div class="space-y-1.5">
              <div class="flex items-start justify-between gap-2">
                <h3 dir="auto" class="text-base font-bold text-slate-900 group-hover:text-blue-600 transition break-words">${safeProd}</h3>
                <div class="flex items-center gap-1 shrink-0">
                  ${state.model3dSummaries?.[prod]?.metrics?.volumeLiters
                    ? `<span class="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full tabular-nums" title="Calibrated 3D Volume">${Number(state.model3dSummaries[prod].metrics.volumeLiters).toFixed(2)} L</span>`
                    : ''}
                  <span class="text-xs font-semibold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">${parts.length} parts</span>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2">
                <p class="text-xs text-slate-500 shrink-0">${totalCutsPerUnit} cuts / unit</p>
                <div class="flex items-center gap-1 min-w-0 max-w-[165px]">
                  <i data-lucide="tag" class="w-3 h-3 text-indigo-400 shrink-0"></i>
                  <input type="text" dir="auto" list="product-category-suggestions" data-set-cat="${safeProd}" value="${safeCat}" placeholder="+ Category" title="Assign or change product category" class="w-full min-w-0 bg-slate-50 hover:bg-slate-100 focus:bg-white border border-slate-200 focus:border-indigo-400 focus:outline-none rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-700 placeholder:text-slate-400 transition">
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-1 pt-1">${fabricTagsHtml}</div>
            </div>

            <div class="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
              <span class="text-xs font-semibold text-blue-600 flex items-center gap-1 group-hover:translate-x-0.5 transition">
                <span>View Pattern Parts</span>
                <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
              </span>
              <div class="flex items-center gap-1">
                <button type="button" data-open-3d="${safeProd}" title="Open 3D &amp; Volume Calibration Studio" class="px-2 py-1 rounded-lg text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition flex items-center gap-1">
                  <i data-lucide="box" class="w-3 h-3"></i>
                  <span>3D</span>
                </button>
                <button type="button" data-toggle-pin="${safeProd}" title="${isPinned ? 'Unpin product' : 'Pin product to top'}" class="p-1.5 rounded-lg ${isPinned ? 'text-amber-500 bg-amber-50 hover:bg-amber-100' : 'text-slate-400 hover:text-amber-600 hover:bg-amber-50'} transition">
                  <i data-lucide="pin" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" data-copy-prod="${safeProd}" title="Copy product to use with a different fabric material" class="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition">
                  <i data-lucide="copy" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" data-export-prod-png="${safeProd}" title="Extract pattern parts as PNG photo" class="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 transition">
                  <i data-lucide="image-down" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" data-del-prod="${safeProd}" title="Delete product" class="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          </div>
        </article>
      `;
    };

    if (groupByCategory && !activeCatFilter) {
      const groupMap = new Map();
      for (const prod of filteredProds) {
        const cat = getProductCategory(prod) || 'Uncategorized';
        if (!groupMap.has(cat)) groupMap.set(cat, []);
        groupMap.get(cat).push(prod);
      }
      const groupNames = [...groupMap.keys()].sort((a, b) => {
        if (a === 'Uncategorized') return 1;
        if (b === 'Uncategorized') return -1;
        return a.localeCompare(b, undefined, { sensitivity: 'base' });
      });
      grid.innerHTML = groupNames.map(catName => {
        const items = groupMap.get(catName);
        const isUncat = catName === 'Uncategorized';
        return `
          <section class="space-y-3">
            <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
              <div class="flex items-center gap-2">
                <i data-lucide="${isUncat ? 'folder' : 'folder-open'}" class="w-4 h-4 ${isUncat ? 'text-slate-400' : 'text-indigo-500'}"></i>
                <h3 dir="auto" class="text-sm font-bold text-slate-800">${escapeHtml(catName)}</h3>
                <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-semibold tabular-nums">${items.length}</span>
              </div>
              <div class="flex items-center gap-2 flex-wrap">
                <button type="button" data-group-add-order="${escapeHtml(isUncat ? '__NONE__' : catName)}" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold flex items-center gap-1 transition" title="Add all products in this category to the active Production Order">
                  <i data-lucide="plus" class="w-3 h-3"></i>
                  <span>Add All to Order</span>
                </button>
                <button type="button" data-jump-cat="${escapeHtml(isUncat ? '__NONE__' : catName)}" class="text-xs font-semibold text-indigo-600 hover:text-indigo-700 transition">
                  Show only this category →
                </button>
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              ${items.map(renderProductCard).join('')}
            </div>
          </section>
        `;
      }).join('');
    } else {
      grid.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">${filteredProds.map(renderProductCard).join('')}</div>`;
    }

    window.lucide?.createIcons();

    grid.querySelectorAll('[data-jump-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.libraryCategoryFilter = btn.dataset.jumpCat || '';
        saveUiSession();
        renderPatternLibrary();
      });
    });

    grid.querySelectorAll('[data-group-add-order]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.groupAddOrder;
        const matching = prods.filter(p => (target === '__NONE__' ? !getProductCategory(p) : getProductCategory(p) === target));
        let added = 0;
        for (const p of matching) {
          if (!getOrderItem(p)) {
            state.orderItems.push(createDefaultOrderItem(p));
            added++;
          }
        }
        if (added > 0) {
          saveState();
          renderOrderInputs();
          renderGroupPills();
          renderPatternLibrary();
          runAndRenderNesting();
          showToast(`Added ${added} product${added === 1 ? '' : 's'} to Production Order`);
        } else {
          showToast('All products in this category are already in the Production Order');
        }
      });
    });

    grid.querySelectorAll('[data-sel-prod-wrap]').forEach(wrap => {
      wrap.addEventListener('click', (e) => e.stopPropagation());
    });
    grid.querySelectorAll('[data-sel-prod]').forEach(chk => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        const prod = chk.dataset.selProd;
        libraryBulkDeleteConfirm = false;
        if (chk.checked) librarySelectedProducts.add(prod);
        else librarySelectedProducts.delete(prod);
        renderPatternLibrary();
      });
    });

    grid.querySelectorAll('[data-open-prod]').forEach(card => {
      card.addEventListener('click', (e) => {
        const prod = card.dataset.openProd;
        if (librarySelectMode || librarySelectedProducts.size > 0 || e.shiftKey || e.ctrlKey || e.metaKey) {
          e.preventDefault();
          libraryBulkDeleteConfirm = false;
          if (librarySelectedProducts.has(prod)) librarySelectedProducts.delete(prod);
          else librarySelectedProducts.add(prod);
          renderPatternLibrary();
          return;
        }
        savedLibraryScrollY = window.scrollY || document.documentElement.scrollTop || 0;
        lastOpenedLibraryProduct = prod;
        state.selectedLibraryProduct = prod;
        saveUiSession();
        renderPatternLibrary();
        document.getElementById('view-library')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    grid.querySelectorAll('[data-copy-prod]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCopyPatternModal({ mode: 'product', productName: btn.dataset.copyProd });
      });
    });

    grid.querySelectorAll('[data-open-3d]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (_onOpenModel3D) _onOpenModel3D(btn.dataset.open3d);
      });
    });

    grid.querySelectorAll('[data-export-prod-png]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        exportProductPartsPNG(btn.dataset.exportProdPng, showToast);
      });
    });

    grid.querySelectorAll('[data-del-prod]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const prod = btn.dataset.delProd;
        state.patterns = state.patterns.filter(p => p.product !== prod);
        state.orderItems = state.orderItems.filter(o => o.product !== prod);
        if (state.productCovers) delete state.productCovers[prod];
        if (state.productCategories) delete state.productCategories[prod];
        if (Array.isArray(state.pinnedProducts)) {
          state.pinnedProducts = state.pinnedProducts.filter(p => p !== prod);
        }
        saveState(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
        showToast(`Deleted product ${prod}`);
      });
    });

    bindCoverHandlers();
    bindPinHandlers();
    bindCategoryHandlers();
    return;
  }

  // ==================== VIEW 2: DEDICATED PRODUCT PARTS PAGE ====================
  const prod = state.selectedLibraryProduct;
  const parts = state.patterns.filter(p => p.product === prod);
  const totalCutsPerUnit = parts.reduce((s, p) => s + (Number(p.qtyPerUnit) || 1), 0);
  const inOrder = Boolean(getOrderItem(prod));
  const coverUrl = state.productCovers?.[prod];
  const hasCover = isSafeImageDataUrl(coverUrl);
  const safeProd = escapeHtml(prod);

  const partsHtml = parts.map(p => {
    const safeId = escapeHtml(p.id);
    const safeName = escapeHtml(p.name);
    return `
      <div class="bg-slate-50/80 rounded-xl border border-slate-200 p-3 flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-1.5">
          <input type="text" value="${safeName}" data-edit-name="${safeId}" class="flex-1 min-w-0 bg-white rounded-lg border border-slate-200 px-2 py-1 text-xs font-bold text-slate-900">
          <button type="button" data-copy-part="${safeId}" title="Copy part to use with a different fabric material" class="text-slate-400 hover:text-indigo-600 p-1 rounded-lg shrink-0 transition"><i data-lucide="copy" class="w-3.5 h-3.5"></i></button>
          <button type="button" data-export-part-png="${safeId}" title="Extract part as PNG photo" class="text-slate-400 hover:text-emerald-600 p-1 rounded-lg shrink-0 transition"><i data-lucide="download" class="w-3.5 h-3.5"></i></button>
          <button type="button" data-del-pat="${safeId}" title="Delete part" class="text-slate-400 hover:text-rose-600 p-1 rounded-lg shrink-0 transition"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
        </div>
        <div class="part-preview-box bg-white rounded-lg border border-slate-100 flex items-center justify-center py-2 px-2">
          ${buildPartSvg(p, 164, 116, 12)}
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-rot90-pat="${safeId}" title="Rotate 90° to match Lycra / stretch direction" class="flex-1 px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-blue-50 hover:text-blue-700 text-[11px] font-semibold text-slate-700 transition flex items-center justify-center gap-1">
            <i data-lucide="rotate-cw" class="w-3.5 h-3.5"></i> Rotate 90°
          </button>
          <button type="button" data-edit-shape="${safeId}" title="Edit shape, remove background noise &amp; tune smoothing" class="flex-1 px-2 py-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-[11px] font-semibold text-indigo-700 transition flex items-center justify-center gap-1">
            <i data-lucide="sliders-horizontal" class="w-3.5 h-3.5"></i> Edit Shape
          </button>
        </div>
        <div class="grid grid-cols-3 gap-1">
          <button type="button" data-export-part-svg11="${safeId}" title="Extract solo part as exact 1:1 scale SVG (cm)" class="px-1.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[10.5px] font-semibold text-emerald-700 transition flex items-center justify-center gap-1">
            <i data-lucide="ruler" class="w-3 h-3"></i> 1:1 SVG
          </button>
          <button type="button" data-export-part-dxf11="${safeId}" title="Extract solo part as exact 1:1 scale AutoCAD DXF (mm)" class="px-1.5 py-1 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-[10.5px] font-semibold text-sky-700 transition flex items-center justify-center gap-1">
            <i data-lucide="file-code-2" class="w-3 h-3"></i> 1:1 DXF
          </button>
          <button type="button" data-print-part-solo="${safeId}" title="Print or save this solo part at exact 1:1 physical scale" class="px-1.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[10.5px] font-semibold text-slate-700 transition flex items-center justify-center gap-1">
            <i data-lucide="printer" class="w-3 h-3"></i> 1:1 Print
          </button>
        </div>
        <div>
          <label class="text-[10px] text-slate-400 block mb-0.5">Fabric Material</label>
          <select data-edit-fab="${safeId}" class="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700">
            ${fabrics.map(f => `<option value="${escapeHtml(f)}" ${f === p.fabric ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-3 gap-1.5 text-xs">
          <div><label class="text-[10px] text-slate-400 block">Len (cm)</label><input type="number" step="0.5" min="1" value="${p.widthCm}" data-edit-w="${safeId}" class="w-full rounded-lg border border-slate-200 bg-white px-1.5 py-1 font-semibold tabular-nums"></div>
          <div><label class="text-[10px] text-slate-400 block">Wid (cm)</label><input type="number" step="0.5" min="1" value="${p.heightCm}" data-edit-h="${safeId}" class="w-full rounded-lg border border-slate-200 bg-white px-1.5 py-1 font-semibold tabular-nums"></div>
          <div><label class="text-[10px] text-slate-400 block">Qty / Unit</label><input type="number" min="1" value="${p.qtyPerUnit}" data-edit-q="${safeId}" class="w-full rounded-lg border border-slate-200 bg-white px-1.5 py-1 font-semibold tabular-nums"></div>
        </div>
        <div class="flex items-center justify-between pt-1.5 border-t border-slate-200/70 text-[11px] gap-1.5 flex-wrap">
          <select data-edit-orient="${safeId}" class="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600">
            <option value="horizontal" ${p.orientation === 'horizontal' ? 'selected' : ''}>↔ Horizontal</option>
            <option value="vertical" ${p.orientation === 'vertical' ? 'selected' : ''}>↕ Vertical</option>
          </select>
          <select data-edit-dirmark="${safeId}" title="Handle / Direction mark drawn on the part so the cutting operator knows which edge is the handle/top" class="rounded-md border ${p.directionMark ? 'border-rose-300 bg-rose-50 text-rose-700 font-semibold' : 'border-slate-200 bg-white text-slate-600'} px-1.5 py-0.5 text-[11px]">
            <option value="" ${!p.directionMark ? 'selected' : ''}>Direction: None</option>
            <option value="up" ${p.directionMark === 'up' ? 'selected' : ''}>↑ Handle Up</option>
            <option value="down" ${p.directionMark === 'down' ? 'selected' : ''}>↓ Handle Down</option>
            <option value="right" ${p.directionMark === 'right' ? 'selected' : ''}>→ Handle Right</option>
            <option value="left" ${p.directionMark === 'left' ? 'selected' : ''}>← Handle Left</option>
          </select>
          <div class="flex items-center gap-2">
            <label class="flex items-center gap-1 text-slate-700 cursor-pointer whitespace-nowrap" title="Allow 180° flip when fabric permits">
              <input type="checkbox" ${p.allow180 ? 'checked' : ''} data-edit-180="${safeId}" class="rounded border-slate-300 text-blue-600">
              <span>${p.allow180 ? '0°/180°' : '0° Lock'}</span>
            </label>
            <button type="button" data-toggle-pair="${safeId}" title="Pair copies of this part opposite each other (0° + 180°) for minimum waste, even on directional fabrics" class="px-2 py-0.5 rounded-md border text-[10px] font-bold transition whitespace-nowrap ${p.pairOpposite ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300'}">
              ⇄ ${p.pairOpposite ? 'Opposite ON' : 'Pair Opposite'}
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  grid.innerHTML = `
    <div class="space-y-4">
      <!-- Breadcrumb & Back Bar -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button type="button" id="btn-back-to-products" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 flex items-center gap-1.5 shadow-xs transition">
          <i data-lucide="arrow-left" class="w-4 h-4"></i>
          <span>Back to All Products</span>
        </button>
        <div class="text-xs text-slate-500 flex items-center gap-1.5">
          <span>Products</span>
          <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
          <span class="font-semibold text-slate-800">${safeProd}</span>
        </div>
      </div>

      <!-- Product Detail Container -->
      <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="bg-slate-900 text-white px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3 flex-wrap">
            <!-- Cover Thumbnail with Upload Trigger -->
            <div class="relative w-20 h-14 rounded-xl overflow-hidden bg-slate-800 border border-slate-700 shrink-0 group/thumb">
              ${hasCover
                ? `<img src="${coverUrl}" alt="${safeProd}" class="w-full h-full object-cover">`
                : '<div class="w-full h-full flex items-center justify-center text-slate-500"><i data-lucide="image" class="w-5 h-5"></i></div>'}
              <label data-cover-label="1" title="${hasCover ? 'Change cover photo' : 'Add cover photo'}" class="absolute inset-0 bg-slate-900/60 opacity-0 group-hover/thumb:opacity-100 transition flex items-center justify-center cursor-pointer">
                <i data-lucide="camera" class="w-4 h-4 text-white"></i>
                <input type="file" accept="image/*" data-upload-cover="${safeProd}" class="hidden">
              </label>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <div class="flex items-center gap-1.5">
                <i data-lucide="box" class="w-4 h-4 text-blue-400"></i>
                <input type="text" dir="auto" value="${safeProd}" data-rename-prod="${safeProd}" class="bg-slate-800 border border-slate-700 focus:border-blue-400 focus:outline-none rounded-lg px-2.5 py-1 text-sm font-bold text-white w-44">
              </div>
              <div class="flex items-center gap-1.5">
                <i data-lucide="tag" class="w-3.5 h-3.5 text-indigo-400"></i>
                <input type="text" dir="auto" list="product-category-suggestions" value="${escapeHtml(getProductCategory(prod))}" data-set-cat="${safeProd}" placeholder="Category..." title="Product category" class="bg-slate-800 border border-slate-700 focus:border-indigo-400 focus:outline-none rounded-lg px-2 py-1 text-xs font-semibold text-indigo-200 placeholder:text-slate-400 w-32">
              </div>
              <span class="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">${parts.length} parts · ${totalCutsPerUnit} cuts / unit</span>
              ${inOrder ? '<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-medium">In Active Order</span>' : '<span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-700 text-slate-300">Not in Order</span>'}
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button type="button" data-toggle-pin="${safeProd}" class="px-2.5 py-1.5 rounded-lg ${isProductPinned(prod) ? 'bg-amber-500 hover:bg-amber-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'} text-xs font-semibold flex items-center gap-1 transition" title="${isProductPinned(prod) ? 'Unpin product' : 'Pin product to top'}">
              <i data-lucide="pin" class="w-3.5 h-3.5"></i>
              <span>${isProductPinned(prod) ? 'Pinned' : 'Pin'}</span>
            </button>
            <label data-cover-label="1" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer transition">
              <i data-lucide="camera" class="w-3.5 h-3.5"></i>
              <span>${hasCover ? 'Change Cover' : 'Add Cover'}</span>
              <input type="file" accept="image/*" data-upload-cover="${safeProd}" class="hidden">
            </label>
            ${hasCover
              ? `<button type="button" data-remove-cover="${safeProd}" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white text-xs font-semibold transition" title="Remove cover photo"><i data-lucide="image-off" class="w-3.5 h-3.5"></i></button>`
              : ''}
            <div class="flex items-center gap-1 bg-slate-800 rounded-lg p-1">
              <select data-bulk-fab-sel="${safeProd}" class="bg-slate-800 text-xs text-slate-200 px-1.5 py-0.5 rounded focus:outline-none">
                ${fabrics.map(f => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join('')}
              </select>
              <button type="button" data-bulk-fab-btn="${safeProd}" class="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-[11px] font-semibold text-white">Apply to All Parts</button>
            </div>
            <button type="button" data-export-prod-whole-svg11="${safeProd}" title="Extract ALL parts of 1 complete product unit into one 1:1 SVG (automatically repeats parts with Qty 2, 3, etc.)" class="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="package-open" class="w-3.5 h-3.5"></i> Whole Unit SVG (${totalCutsPerUnit})</button>
            <button type="button" data-export-prod-whole-dxf11="${safeProd}" title="Extract ALL parts of 1 complete product unit into one 1:1 DXF (automatically repeats parts with Qty 2, 3, etc.)" class="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="file-code-2" class="w-3.5 h-3.5"></i> Whole Unit DXF</button>
            <button type="button" data-print-prod-whole="${safeProd}" title="Print 1 complete product unit at 1:1 physical scale (repeats parts with Qty 2, 3, etc.)" class="px-2.5 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="printer" class="w-3.5 h-3.5"></i> Print Whole Unit</button>
            <button type="button" data-export-prod-svg11="${safeProd}" title="Download every part of this product as its own separate 1:1 scale SVG file" class="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="ruler" class="w-3.5 h-3.5"></i> 1:1 Solo SVGs</button>
            <button type="button" data-export-prod-png="${safeProd}" title="Extract all pattern parts of this product as a PNG photo" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="image-down" class="w-3.5 h-3.5"></i> Export PNG</button>
            <button type="button" data-open-3d="${safeProd}" title="Open 3D &amp; Volume Calibration Studio for this product" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="box" class="w-3.5 h-3.5"></i> 3D &amp; Volume</button>
            <button type="button" data-copy-prod="${safeProd}" title="Copy entire product to use with a different fabric material" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="copy" class="w-3.5 h-3.5"></i> Copy Product</button>
            <button type="button" data-add-part-to="${safeProd}" class="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1"><i data-lucide="plus" class="w-3.5 h-3.5"></i> Add Part</button>
            <button type="button" data-del-prod="${safeProd}" class="px-2.5 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white text-xs font-semibold flex items-center gap-1 transition"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i> Delete Product</button>
          </div>
        </div>
        <div class="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">${partsHtml}</div>
      </div>
    </div>
  `;

  window.lucide?.createIcons();

  document.getElementById('btn-back-to-products')?.addEventListener('click', () => {
    const returnProd = state.selectedLibraryProduct || lastOpenedLibraryProduct;
    const returnY = savedLibraryScrollY;
    state.selectedLibraryProduct = null;
    saveUiSession();
    renderPatternLibrary();

    requestAnimationFrame(() => {
      const targetCard = returnProd
        ? Array.from(document.querySelectorAll('#pattern-library-grid [data-open-prod]'))
            .find(el => el.dataset.openProd === returnProd)
        : null;

      if (returnY !== null && Number.isFinite(returnY)) {
        window.scrollTo(0, returnY);
      } else if (targetCard) {
        targetCard.scrollIntoView({ behavior: 'auto', block: 'center' });
      }

      if (targetCard) {
        targetCard.classList.add('ring-2', 'ring-indigo-500', 'ring-offset-2');
        setTimeout(() => {
          targetCard.classList.remove('ring-2', 'ring-indigo-500', 'ring-offset-2');
        }, 1200);
      }
    });
  });

  bindCoverHandlers();
  bindPinHandlers();
  bindCategoryHandlers();

  grid.querySelectorAll('[data-rename-prod]').forEach(inp => inp.addEventListener('change', () => {
    const oldName = inp.dataset.renameProd, newName = inp.value.trim();
    if (!newName || newName === oldName) { inp.value = oldName; return; }
    state.patterns.forEach(p => { if (p.product === oldName) p.product = newName; });
    state.orderItems.forEach(o => { if (o.product === oldName) o.product = newName; });
    if (state.productCovers && state.productCovers[oldName]) {
      state.productCovers[newName] = state.productCovers[oldName];
      delete state.productCovers[oldName];
    }
    if (state.productCategories && state.productCategories[oldName]) {
      state.productCategories[newName] = state.productCategories[oldName];
      delete state.productCategories[oldName];
    }
    if (Array.isArray(state.pinnedProducts)) {
      state.pinnedProducts = state.pinnedProducts.map(p => (p === oldName ? newName : p));
    }
    if (state.activeProduct === oldName) state.activeProduct = newName;
    if (state.selectedLibraryProduct === oldName) state.selectedLibraryProduct = newName;
    saveState(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(`Renamed product ${oldName} → ${newName}`);
  }));
  grid.querySelectorAll('[data-bulk-fab-btn]').forEach(btn => btn.addEventListener('click', () => {
    const prodKey = btn.dataset.bulkFabBtn;
    const fab = grid.querySelector(`[data-bulk-fab-sel="${CSS.escape(prodKey)}"]`)?.value || state.materials[0]?.name;
    if (!fab) return;
    const mat = getMaterialObj(fab);
    state.patterns.forEach(p => { if (p.product === prodKey) { p.fabric = fab; if (mat.allow180 === false) p.allow180 = false; } });
    saveState(); renderMaterialsBar(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(`Applied ${fab} to all parts of ${prodKey}`);
  }));
  grid.querySelectorAll('[data-export-prod-whole-svg11]').forEach(btn => btn.addEventListener('click', () => {
    exportWholeProductUnitSVG1to1(btn.dataset.exportProdWholeSvg11, showToast);
  }));
  grid.querySelectorAll('[data-export-prod-whole-dxf11]').forEach(btn => btn.addEventListener('click', () => {
    exportWholeProductUnitDXF1to1(btn.dataset.exportProdWholeDxf11, showToast);
  }));
  grid.querySelectorAll('[data-print-prod-whole]').forEach(btn => btn.addEventListener('click', () => {
    printWholeProductUnit1to1(btn.dataset.printProdWhole, showToast);
  }));
  grid.querySelectorAll('[data-export-prod-svg11]').forEach(btn => btn.addEventListener('click', () => {
    exportAllProductPartsSVG1to1(btn.dataset.exportProdSvg11, showToast);
  }));
  grid.querySelectorAll('[data-copy-prod]').forEach(btn => btn.addEventListener('click', () => {
    openCopyPatternModal({ mode: 'product', productName: btn.dataset.copyProd });
  }));
  grid.querySelectorAll('[data-open-3d]').forEach(btn => btn.addEventListener('click', () => {
    if (_onOpenModel3D) _onOpenModel3D(btn.dataset.open3d);
  }));
  grid.querySelectorAll('[data-copy-part]').forEach(btn => btn.addEventListener('click', () => {
    openCopyPatternModal({ mode: 'part', partId: btn.dataset.copyPart });
  }));
  grid.querySelectorAll('[data-export-prod-png]').forEach(btn => btn.addEventListener('click', () => {
    exportProductPartsPNG(btn.dataset.exportProdPng, showToast);
  }));
  grid.querySelectorAll('[data-export-part-png]').forEach(btn => btn.addEventListener('click', () => {
    exportSinglePartPNG(btn.dataset.exportPartPng, showToast);
  }));
  grid.querySelectorAll('[data-export-part-svg11]').forEach(btn => btn.addEventListener('click', () => {
    exportSinglePartSVG1to1(btn.dataset.exportPartSvg11, showToast);
  }));
  grid.querySelectorAll('[data-export-part-dxf11]').forEach(btn => btn.addEventListener('click', () => {
    exportSinglePartDXF1to1(btn.dataset.exportPartDxf11, showToast);
  }));
  grid.querySelectorAll('[data-print-part-solo]').forEach(btn => btn.addEventListener('click', () => {
    printSinglePart1to1(btn.getAttribute('data-print-part-solo'), showToast);
  }));
  grid.querySelectorAll('[data-add-part-to]').forEach(btn => btn.addEventListener('click', () => {
    renderMaterialsBar();
    document.getElementById('dig-prod').value = btn.dataset.addPartTo;
    document.getElementById('digitizer-panel').classList.remove('hidden');
    document.getElementById('digitizer-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  grid.querySelectorAll('[data-del-prod]').forEach(btn => btn.addEventListener('click', () => {
    const prodKey = btn.dataset.delProd;
    state.patterns = state.patterns.filter(p => p.product !== prodKey);
    state.orderItems = state.orderItems.filter(o => o.product !== prodKey);
    if (state.productCovers) delete state.productCovers[prodKey];
    if (state.productCategories) delete state.productCategories[prodKey];
    if (Array.isArray(state.pinnedProducts)) {
      state.pinnedProducts = state.pinnedProducts.filter(p => p !== prodKey);
    }
    state.selectedLibraryProduct = null;
    saveState(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(`Deleted product ${prodKey}`);
  }));
  grid.querySelectorAll('[data-edit-name]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editName);
    if (p && el.value.trim()) { p.name = el.value.trim(); saveState(); showToast('Renamed part'); }
  }));
  grid.querySelectorAll('[data-edit-fab]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editFab);
    if (p) { p.fabric = el.value; if (getMaterialObj(el.value).allow180 === false) p.allow180 = false; saveState(); renderMaterialsBar(); renderGroupPills(); runAndRenderNesting(); }
  }));
  grid.querySelectorAll('[data-edit-w]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editW);
    if (p) { p.widthCm = Math.max(1, parseFloat(el.value) || p.widthCm); saveState(); runAndRenderNesting(); }
  }));
  grid.querySelectorAll('[data-edit-h]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editH);
    if (p) { p.heightCm = Math.max(1, parseFloat(el.value) || p.heightCm); saveState(); runAndRenderNesting(); }
  }));
  grid.querySelectorAll('[data-edit-q]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editQ);
    if (p) { p.qtyPerUnit = Math.max(1, parseInt(el.value, 10) || 1); saveState(); renderPatternLibrary(); runAndRenderNesting(); }
  }));
  grid.querySelectorAll('[data-edit-orient]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editOrient);
    if (p) { p.orientation = el.value; saveState(); runAndRenderNesting(); }
  }));
  grid.querySelectorAll('[data-edit-dirmark]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.editDirmark);
    if (p) {
      p.directionMark = ['up', 'down', 'left', 'right'].includes(el.value) ? el.value : '';
      saveState();
      renderPatternLibrary();
      if (state.lastResult) {
        const badge = document.getElementById('marker-engine-badge')?.textContent || null;
        // Update matching placed items in current result immediately
        (state.lastResult.placed || []).forEach(it => {
          if (it.pattern && it.pattern.id === p.id) it.pattern.directionMark = p.directionMark;
        });
        renderNestingResult(state.lastResult, badge, { keepManualHistory: true });
      }
      showToast(p.directionMark ? `Set handle direction mark (${p.directionMark}) on "${p.name}"` : `Cleared direction mark on "${p.name}"`);
    }
  }));
  grid.querySelectorAll('[data-edit-180]').forEach(el => el.addEventListener('change', () => {
    const p = state.patterns.find(x => x.id === el.dataset.edit180);
    if (p) {
      p.allow180 = el.checked;
      if (!el.checked) p.pairOpposite = false;
      saveState(); renderPatternLibrary(); runAndRenderNesting();
    }
  }));
  grid.querySelectorAll('[data-toggle-pair]').forEach(btn => btn.addEventListener('click', () => {
    const p = state.patterns.find(x => x.id === btn.dataset.togglePair);
    if (p) {
      p.pairOpposite = !p.pairOpposite;
      if (p.pairOpposite) p.allow180 = true;
      saveState(); renderPatternLibrary(); runAndRenderNesting();
      showToast(
        p.pairOpposite
          ? `Paired ${p.id} opposite (0°/180°) for tighter interlocking`
          : `Turned off opposite pairing for ${p.id}`
      );
    }
  }));
  grid.querySelectorAll('[data-rot90-pat]').forEach(btn => btn.addEventListener('click', () => {
    rotatePattern90(btn.dataset.rot90Pat);
  }));
  grid.querySelectorAll('[data-edit-shape]').forEach(btn => btn.addEventListener('click', () => {
    if (_onEditPartShape) _onEditPartShape(btn.dataset.editShape);
  }));
  grid.querySelectorAll('[data-del-pat]').forEach(btn => btn.addEventListener('click', () => {
    state.patterns = state.patterns.filter(x => x.id !== btn.dataset.delPat);
    if (state.selectedLibraryProduct && !state.patterns.some(x => x.product === state.selectedLibraryProduct)) {
      state.selectedLibraryProduct = null;
    }
    saveState(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast('Part removed');
  }));
}

export function runRollWidthOptimizer(switchTab) {
  const selVal = document.getElementById('opt-fabric-select').value || `product::${state.activeProduct}`;
  const [mode, key] = selVal.split('::');
  const widths = [130, 140, 145, 150, 155, 160, 170, 180, 200];
  const matCostCfg = mode === 'fabric'
    ? resolveMaterialCostConfig(getMaterialObj(key), state)
    : resolveMaterialCostConfig(null, state);

  const results = widths.map(w => {
    const r = nestBatch(mode, key, w, state.selvageCm, state.spacingCm, state.truePoly, state.allow180Global, { quality: 'fast' });
    const totalM = r.totalRollLengthCm / 100;
    // Scale linear yield accurately for each candidate roll width from constant fabric GSM
    const widthMpk = matCostCfg.gsm > 0 ? gsmToMetersPerKg(matCostCfg.gsm, w) : matCostCfg.metersPerKg;
    const wc = calculateWeightCost({
      markerLengthCm: r.markerLengthCm,
      layers: r.layers,
      metersPerKg: widthMpk,
      costPerKg: matCostCfg.costPerKg,
      unitsCut: r.unitsCut,
      utilization: r.utilization
    });
    return {
      width: w,
      totalM,
      layerWeightKg: wc.layerWeightKg,
      totalWeightKg: wc.totalWeightKg,
      usedWeightKg: wc.usedWeightKg,
      wasteWeightKg: wc.wasteWeightKg,
      layers: r.layers,
      util: r.utilization,
      waste: r.waste,
      cost: wc.totalCostEgp,
      placed: r.placed.length
    };
  });

  const best = results.filter(r => r.placed > 0).reduce((a, b) => (!a || b.waste < a.waste ? b : a), null);
  const tbody = document.getElementById('opt-table-body');
  tbody.innerHTML = results.map(r => {
    const isBest = best && r.width === best.width;
    return `
      <tr class="${isBest ? 'bg-emerald-50/70 font-semibold' : ''}">
        <td class="py-2 pr-2 tabular-nums">${r.width} cm ${isBest ? '<span class="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-600 text-white">Best</span>' : ''}</td>
        <td class="py-2 px-2 tabular-nums">${r.totalM.toFixed(1)} m <span class="text-[10px] text-slate-400">(${r.layers}L)</span></td>
        <td class="py-2 px-2 tabular-nums">${r.totalWeightKg.toFixed(2)} kg <span class="text-[10px] text-slate-400">(${r.layerWeightKg.toFixed(2)}/L)</span></td>
        <td class="py-2 px-2 tabular-nums ${isBest ? 'text-emerald-700' : 'text-rose-600'}">${r.waste.toFixed(1)}% <span class="text-[10px] text-slate-400">(${r.wasteWeightKg.toFixed(2)} kg)</span></td>
        <td class="py-2 px-2 tabular-nums">${Math.round(r.cost).toLocaleString()} EGP</td>
        <td class="py-2 pl-2 text-right"><button type="button" data-apply-w="${r.width}" class="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-blue-50 hover:text-blue-700 text-[11px] font-medium">Use</button></td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-apply-w]').forEach(btn => btn.addEventListener('click', () => {
    state.rollWidthCm = parseInt(btn.dataset.applyW, 10);
    state.layoutMode = mode;
    if (mode === 'product') state.activeProduct = key; else state.activeFabric = key;
    document.getElementById('in-roll-width').value = state.rollWidthCm;
    syncRollLabels(); switchTab('nesting'); renderGroupPills(); runAndRenderNesting();
    showToast(`Applied ${state.rollWidthCm} cm roll width`);
  }));

  if (state.sparrowEnabled && best) {
    const bestBtn = tbody.querySelector(`[data-apply-w="${best.width}"]`);
    const actionCell = bestBtn?.parentElement;
    if (actionCell) {
      const spBtn = document.createElement('button');
      spBtn.type = 'button';
      spBtn.textContent = 'Sparrow';
      spBtn.title = `Run Sparrow High-Density nesting at ${best.width} cm`;
      spBtn.className = 'ml-1 px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition';
      spBtn.addEventListener('click', () => {
        state.rollWidthCm = best.width;
        state.layoutMode = mode;
        if (mode === 'product') state.activeProduct = key; else state.activeFabric = key;
        if (state.nestEngineMode === 'browser') {
          state.nestEngineMode = 'sparrow-fast';
          const sel = document.getElementById('sel-nest-engine');
          if (sel) sel.value = 'sparrow-fast';
        }
        document.getElementById('in-roll-width').value = state.rollWidthCm;
        syncRollLabels();
        switchTab('nesting');
        renderGroupPills();
        document.getElementById('btn-run-nest')?.click();
      });
      actionCell.appendChild(spBtn);
    }
  }

  const isDark = document.documentElement.classList.contains('dark');
  const tickColor = isDark ? '#cbd5e1' : '#1e293b';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.12)';
  const ctx = document.getElementById('opt-chart').getContext('2d');
  if (state.optChart) state.optChart.destroy();
  state.optChart = new window.Chart(ctx, {
    type: 'bar',
    data: {
      labels: results.map(r => `${r.width} cm`),
      datasets: [
        { label: 'Utilization %', data: results.map(r => Number(r.util.toFixed(1))), backgroundColor: '#10b981', borderRadius: 6 },
        { label: 'Waste %', data: results.map(r => Number(r.waste.toFixed(1))), backgroundColor: '#f43f5e', borderRadius: 6 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: tickColor } },
        y: { stacked: true, max: 100, grid: { color: gridColor }, ticks: { color: tickColor, callback: v => `${v}%` } }
      },
      plugins: { legend: { position: 'bottom', labels: { color: tickColor } } }
    }
  });
}

export function renderFullSummary() {
  const mode = state.layoutMode;
  const keys = mode === 'product' ? getActiveOrderProducts() : getUniqueFabrics();
  document.getElementById('summary-col-group').textContent = mode === 'product' ? 'Product (All Parts Merged)' : 'Fabric Roll Material';

  let totalMeters = 0, totalWeightKg = 0, totalUsedWeightKg = 0, totalWasteWeightKg = 0, totalCost = 0;
  const rows = keys.map(k => {
    const r = nestBatch(mode, k, state.rollWidthCm, state.selvageCm, state.spacingCm, state.truePoly, state.allow180Global);
    const markerM = r.markerLengthCm / 100, totalM = r.totalRollLengthCm / 100;
    const matCostCfg = mode === 'fabric'
      ? resolveMaterialCostConfig(getMaterialObj(k), state)
      : resolveMaterialCostConfig(null, state);
    const wc = calculateWeightCost({
      markerLengthCm: r.markerLengthCm,
      layers: r.layers,
      metersPerKg: matCostCfg.metersPerKg,
      costPerKg: matCostCfg.costPerKg,
      unitsCut: r.unitsCut,
      utilization: r.utilization
    });
    totalMeters += totalM;
    totalWeightKg += wc.totalWeightKg;
    totalUsedWeightKg += wc.usedWeightKg;
    totalWasteWeightKg += wc.wasteWeightKg;
    totalCost += wc.totalCostEgp;
    return {
      ...r,
      markerM,
      totalM,
      metersPerKg: wc.metersPerKg,
      costPerKg: wc.costPerKg,
      layerWeightKg: wc.layerWeightKg,
      totalWeightKg: wc.totalWeightKg,
      usedWeightKg: wc.usedWeightKg,
      wasteWeightKg: wc.wasteWeightKg,
      cost: wc.totalCostEgp
    };
  });

  const overallUtilPct = totalWeightKg > 0 ? (totalUsedWeightKg / totalWeightKg) * 100 : 0;
  const overallWastePct = totalWeightKg > 0 ? (totalWasteWeightKg / totalWeightKg) * 100 : 0;

  document.getElementById('summary-table-body').innerHTML = rows.map(r => `
    <tr>
      <td class="py-3 px-4 font-semibold text-slate-900">${r.label}</td>
      <td class="py-3 px-4 tabular-nums text-slate-700">${r.setsSummary}</td>
      <td class="py-3 px-4 tabular-nums font-semibold text-blue-700">${r.layers} layers <span class="text-xs font-normal text-slate-400">(${r.unitsCut} units)</span></td>
      <td class="py-3 px-4 tabular-nums">${r.markerM.toFixed(2)} m</td>
      <td class="py-3 px-4 tabular-nums font-bold text-slate-900">${r.totalM.toFixed(2)} m</td>
      <td class="py-3 px-4 tabular-nums font-semibold text-slate-800">${r.totalWeightKg.toFixed(2)} kg <span class="text-xs font-normal text-slate-400">(${r.layerWeightKg.toFixed(2)}/L)</span></td>
      <td class="py-3 px-4 tabular-nums text-emerald-600 font-medium">${r.utilization.toFixed(1)}% <span class="text-xs font-normal text-slate-500">(${r.usedWeightKg.toFixed(2)} kg)</span></td>
      <td class="py-3 px-4 tabular-nums text-rose-600 font-medium">${r.waste.toFixed(1)}% <span class="text-xs font-normal text-slate-500">(${r.wasteWeightKg.toFixed(2)} kg)</span></td>
      <td class="py-3 px-4 tabular-nums text-right font-semibold">${Math.round(r.cost).toLocaleString()} EGP</td>
    </tr>
  `).join('');

  document.getElementById('summary-table-foot').innerHTML = `
    <tr>
      <td class="py-3 px-4">Total Order (${state.orderItems.map(o => `${o.targetUnits}× ${o.product}`).join(', ') || 'Empty'})</td>
      <td class="py-3 px-4">—</td><td class="py-3 px-4">—</td><td class="py-3 px-4">—</td>
      <td class="py-3 px-4 tabular-nums">${totalMeters.toFixed(2)} m</td>
      <td class="py-3 px-4 tabular-nums">${totalWeightKg.toFixed(2)} kg</td>
      <td class="py-3 px-4 tabular-nums text-emerald-700">${overallUtilPct.toFixed(1)}% (${totalUsedWeightKg.toFixed(2)} kg)</td>
      <td class="py-3 px-4 tabular-nums text-rose-700">${overallWastePct.toFixed(1)}% (${totalWasteWeightKg.toFixed(2)} kg)</td>
      <td class="py-3 px-4 tabular-nums text-right">${Math.round(totalCost).toLocaleString()} EGP</td>
    </tr>
  `;
  state._summaryRows = rows;
  return rows;
}

let _expandedAssignCategory = null;

export function renderCategoryManagerModal() {
  const listEl = document.getElementById('category-manager-list');
  const quickEl = document.getElementById('category-quick-add-row');
  if (!listEl) return;

  const prods = getUniqueProducts();
  const categories = getUniqueCategories();

  if (quickEl) {
    const presets = ['Pillows', 'Seats', 'Supports', 'شنط', 'Covers', 'Accessories'];
    const missing = presets.filter(p => !categories.includes(p));
    if (missing.length > 0) {
      quickEl.innerHTML = `<span class="text-slate-400 font-medium">Quick add:</span>` +
        missing.map(name => `
          <button type="button" data-quick-add-cat="${escapeHtml(name)}" class="px-2 py-0.5 rounded-full bg-slate-100 hover:bg-indigo-100 text-slate-600 hover:text-indigo-700 font-semibold transition flex items-center gap-1">
            <i data-lucide="plus" class="w-3 h-3"></i>
            <span dir="auto">${escapeHtml(name)}</span>
          </button>
        `).join('');
      quickEl.querySelectorAll('[data-quick-add-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          const name = btn.dataset.quickAddCat;
          if (addCustomCategory(name)) {
            saveState();
            renderPatternLibrary();
            renderCategoryManagerModal();
            showToast(`Added category "${name}"`);
          }
        });
      });
    } else {
      quickEl.innerHTML = '';
    }
  }

  if (categories.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 p-6 text-center space-y-1.5">
        <i data-lucide="folder-plus" class="w-7 h-7 text-slate-400 mx-auto"></i>
        <div class="text-xs font-bold text-slate-700">No categories yet</div>
        <p class="text-[11px] text-slate-500">Type a name above or click one of the quick-add pills to create your first category.</p>
      </div>
    `;
    window.lucide?.createIcons();
    return;
  }

  listEl.innerHTML = categories.map(cat => {
    const safeCat = escapeHtml(cat);
    const assigned = prods.filter(p => getProductCategory(p) === cat);
    const isExpanded = _expandedAssignCategory === cat;
    const checkboxesHtml = isExpanded
      ? `
        <div class="pt-3 mt-3 border-t border-slate-100 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-semibold text-slate-500">Select products in "${safeCat}" (${assigned.length} / ${prods.length}):</span>
            ${prods.length > 0 ? `
              <button type="button" data-cat-clear-assigned="${safeCat}" class="text-[11px] font-semibold text-slate-400 hover:text-rose-600 transition">Clear all</button>
            ` : ''}
          </div>
          ${prods.length === 0
            ? '<p class="text-xs text-slate-400 italic">No products created yet.</p>'
            : `<div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-1">
                ${prods.map(p => {
                  const pCat = getProductCategory(p);
                  const checked = pCat === cat;
                  const otherNote = !checked && pCat ? ` <span class="text-[10px] text-slate-400">(${escapeHtml(pCat)})</span>` : '';
                  return `
                    <label class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border ${checked ? 'bg-indigo-50 border-indigo-400' : 'bg-white border-slate-200 hover:border-slate-300'} cursor-pointer transition text-xs">
                      <input type="checkbox" data-cat-assign-cb="${safeCat}" data-prod-name="${escapeHtml(p)}" ${checked ? 'checked' : ''} class="rounded text-indigo-600 focus:ring-indigo-500 shrink-0">
                      <span dir="auto" class="font-medium text-slate-800 truncate">${escapeHtml(p)}${otherNote}</span>
                    </label>
                  `;
                }).join('')}
              </div>`}
        </div>
      `
      : '';

    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-1 min-w-[180px]">
            <i data-lucide="folder" class="w-4 h-4 text-indigo-500 shrink-0"></i>
            <input type="text" dir="auto" value="${safeCat}" data-cat-rename-input="${safeCat}" class="flex-1 min-w-0 bg-white border border-slate-200 focus:border-indigo-500 focus:outline-none rounded-lg px-2.5 py-1 text-xs sm:text-sm font-bold text-slate-800">
            <span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-semibold tabular-nums shrink-0">${assigned.length} ${assigned.length === 1 ? 'product' : 'products'}</span>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <button type="button" data-cat-assign-toggle="${safeCat}" class="px-2.5 py-1 rounded-lg border ${isExpanded ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white hover:bg-indigo-50 text-slate-700 border-slate-200'} text-[11px] font-semibold flex items-center gap-1 transition">
              <i data-lucide="check-square" class="w-3.5 h-3.5"></i>
              <span>${isExpanded ? 'Hide Products' : 'Assign Products'}</span>
            </button>
            <button type="button" data-cat-add-order="${safeCat}" ${assigned.length === 0 ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed text-emerald-700 border border-emerald-200 text-[11px] font-semibold flex items-center gap-1 transition" title="Add all products in this category to Production Order">
              <i data-lucide="package-plus" class="w-3.5 h-3.5"></i>
              <span>+ Order</span>
            </button>
            <button type="button" data-cat-delete="${safeCat}" class="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition" title="Delete category (products will not be deleted)">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>
        ${checkboxesHtml}
      </div>
    `;
  }).join('');

  window.lucide?.createIcons();

  // Bind rename
  listEl.querySelectorAll('[data-cat-rename-input]').forEach(inp => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
      }
    });
    inp.addEventListener('change', () => {
      const oldName = inp.dataset.catRenameInput;
      const newName = inp.value.trim();
      if (!newName || newName === oldName) {
        inp.value = oldName;
        return;
      }
      if (renameCategory(oldName, newName)) {
        if (_expandedAssignCategory === oldName) _expandedAssignCategory = newName;
        saveState();
        renderPatternLibrary();
        renderCategoryManagerModal();
        showToast(`Renamed category "${oldName}" → "${newName}"`);
      }
    });
  });

  // Bind assign toggle
  listEl.querySelectorAll('[data-cat-assign-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.catAssignToggle;
      _expandedAssignCategory = _expandedAssignCategory === cat ? null : cat;
      renderCategoryManagerModal();
    });
  });

  // Bind bulk product checkboxes
  listEl.querySelectorAll('[data-cat-assign-cb]').forEach(cb => {
    cb.addEventListener('change', () => {
      const cat = cb.dataset.catAssignCb;
      const prod = cb.dataset.prodName;
      setProductCategory(prod, cb.checked ? cat : '');
      saveState();
      renderPatternLibrary();
      renderCategoryManagerModal();
    });
  });

  // Bind clear all assigned in category
  listEl.querySelectorAll('[data-cat-clear-assigned]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.catClearAssigned;
      for (const p of prods) {
        if (getProductCategory(p) === cat) setProductCategory(p, '');
      }
      saveState();
      renderPatternLibrary();
      renderCategoryManagerModal();
      showToast(`Cleared products from "${cat}"`);
    });
  });

  // Bind add all in category to Production Order
  listEl.querySelectorAll('[data-cat-add-order]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.catAddOrder;
      const matching = prods.filter(p => getProductCategory(p) === cat);
      let added = 0;
      for (const p of matching) {
        if (!getOrderItem(p)) {
          state.orderItems.push(createDefaultOrderItem(p));
          added++;
        }
      }
      if (added > 0) {
        saveState();
        renderOrderInputs();
        renderGroupPills();
        renderPatternLibrary();
        runAndRenderNesting();
        showToast(`Added ${added} product${added === 1 ? '' : 's'} from "${cat}" to Production Order`);
      } else {
        showToast(`All products in "${cat}" are already in the Production Order`);
      }
    });
  });

  // Bind delete category
  listEl.querySelectorAll('[data-cat-delete]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.catDelete;
      if (_expandedAssignCategory === cat) _expandedAssignCategory = null;
      deleteCategory(cat);
      saveState();
      renderPatternLibrary();
      renderCategoryManagerModal();
      showToast(`Deleted category "${cat}"`);
    });
  });
}

export function renderOrderPickerModal(pickerState, onAddProducts) {
  const pillsEl = document.getElementById('order-picker-pills');
  const gridEl = document.getElementById('order-picker-grid');
  const selLbl = document.getElementById('lbl-order-picker-selected');
  const confirmBtn = document.getElementById('btn-order-picker-confirm');
  const confirmLbl = document.getElementById('lbl-order-picker-confirm');
  const clearSearchBtn = document.getElementById('btn-clear-order-picker-search');
  if (!gridEl) return;

  const activeSet = new Set(getActiveOrderProducts());
  const allProds = getUniqueProducts().filter(p => !activeSet.has(p));
  const pinnedSet = new Set(Array.isArray(state.pinnedProducts) ? state.pinnedProducts : []);
  const pinnedOrder = new Map((state.pinnedProducts || []).map((p, idx) => [p, idx]));

  // Remove any previously selected items that are no longer available
  for (const p of [...pickerState.selected]) {
    if (!allProds.includes(p)) pickerState.selected.delete(p);
  }

  const sortedAvailable = [...allProds].sort((a, b) => {
    const pa = pinnedSet.has(a);
    const pb = pinnedSet.has(b);
    if (pa && pb) return (pinnedOrder.get(a) ?? 0) - (pinnedOrder.get(b) ?? 0);
    if (pa) return -1;
    if (pb) return 1;
    return 0;
  });

  const availPinnedCount = sortedAvailable.filter(p => pinnedSet.has(p)).length;
  const catCounts = new Map();
  let uncatCount = 0;
  for (const p of sortedAvailable) {
    const c = getProductCategory(p);
    if (c) catCounts.set(c, (catCounts.get(c) || 0) + 1);
    else uncatCount++;
  }
  const availCats = [...catCounts.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  // Reset invalid filter
  if (
    pickerState.category &&
    pickerState.category !== '__PINNED__' &&
    pickerState.category !== '__NONE__' &&
    !availCats.includes(pickerState.category)
  ) {
    pickerState.category = '';
  }

  const rawQuery = String(pickerState.query || '').trim();
  const query = rawQuery.toLowerCase();
  if (clearSearchBtn) clearSearchBtn.classList.toggle('hidden', rawQuery.length === 0);

  if (pillsEl) {
    const makePill = (val, label, count, extraIcon = '') => {
      const active = pickerState.category === val;
      const cls = active
        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
        : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200 hover:border-blue-300';
      return `<button type="button" data-op-cat="${escapeHtml(val)}" class="px-2.5 py-1 rounded-full border text-xs font-semibold transition flex items-center gap-1.5 ${cls}">
        ${extraIcon}
        <span dir="auto">${escapeHtml(label)}</span>
        <span class="px-1.5 rounded-full text-[10px] font-bold tabular-nums ${active ? 'bg-white/20 text-white' : 'bg-slate-200/80 text-slate-600'}">${count}</span>
      </button>`;
    };
    const pills = [makePill('', 'All', sortedAvailable.length)];
    if (availPinnedCount > 0) {
      pills.push(makePill('__PINNED__', 'Pinned', availPinnedCount, '<i data-lucide="pin" class="w-3 h-3"></i>'));
    }
    for (const c of availCats) {
      pills.push(makePill(c, c, catCounts.get(c) || 0));
    }
    if (availCats.length > 0 && uncatCount > 0) {
      pills.push(makePill('__NONE__', 'Uncategorized', uncatCount));
    }
    // 1-click "Add Entire Category" shortcut when a category pill is active
    if (pickerState.category && pickerState.category !== '__PINNED__') {
      const catLabel = pickerState.category === '__NONE__' ? 'Uncategorized' : pickerState.category;
      const catProds = sortedAvailable.filter(p =>
        pickerState.category === '__NONE__' ? !getProductCategory(p) : getProductCategory(p) === pickerState.category
      );
      if (catProds.length > 0) {
        pills.push(`
          <button type="button" id="btn-op-add-category" class="ml-auto px-2.5 py-1 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold flex items-center gap-1 transition">
            <i data-lucide="plus-circle" class="w-3.5 h-3.5"></i>
            <span dir="auto">Add All "${escapeHtml(catLabel)}" (${catProds.length})</span>
          </button>
        `);
      }
    }
    pillsEl.innerHTML = pills.join('');
    pillsEl.querySelectorAll('[data-op-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        pickerState.category = btn.dataset.opCat || '';
        renderOrderPickerModal(pickerState, onAddProducts);
      });
    });
    document.getElementById('btn-op-add-category')?.addEventListener('click', () => {
      const catProds = sortedAvailable.filter(p =>
        pickerState.category === '__NONE__' ? !getProductCategory(p) : getProductCategory(p) === pickerState.category
      );
      if (catProds.length > 0 && onAddProducts) onAddProducts(catProds);
    });
  }

  const filtered = sortedAvailable.filter(prod => {
    const cat = getProductCategory(prod);
    if (pickerState.category === '__PINNED__' && !pinnedSet.has(prod)) return false;
    if (pickerState.category === '__NONE__' && cat) return false;
    if (
      pickerState.category &&
      pickerState.category !== '__PINNED__' &&
      pickerState.category !== '__NONE__' &&
      cat !== pickerState.category
    ) {
      return false;
    }
    if (!query) return true;
    if (prod.toLowerCase().includes(query)) return true;
    if (cat && cat.toLowerCase().includes(query)) return true;
    const parts = state.patterns.filter(p => p.product === prod);
    return parts.some(p =>
      (p.name && p.name.toLowerCase().includes(query)) ||
      (p.fabric && p.fabric.toLowerCase().includes(query))
    );
  });

  pickerState.visibleProducts = filtered;

  if (sortedAvailable.length === 0) {
    gridEl.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 p-8 text-center space-y-1.5">
        <i data-lucide="check-circle-2" class="w-8 h-8 text-emerald-500 mx-auto"></i>
        <div class="text-sm font-bold text-slate-800">All products are already in the order</div>
        <p class="text-xs text-slate-500">Create a new product in the Products &amp; Digitizer tab to add more items.</p>
      </div>
    `;
  } else if (filtered.length === 0) {
    gridEl.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 p-8 text-center space-y-2">
        <i data-lucide="search-x" class="w-7 h-7 text-slate-400 mx-auto"></i>
        <div class="text-sm font-bold text-slate-800">No matching products</div>
        <p class="text-xs text-slate-500">Try a different search keyword or switch category filter.</p>
      </div>
    `;
  } else {
    gridEl.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        ${filtered.map(prod => {
          const parts = state.patterns.filter(p => p.product === prod);
          const fabrics = [...new Set(parts.map(p => p.fabric).filter(Boolean))];
          const cat = getProductCategory(prod);
          const isPinned = pinnedSet.has(prod);
          const isSelected = pickerState.selected.has(prod);
          const coverUrl = state.productCovers?.[prod];
          const hasCover = isSafeImageDataUrl(coverUrl);
          const safeProd = escapeHtml(prod);

          const thumbHtml = hasCover
            ? `<img src="${coverUrl}" alt="${safeProd}" class="w-14 h-12 rounded-lg object-cover border border-slate-200 shrink-0">`
            : `<div class="w-14 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center p-1 shrink-0 overflow-hidden">
                 ${parts[0] ? buildPartSvg(parts[0], 48, 38, 3) : '<i data-lucide="box" class="w-4 h-4 text-slate-400"></i>'}
               </div>`;

          return `
            <label data-op-card="${safeProd}" class="flex items-center gap-3 p-2.5 rounded-xl border ${isSelected ? 'bg-blue-50 border-blue-500 ring-1 ring-blue-500/30' : 'bg-white border-slate-200 hover:border-blue-300'} cursor-pointer transition">
              <input type="checkbox" data-op-cb="${safeProd}" ${isSelected ? 'checked' : ''} class="rounded text-blue-600 focus:ring-blue-500 shrink-0">
              ${thumbHtml}
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-start justify-between gap-1.5">
                  <span dir="auto" class="text-xs sm:text-sm font-bold text-slate-900 leading-snug break-words">${safeProd}</span>
                  ${isPinned ? '<i data-lucide="pin" class="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5"></i>' : ''}
                </div>
                <div class="flex flex-wrap items-center gap-1">
                  <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">${parts.length} ${parts.length === 1 ? 'part' : 'parts'}</span>
                  ${cat ? `<span dir="auto" class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold">${escapeHtml(cat)}</span>` : ''}
                  ${fabrics[0] ? `<span dir="auto" class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] truncate max-w-[120px]">${escapeHtml(fabrics[0])}</span>` : ''}
                </div>
              </div>
            </label>
          `;
        }).join('')}
      </div>
    `;

    gridEl.querySelectorAll('[data-op-cb]').forEach(cb => {
      cb.addEventListener('change', () => {
        const prod = cb.dataset.opCb;
        if (cb.checked) pickerState.selected.add(prod);
        else pickerState.selected.delete(prod);
        renderOrderPickerModal(pickerState, onAddProducts);
      });
    });
  }

  const selCount = pickerState.selected.size;
  if (selLbl) selLbl.textContent = `${selCount} product${selCount === 1 ? '' : 's'} selected`;
  if (confirmBtn) confirmBtn.disabled = selCount === 0;
  if (confirmLbl) confirmLbl.textContent = selCount > 0 ? `Add Selected (${selCount})` : 'Add Selected';

  window.lucide?.createIcons();
}
