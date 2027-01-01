import { state, defaults, PALETTE, STORAGE_KEY, loadInitialData, saveState, saveUiSession, loadUiSession, loadLastNestResult, getOrderItem, createDefaultOrderItem, applyBestMatchedLayers, getMaterialObj, setProductCategory, addCustomCategory, normalizeUserSettings } from './state.js?v=20261219a';
import { requireAuth, getAuth, logout, changePassword, deleteAccount, apiFetch, getUserStorageKey, getUiSessionKey, getLastNestKey } from './auth.js?v=20261219a';
import { nestBatch, nestBatchAsync, polygonAreaNorm } from './nesting-engine.js?v=20261219a';
import { calculateWeightCost, gsmToMetersPerKg, metersPerKgToGsm } from './cost-calculator.js?v=20261215l';
import { setDigitizerImage, processDigitizerPhoto } from './digitizer.js?v=20261219a';
import { downloadBlob, exportSVG, exportDXF, exportCSV, exportFullSummaryCSV, printSavedNestSheet } from './exporters.js?v=20261219a';
import {
  loadSavedNests,
  initSavedNestsUI,
  renderSavedNestsView,
  renderActiveSavedBanner,
  getActiveSavedNest,
  serializeNestResultSnapshot,
} from './saved-nests.js?v=20261224a';
import {
  showToast, syncRollLabels, renderOrderInputs, renderGroupPills,
  runAndRenderNesting, renderNestingResult, renderMaterialsBar, renderPatternLibrary,
  runRollWidthOptimizer, renderFullSummary, renderCategoryManagerModal, renderOrderPickerModal,
  applyMaterialToRollControls, setEditMaterialHandler,
  setEditPartShapeHandler, setOpenModel3DHandler, deleteMaterialByName
} from './renderer.js?v=20261227b';
import { renderMaterialsView } from './materials-view.js?v=20261219e';
import { openPartEditor, bindPartEditorEvents } from './part-editor.js?v=20261219e';
import { makePartSourceKey, savePartSource } from './part-sources.js?v=20261214c';
import { initModel3DStudioUI, onActivateModel3DTab, openProductIn3DStudio } from './model3d-view.js?v=20270101d';

let editingMaterialName = null;
let deleteMaterialConfirmPending = false;
let lastDigitizerDataUrl = null;
let aiUndoSnapshot = null;
let nestRunning = false;
let nestStopRequested = false;
let activeServerNestJobId = null;

function syncNestEngineUI() {
  const sel = document.getElementById('sel-nest-engine');
  if (!sel) return;
  const sparrowOpts = [...sel.options].filter(o => o.value === 'sparrow-fast' || o.value === 'sparrow-max');
  if (!state.sparrowEnabled) {
    sparrowOpts.forEach(o => { o.disabled = true; });
    sel.title = 'Sparrow server engine is unavailable — using Browser JS preview';
    if (state.nestEngineMode !== 'browser') {
      state.nestEngineMode = 'browser';
    }
  } else {
    sparrowOpts.forEach(o => { o.disabled = false; });
    sel.title = 'Choose server-side Sparrow continuous nesting or instant browser preview';
  }
  sel.value = state.nestEngineMode || (state.sparrowEnabled ? 'sparrow-fast' : 'browser');
}

function syncThemeToggleUI() {
  const isDark = document.documentElement.classList.contains('dark');
  const iconWrap = document.getElementById('theme-toggle-icon');
  const labelEl = document.getElementById('theme-toggle-label');
  if (iconWrap) {
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', isDark ? 'sun' : 'moon');
    icon.className = 'w-4 h-4';
    iconWrap.replaceChildren(icon);
  }
  if (labelEl) labelEl.textContent = isDark ? 'Light' : 'Dark';
  window.lucide?.createIcons();
}

function setTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  try { localStorage.setItem('nestor_theme', isDark ? 'dark' : 'light'); } catch (_) { }
  syncThemeToggleUI();
  if (state.lastResult) {
    const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
    renderNestingResult(state.lastResult, currentBadge);
  } else {
    runAndRenderNesting();
  }
  const optView = document.getElementById('view-optimizer');
  if (optView && !optView.classList.contains('hidden')) {
    runRollWidthOptimizer(switchTab);
  }
  const savedView = document.getElementById('view-saved');
  if (savedView && !savedView.classList.contains('hidden')) {
    renderSavedNestsView();
  }
}

function getMaterialsViewCallbacks() {
  return {
    onUseInNesting: (matName) => {
      state.layoutMode = 'fabric';
      state.activeFabric = matName;
      renderGroupPills();
      switchTab('nesting');
      runAndRenderNesting();
      showToast(`Using "${matName}" in Marker Nesting`);
    },
  };
}

function switchTab(tabName, { preserveLibraryProduct = false } = {}) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-btn').forEach(b => {
    const active = b.dataset.tab === tabName;
    b.classList.toggle('active', active);
    b.classList.toggle('text-slate-600', !active);
  });
  ['nesting', 'saved', 'library', 'model3d', 'materials', 'optimizer', 'summary'].forEach(t => {
    document.getElementById(`view-${t}`)?.classList.toggle('hidden', t !== tabName);
  });
  if (tabName === 'saved') renderSavedNestsView();
  if (tabName === 'model3d') onActivateModel3DTab();
  if (tabName === 'optimizer') runRollWidthOptimizer(switchTab);
  if (tabName === 'summary') renderFullSummary();
  if (tabName === 'library') {
    if (!preserveLibraryProduct) state.selectedLibraryProduct = null;
    renderPatternLibrary();
  }
  if (tabName === 'materials') {
    if (!preserveLibraryProduct) state.selectedMaterialName = null;
    renderMaterialsView(getMaterialsViewCallbacks());
  }
  saveUiSession();
}

function openMaterialModal(materialName = null) {
  const titleEl = document.getElementById('material-modal-title');
  const saveBtn = document.getElementById('btn-save-material');
  const delBtn = document.getElementById('btn-delete-material');
  const delLabel = document.getElementById('btn-delete-material-label');
  const nameInput = document.getElementById('mat-name');

  deleteMaterialConfirmPending = false;
  if (delLabel) delLabel.textContent = 'Delete';

  if (materialName) {
    const mat = state.materials.find(m => m.name === materialName) || getMaterialObj(materialName);
    editingMaterialName = materialName;
    if (titleEl) titleEl.textContent = 'Edit Fabric Material';
    if (saveBtn) saveBtn.textContent = 'Update Material';
    if (delBtn) delBtn.classList.toggle('hidden', state.materials.length <= 1);
    const wVal = mat.defaultWidthCm ?? state.rollWidthCm;
    const mpkVal = mat.metersPerKg ?? state.metersPerKg;
    const gsmVal = mat.specs?.gsm && Number(mat.specs.gsm) > 0
      ? Math.round(Number(mat.specs.gsm))
      : Math.round(metersPerKgToGsm(mpkVal, wVal));
    nameInput.value = mat.name;
    document.getElementById('mat-width').value = wVal;
    document.getElementById('mat-meters-per-kg').value = mpkVal;
    const matGsmEl = document.getElementById('mat-gsm');
    if (matGsmEl) matGsmEl.value = gsmVal > 0 ? String(gsmVal) : '';
    document.getElementById('mat-cost-kg').value = mat.costPerKg ?? state.costPerKg;
    document.getElementById('mat-allow180').checked = mat.allow180 !== false;
  } else {
    editingMaterialName = null;
    if (titleEl) titleEl.textContent = 'Add New Fabric Material';
    if (saveBtn) saveBtn.textContent = 'Save Material';
    if (delBtn) delBtn.classList.add('hidden');
    nameInput.value = '';
    document.getElementById('mat-width').value = state.rollWidthCm;
    document.getElementById('mat-meters-per-kg').value = state.metersPerKg;
    const matGsmEl = document.getElementById('mat-gsm');
    if (matGsmEl) matGsmEl.value = String(Math.round(metersPerKgToGsm(state.metersPerKg, state.rollWidthCm)));
    document.getElementById('mat-cost-kg').value = state.costPerKg;
    document.getElementById('mat-allow180').checked = true;
  }
  document.getElementById('material-modal').classList.remove('hidden');
  window.lucide?.createIcons();
  nameInput.focus();
}

function closeMaterialModal() {
  editingMaterialName = null;
  deleteMaterialConfirmPending = false;
  document.getElementById('material-modal').classList.add('hidden');
}

function openProductModal() {
  renderMaterialsBar();
  document.getElementById('new-prod-code').value = '';
  document.getElementById('new-prod-part-name').value = '1_ Main Cover';
  document.getElementById('product-modal').classList.remove('hidden');
}

function closeProductModal() {
  document.getElementById('product-modal').classList.add('hidden');
}

function resolveOrCreateMaterial(rawFabric, allow180Hint = true) {
  const cleaned = String(rawFabric || '').trim().slice(0, 100);
  if (!cleaned) return state.materials[0]?.name || 'Heidi (هايدي)';

  const lower = cleaned.toLowerCase();
  const exact = state.materials.find(m => m.name.toLowerCase() === lower);
  if (exact) return exact.name;

  // Match PatternCut Studio short names like "Heidi" -> "Heidi (هايدي)"
  const prefixMatch = state.materials.find(m => {
    const mLower = m.name.toLowerCase();
    return mLower.startsWith(`${lower} (`) || mLower.split('(')[0].trim() === lower;
  });
  if (prefixMatch) return prefixMatch.name;

  const isDirectional = lower.includes('velvet') || cleaned.includes('قطيفة');
  const allow180 = typeof allow180Hint === 'boolean' ? allow180Hint && !isDirectional : !isDirectional;
  state.materials.push({
    name: cleaned,
    defaultWidthCm: state.rollWidthCm || 150,
    metersPerKg: Number.isFinite(Number(state.metersPerKg)) && Number(state.metersPerKg) > 0 ? Number(state.metersPerKg) : 3.0,
    costPerKg: Number.isFinite(Number(state.costPerKg)) ? state.costPerKg : 180,
    allow180,
    specs: { composition: '', gsm: '', stretch: '', supplier: '', notes: '' },
    colors: [],
    photoDataUrl: ''
  });
  return cleaned;
}

function normalizeImportedPolygon(rawPoly) {
  const fallback = [[0, 0], [1, 0], [1, 1], [0, 1]];
  if (!Array.isArray(rawPoly) || rawPoly.length < 3) return fallback;
  const pts = [];
  for (const pt of rawPoly) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push([x, y]);
  }
  if (pts.length < 3) return fallback;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  if (sx <= 1e-6 || sy <= 1e-6) return fallback;
  return pts.map(([x, y]) => [
    Math.max(0, Math.min(1, Number(((x - minX) / sx).toFixed(4)))),
    Math.max(0, Math.min(1, Number(((y - minY) / sy).toFixed(4))))
  ]);
}

function importPatternCutProduct(parsed, { append = true } = {}) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.parts) || parsed.parts.length === 0) {
    return false;
  }

  const prodCode = String(parsed.id || parsed.name || 'CUSTOM').trim().slice(0, 80) || 'CUSTOM';
  const existingForProd = state.patterns.filter(p => p.product === prodCode);
  const existingColorById = new Map(existingForProd.map(p => [p.id, p.color]));
  const isUpdate = existingForProd.length > 0;
  const shouldAppend = Boolean(isUpdate && append);

  // Keep existing product parts when append=true; otherwise replace only this product's parts
  const keptPatterns = shouldAppend
    ? [...state.patterns]
    : state.patterns.filter(p => p.product !== prodCode);
  const usedIds = new Set(keptPatterns.map(p => p.id));
  const numOffset = shouldAppend ? existingForProd.length : 0;

  const newParts = parsed.parts.map((part, idx) => {
    const rawId = String(part?.id || `${prodCode}-${numOffset + idx + 1}`).trim().slice(0, 80) || `${prodCode}-${numOffset + idx + 1}`;
    let partId = rawId;
    let suffix = 2;
    while (usedIds.has(partId)) {
      partId = `${rawId}_${suffix++}`;
    }
    usedIds.add(partId);

    const partName = String(part?.name || `Part ${numOffset + idx + 1}`).trim().slice(0, 120) || `Part ${numOffset + idx + 1}`;
    const allow180Raw = typeof part?.allow180 === 'boolean' ? part.allow180 : undefined;
    const fabricName = resolveOrCreateMaterial(part?.fabric, allow180Raw ?? true);
    const matObj = getMaterialObj(fabricName);

    const wCm = Math.max(0.5, Math.min(1000, Number(part?.wCm ?? part?.widthCm) || 30));
    const hCm = Math.max(0.5, Math.min(1000, Number(part?.hCm ?? part?.heightCm) || 30));
    const qtyPerUnit = Math.max(1, parseInt(part?.qty ?? part?.qtyPerUnit ?? 1, 10) || 1);
    const orientation = part?.orientation === 'vertical' ? 'vertical' : 'horizontal';
    const allow180 = allow180Raw !== undefined ? allow180Raw : (matObj.allow180 !== false);
    const poly = normalizeImportedPolygon(part?.polygon ?? part?.poly);
    const color = existingColorById.get(partId) || PALETTE[(keptPatterns.length + idx) % PALETTE.length];

    return {
      id: partId,
      name: partName,
      product: prodCode,
      fabric: fabricName,
      widthCm: wCm,
      heightCm: hCm,
      qtyPerUnit,
      orientation,
      allow180,
      color,
      poly
    };
  });

  state.patterns = [...keptPatterns, ...newParts];
  if (!getOrderItem(prodCode)) {
    state.orderItems.push({ product: prodCode, targetUnits: 60, setsPerLayer: 3, layerMode: 'auto', manualLayers: 20 });
  }
  if (state.layoutMode === 'product') {
    state.activeProduct = prodCode;
  }

  saveState();
  renderMaterialsBar();
  renderOrderInputs();
  renderGroupPills();
  renderPatternLibrary();
  runAndRenderNesting();
  const totalForProd = state.patterns.filter(p => p.product === prodCode).length;
  const verb = shouldAppend ? 'Appended to' : (isUpdate ? 'Replaced' : 'Imported');
  const countLabel = shouldAppend ? `+${newParts.length} parts · ${totalForProd} total` : `${newParts.length} parts`;
  showToast(`${verb} ${prodCode} (${countLabel}) from PatternCut JSON`);
  return true;
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.querySelectorAll('[data-layout-mode]').forEach(btn => btn.addEventListener('click', () => {
    state.layoutMode = btn.dataset.layoutMode;
    renderGroupPills(); runAndRenderNesting();
  }));

  const readLayerOptInputs = () => {
    const layersEl = document.getElementById('in-target-layers');
    const modeEl = document.getElementById('sel-layer-opt-mode');
    if (layersEl) {
      const parsed = Math.max(1, parseInt(layersEl.value || '100', 10) || 100);
      state.targetLayersCap = parsed;
      layersEl.value = String(parsed);
    }
    if (modeEl) {
      state.layerOptMode = modeEl.value === 'exact' ? 'exact' : 'max';
    }
  };

  const runAutoMatchOrderLayers = (notify = true) => {
    readLayerOptInputs();
    const match = applyBestMatchedLayers(state.targetLayersCap, state.layerOptMode);
    if (!match) {
      if (notify) showToast('Add products with Target Qty > 0 to optimize sets');
      return;
    }
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
    if (notify) {
      const setsSummary = match.perProduct.map(p => `${p.product}: ${p.setsPerLayer}/lay`).join(' · ');
      const extraLabel = match.extra === 0 ? 'exact match' : `+${match.extra} extra units`;
      showToast(`Optimized to ${match.layers} layers (${extraLabel}) — ${setsSummary}`);
    }
  };

  document.getElementById('in-target-layers')?.addEventListener('change', () => {
    readLayerOptInputs();
    saveUiSession();
    if (state.autoMatchLayers) {
      runAutoMatchOrderLayers(true);
    } else {
      renderOrderInputs();
    }
  });

  document.getElementById('sel-layer-opt-mode')?.addEventListener('change', () => {
    readLayerOptInputs();
    saveUiSession();
    if (state.autoMatchLayers) {
      runAutoMatchOrderLayers(true);
    }
  });

  document.getElementById('btn-auto-match-layers')?.addEventListener('click', () => {
    runAutoMatchOrderLayers(true);
  });

  document.getElementById('chk-auto-match-layers')?.addEventListener('change', e => {
    state.autoMatchLayers = Boolean(e.target.checked);
    saveUiSession();
    if (state.autoMatchLayers) {
      runAutoMatchOrderLayers(true);
    }
  });

  // Visual Product Picker Modal for Production Order
  const orderPickerState = { query: '', category: '', selected: new Set(), visibleProducts: [] };
  const orderPickerModal = document.getElementById('order-picker-modal');
  const orderPickerSearch = document.getElementById('in-order-picker-search');

  const closeOrderPicker = () => {
    orderPickerModal?.classList.add('hidden');
  };

  const commitOrderPickerProducts = (prodsToAdd) => {
    const unique = [...new Set(prodsToAdd)].filter(p => p && !getOrderItem(p));
    if (unique.length === 0) return;
    for (const prod of unique) {
      state.orderItems.push(createDefaultOrderItem(prod));
    }
    if (state.layoutMode === 'product') state.activeProduct = unique[unique.length - 1];
    if (state.autoMatchLayers) applyBestMatchedLayers();
    saveState();
    renderOrderInputs();
    renderGroupPills();
    renderPatternLibrary();
    runAndRenderNesting();
    closeOrderPicker();
    showToast(
      unique.length === 1
        ? `Added ${unique[0]} to production order`
        : `Added ${unique.length} products to production order`
    );
  };

  const openOrderPicker = () => {
    orderPickerState.query = '';
    orderPickerState.selected = new Set();
    if (orderPickerSearch) orderPickerSearch.value = '';
    renderOrderPickerModal(orderPickerState, commitOrderPickerProducts);
    orderPickerModal?.classList.remove('hidden');
    window.lucide?.createIcons();
    setTimeout(() => orderPickerSearch?.focus(), 40);
  };

  document.getElementById('btn-open-order-picker')?.addEventListener('click', openOrderPicker);
  document.getElementById('btn-close-order-picker')?.addEventListener('click', closeOrderPicker);
  document.getElementById('btn-cancel-order-picker')?.addEventListener('click', closeOrderPicker);
  orderPickerModal?.addEventListener('click', (e) => {
    if (e.target === orderPickerModal) closeOrderPicker();
  });
  orderPickerSearch?.addEventListener('input', (e) => {
    orderPickerState.query = e.target.value || '';
    renderOrderPickerModal(orderPickerState, commitOrderPickerProducts);
  });
  document.getElementById('btn-clear-order-picker-search')?.addEventListener('click', () => {
    orderPickerState.query = '';
    if (orderPickerSearch) {
      orderPickerSearch.value = '';
      orderPickerSearch.focus();
    }
    renderOrderPickerModal(orderPickerState, commitOrderPickerProducts);
  });
  document.getElementById('btn-order-picker-select-all')?.addEventListener('click', () => {
    for (const p of orderPickerState.visibleProducts || []) {
      orderPickerState.selected.add(p);
    }
    renderOrderPickerModal(orderPickerState, commitOrderPickerProducts);
  });
  document.getElementById('btn-order-picker-clear-sel')?.addEventListener('click', () => {
    orderPickerState.selected.clear();
    renderOrderPickerModal(orderPickerState, commitOrderPickerProducts);
  });
  document.getElementById('btn-order-picker-confirm')?.addEventListener('click', () => {
    commitOrderPickerProducts([...orderPickerState.selected]);
  });

  setEditMaterialHandler(name => openMaterialModal(name));
  setEditPartShapeHandler(patternId => openPartEditor(patternId));
  bindPartEditorEvents();

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const isDark = document.documentElement.classList.contains('dark');
    setTheme(isDark ? 'light' : 'dark');
  });

  document.getElementById('btn-open-material-modal').addEventListener('click', () => openMaterialModal());
  document.getElementById('btn-lib-add-material').addEventListener('click', () => openMaterialModal());
  document.getElementById('btn-materials-add')?.addEventListener('click', () => openMaterialModal());
  document.getElementById('btn-edit-roll-material').addEventListener('click', () => {
    const selected = document.getElementById('in-roll-material').value || state.activeFabric;
    if (!selected) return showToast('No fabric material selected');
    openMaterialModal(selected);
  });
  document.getElementById('btn-delete-roll-material')?.addEventListener('click', () => {
    const selected = document.getElementById('in-roll-material').value || state.activeFabric;
    if (!selected) return showToast('No fabric material selected');
    deleteMaterialByName(selected);
  });
  document.getElementById('btn-delete-material')?.addEventListener('click', () => {
    if (!editingMaterialName) return;
    if (!deleteMaterialConfirmPending) {
      deleteMaterialConfirmPending = true;
      const lbl = document.getElementById('btn-delete-material-label');
      if (lbl) lbl.textContent = 'Click to Confirm';
      return;
    }
    const target = editingMaterialName;
    closeMaterialModal();
    deleteMaterialByName(target);
  });
  document.getElementById('btn-edit-active-material').addEventListener('click', () => {
    const selected = document.getElementById('in-roll-material').value || state.activeFabric;
    if (!selected) return showToast('No fabric material selected');
    openMaterialModal(selected);
  });
  document.getElementById('in-roll-material').addEventListener('change', e => {
    const selected = e.target.value;
    if (!selected) return;
    applyMaterialToRollControls(selected);
    renderGroupPills();
    runAndRenderNesting();
    showToast(`Material changed to ${selected}`);
  });
  document.getElementById('btn-close-material-modal').addEventListener('click', closeMaterialModal);
  document.getElementById('btn-cancel-material').addEventListener('click', closeMaterialModal);

  document.getElementById('btn-open-product-modal').addEventListener('click', openProductModal);
  document.getElementById('btn-close-product-modal').addEventListener('click', closeProductModal);
  document.getElementById('btn-cancel-product').addEventListener('click', closeProductModal);

  document.getElementById('btn-save-product').addEventListener('click', () => {
    const code = document.getElementById('new-prod-code').value.trim();
    if (!code) return showToast('Please enter a product code');
    const category = document.getElementById('new-prod-category')?.value.trim() || '';
    const partName = document.getElementById('new-prod-part-name').value.trim() || '1_ Main Part';
    const w = Math.max(1, parseFloat(document.getElementById('new-prod-w').value) || 40);
    const h = Math.max(1, parseFloat(document.getElementById('new-prod-h').value) || 30);
    const fabric = document.getElementById('new-prod-fabric').value || state.materials[0].name;

    state.patterns.push({
      id: `${code}-1`, name: partName, product: code, fabric, widthCm: w, heightCm: h,
      qtyPerUnit: 1, orientation: 'horizontal', allow180: getMaterialObj(fabric).allow180 !== false,
      color: PALETTE[state.patterns.length % PALETTE.length], poly: [[0, 0], [1, 0], [1, 1], [0, 1]]
    });
    if (category) setProductCategory(code, category);
    if (!getOrderItem(code)) state.orderItems.push(createDefaultOrderItem(code));
    const catInp = document.getElementById('new-prod-category');
    if (catInp) catInp.value = '';
    saveState(); closeProductModal(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(category ? `Created product ${code} in "${category}"` : `Created product ${code}`);
  });

  document.getElementById('btn-save-material').addEventListener('click', () => {
    const name = document.getElementById('mat-name').value.trim();
    if (!name) return showToast('Please enter a fabric material name');
    if (name.length > 100) return showToast('Material name must be 100 characters or fewer');

    const defaultWidthCm = Math.max(80, Math.min(260, parseInt(document.getElementById('mat-width').value || '150', 10)));
    const metersPerKg = Math.max(0.05, Math.min(100, parseFloat(document.getElementById('mat-meters-per-kg').value || '3') || 3));
    const gsmInputVal = parseFloat(document.getElementById('mat-gsm')?.value || '0');
    const gsmStr = Number.isFinite(gsmInputVal) && gsmInputVal > 0
      ? String(Math.round(gsmInputVal))
      : String(Math.round(metersPerKgToGsm(metersPerKg, defaultWidthCm)));
    const costPerKg = Math.max(0, Math.min(50000, parseFloat(document.getElementById('mat-cost-kg').value || '180') || 0));
    const allow180 = document.getElementById('mat-allow180').checked;

    if (editingMaterialName !== null) {
      const duplicate = state.materials.some(
        m => m.name !== editingMaterialName && m.name.toLowerCase() === name.toLowerCase()
      );
      if (duplicate) return showToast('Another material with this name already exists');

      const originalName = editingMaterialName;
      let existing = state.materials.find(m => m.name === originalName);
      const prevAllow180 = existing ? existing.allow180 !== false : true;

      if (existing) {
        existing.name = name;
        existing.defaultWidthCm = defaultWidthCm;
        existing.metersPerKg = metersPerKg;
        existing.costPerKg = costPerKg;
        existing.allow180 = allow180;
        existing.specs = {
          composition: '', gsm: '', stretch: '', supplier: '', notes: '',
          ...(existing.specs && typeof existing.specs === 'object' ? existing.specs : {}),
          gsm: gsmStr
        };
      } else {
        state.materials.push({
          name, defaultWidthCm, metersPerKg, costPerKg, allow180,
          specs: { composition: '', gsm: gsmStr, stretch: '', supplier: '', notes: '' },
          colors: [], photoDataUrl: ''
        });
      }

      state.patterns.forEach(p => {
        if (p.fabric === originalName) {
          p.fabric = name;
          if (allow180 !== prevAllow180) {
            p.allow180 = allow180;
          }
        }
      });

      if (state.selectedMaterialName === originalName) {
        state.selectedMaterialName = name;
      }
      if (state.activeFabric === originalName || state.activeFabric === name) {
        applyMaterialToRollControls(name);
      }

      saveState();
      closeMaterialModal();
      renderMaterialsBar();
      renderGroupPills();
      renderPatternLibrary();
      if (state.activeTab === 'materials') renderMaterialsView(getMaterialsViewCallbacks());
      runAndRenderNesting();
      showToast(`Updated fabric material: ${name}`);
      return;
    }

    if (state.materials.some(m => m.name.toLowerCase() === name.toLowerCase())) return showToast('Material already exists');
    state.materials.push({
      name, defaultWidthCm, metersPerKg, costPerKg, allow180,
      specs: { composition: '', gsm: gsmStr, stretch: '', supplier: '', notes: '' },
      colors: [], photoDataUrl: ''
    });
    saveState();
    closeMaterialModal();
    renderMaterialsBar();
    renderGroupPills();
    renderPatternLibrary();
    if (state.activeTab === 'materials') renderMaterialsView(getMaterialsViewCallbacks());
    showToast(`Added fabric material: ${name}`);
  });

  // Bidirectional GSM <-> Meters/kg sync inside Material Modal
  document.getElementById('mat-meters-per-kg')?.addEventListener('input', e => {
    const mpk = parseFloat(e.target.value);
    const w = parseFloat(document.getElementById('mat-width')?.value || '150') || 150;
    const gsmEl = document.getElementById('mat-gsm');
    if (Number.isFinite(mpk) && mpk > 0 && gsmEl) {
      gsmEl.value = String(Math.round(metersPerKgToGsm(mpk, w)));
    }
  });
  document.getElementById('mat-gsm')?.addEventListener('input', e => {
    const g = parseFloat(e.target.value);
    const w = parseFloat(document.getElementById('mat-width')?.value || '150') || 150;
    const mpkEl = document.getElementById('mat-meters-per-kg');
    if (Number.isFinite(g) && g > 0 && mpkEl) {
      mpkEl.value = Number(gsmToMetersPerKg(g, w).toFixed(2));
    }
  });
  document.getElementById('mat-width')?.addEventListener('input', e => {
    const w = parseFloat(e.target.value);
    const g = parseFloat(document.getElementById('mat-gsm')?.value || '0');
    const mpkEl = document.getElementById('mat-meters-per-kg');
    if (Number.isFinite(w) && w > 0 && Number.isFinite(g) && g > 0 && mpkEl) {
      mpkEl.value = Number(gsmToMetersPerKg(g, w).toFixed(2));
    }
  });

  document.getElementById('in-roll-width').addEventListener('input', e => {
    state.rollWidthCm = parseInt(e.target.value, 10);
    if (Number.isFinite(state.gsm) && state.gsm > 0) {
      const nextMpk = Number(gsmToMetersPerKg(state.gsm, state.rollWidthCm).toFixed(2));
      if (nextMpk > 0) {
        state.metersPerKg = nextMpk;
        const mpkEl = document.getElementById('in-meters-per-kg');
        if (mpkEl) mpkEl.value = String(nextMpk);
      }
    }
    syncRollLabels();
    runAndRenderNesting();
  });
  document.getElementById('in-selvage').addEventListener('change', e => { state.selvageCm = Math.max(0, parseFloat(e.target.value) || 0); syncRollLabels(); runAndRenderNesting(); });
  document.getElementById('in-spacing').addEventListener('change', e => { state.spacingCm = Math.max(0, parseFloat(e.target.value) || 0); runAndRenderNesting(); });
  document.getElementById('in-meters-per-kg')?.addEventListener('input', e => {
    const mpk = parseFloat(e.target.value);
    if (!Number.isFinite(mpk) || mpk <= 0) return;
    state.metersPerKg = Math.max(0.05, mpk);
    state.gsm = Math.round(metersPerKgToGsm(state.metersPerKg, state.rollWidthCm));
    const gsmEl = document.getElementById('in-gsm');
    if (gsmEl) gsmEl.value = String(state.gsm);
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge);
    } else {
      runAndRenderNesting();
    }
    saveUiSession();
  });
  document.getElementById('in-gsm')?.addEventListener('input', e => {
    const g = parseFloat(e.target.value);
    if (!Number.isFinite(g) || g <= 0) return;
    state.gsm = Math.round(g);
    const derivedMpk = Number(gsmToMetersPerKg(state.gsm, state.rollWidthCm).toFixed(2));
    if (derivedMpk > 0) {
      state.metersPerKg = derivedMpk;
      const mpkEl = document.getElementById('in-meters-per-kg');
      if (mpkEl) mpkEl.value = String(derivedMpk);
    }
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge);
    } else {
      runAndRenderNesting();
    }
    saveUiSession();
  });
  document.getElementById('in-cost-kg')?.addEventListener('input', e => {
    state.costPerKg = Math.max(0, parseFloat(e.target.value) || 0);
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge);
    } else {
      runAndRenderNesting();
    }
    saveUiSession();
  });
  document.getElementById('sel-order-fabric-filter')?.addEventListener('change', (e) => {
    state.orderFabricFilter = e.target.value || '';
    if (state.orderFabricFilter && state.layoutMode === 'fabric') {
      applyMaterialToRollControls(state.orderFabricFilter);
      renderGroupPills();
      runAndRenderNesting();
    }
    renderOrderInputs();
    saveUiSession();
  });

  document.getElementById('chk-true-poly').addEventListener('change', e => { state.truePoly = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-allow-180').addEventListener('change', e => { state.allow180Global = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-allow-90')?.addEventListener('change', e => { state.allow90Global = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-allow-mirror')?.addEventListener('change', e => { state.allowMirrorGlobal = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-group-product')?.addEventListener('change', e => { state.groupByProduct = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-large-edges')?.addEventListener('change', e => { state.largePartsAtEdges = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-rect-snap')?.addEventListener('change', e => { state.rectSnap = e.target.checked; runAndRenderNesting(); });

  function syncGridToggleBtn() {
    const btn = document.getElementById('btn-toggle-grid');
    if (!btn) return;
    const active = Boolean(state.showRulerGrid);
    btn.classList.toggle('bg-blue-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-blue-600', active);
    btn.classList.toggle('hover:bg-blue-700', active);
    btn.classList.toggle('bg-white', !active);
    btn.classList.toggle('text-slate-700', !active);
    btn.classList.toggle('border-slate-300', !active);
    btn.classList.toggle('hover:bg-slate-50', !active);
  }

  document.getElementById('btn-toggle-grid')?.addEventListener('click', () => {
    state.showRulerGrid = !state.showRulerGrid;
    syncGridToggleBtn();
    saveUiSession();
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge, { keepManualHistory: true });
    } else {
      runAndRenderNesting();
    }
    showToast(state.showRulerGrid ? 'Ruler Grid & Column Safety Margins ON' : 'Ruler Grid OFF');
  });

  document.getElementById('chk-hand-tracing')?.addEventListener('change', e => {
    const on = e.target.checked;
    state.handTracingMode = on;
    const selvEl = document.getElementById('in-selvage');
    const gapEl = document.getElementById('in-spacing');
    if (on) {
      state.preHandTraceSelvage = state.selvageCm;
      state.preHandTraceSpacing = state.spacingCm;
      if (state.selvageCm < 2.0) state.selvageCm = 2.0;
      if (state.spacingCm < 0.8) state.spacingCm = 0.8;
      state.showRulerGrid = true;
    } else {
      if (Number.isFinite(state.preHandTraceSelvage)) state.selvageCm = state.preHandTraceSelvage;
      if (Number.isFinite(state.preHandTraceSpacing)) state.spacingCm = state.preHandTraceSpacing;
      state.preHandTraceSelvage = null;
      state.preHandTraceSpacing = null;
    }
    if (selvEl) selvEl.value = String(state.selvageCm);
    if (gapEl) gapEl.value = String(state.spacingCm);
    syncRollLabels();
    syncGridToggleBtn();
    saveUiSession();
    runAndRenderNesting();
    showToast(
      on
        ? `Hand-Tracing Mode ON (Selvage ${state.selvageCm} cm · Gap ${state.spacingCm} cm · Ruler Grid ON)`
        : `Hand-Tracing Mode OFF (Selvage ${state.selvageCm} cm · Gap ${state.spacingCm} cm)`
    );
  });

  document.getElementById('sel-nest-engine')?.addEventListener('change', e => {
    const val = e.target.value;
    if (['sparrow-fast', 'sparrow-max', 'browser'].includes(val)) {
      state.nestEngineMode = val;
      saveUiSession();
    }
  });

  document.getElementById('btn-stop-nest')?.addEventListener('click', () => {
    nestStopRequested = true;
    if (activeServerNestJobId) {
      const jid = activeServerNestJobId;
      apiFetch(`/api/nest/jobs/${encodeURIComponent(jid)}`, { method: 'DELETE' }).catch(() => {});
    }
  });

  async function submitAndPollSparrowJob({ groupKey, truePoly, allow180Global, allow90Global, timeLimitSec, parallelRuns = 1, onTick }) {
    const createResp = await apiFetch('/api/nest/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: state.layoutMode,
        groupKey,
        rollWidthCm: state.rollWidthCm,
        selvageCm: state.selvageCm,
        spacingCm: state.spacingCm,
        truePoly: Boolean(truePoly),
        allow180Global: Boolean(allow180Global),
        allow90Global: Boolean(allow90Global),
        allowMirrorGlobal: Boolean(state.allowMirrorGlobal),
        rectSnap: Boolean(state.rectSnap),
        engine: 'sparrow',
        timeLimitSec,
        parallelRuns,
        patterns: state.patterns,
        orderItems: state.orderItems,
      }),
    });
    if (!createResp.ok) {
      const errData = await createResp.json().catch(() => ({}));
      throw new Error(errData.detail || `Server nesting failed (${createResp.status})`);
    }
    const created = await createResp.json();
    activeServerNestJobId = created.jobId;

    if (nestStopRequested && activeServerNestJobId) {
      await apiFetch(`/api/nest/jobs/${encodeURIComponent(activeServerNestJobId)}`, { method: 'DELETE' }).catch(() => {});
    }

    try {
      while (true) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const pollResp = await apiFetch(`/api/nest/jobs/${encodeURIComponent(activeServerNestJobId)}`);
        if (!pollResp.ok) {
          throw new Error(`Failed to poll nesting job (${pollResp.status})`);
        }
        const job = await pollResp.json();
        const elapsed = Math.max(0, Math.round(Number(job.elapsedSec || 0)));
        const pct = Math.max(0, Math.min(100, Number(job.progressPct || 0)));
        if (onTick) onTick(elapsed, pct);

        if (job.status === 'completed' && job.result) {
          return { result: job.result, cancelled: false };
        }
        if (job.status === 'cancelled') {
          if (job.result && Array.isArray(job.result.placed) && job.result.placed.length > 0) {
            return { result: job.result, cancelled: true };
          }
          return { result: null, cancelled: true };
        }
        if (job.status === 'failed') {
          throw new Error(job.error || 'Server nesting job failed');
        }
      }
    } finally {
      activeServerNestJobId = null;
    }
  }

  async function runServerSparrowNest(timeLimitSec, badgeLabel) {
    if (nestRunning) return state.lastResult;
    nestRunning = true;
    nestStopRequested = false;
    activeServerNestJobId = null;

    const bar = document.getElementById('nest-progress-bar');
    const txt = document.getElementById('nest-progress-text');
    const fill = document.getElementById('nest-progress-fill');
    const runBtn = document.getElementById('btn-run-nest');
    const aiBtn = document.getElementById('btn-ai-advise');

    if (runBtn) runBtn.disabled = true;
    if (aiBtn) aiBtn.disabled = true;
    bar?.classList.remove('hidden');
    if (fill) fill.style.width = '5%';
    if (txt) txt.textContent = `Sparrow continuous nesting… 0s / ${timeLimitSec}s`;

    const groupKey = state.layoutMode === 'product' ? state.activeProduct : state.activeFabric;
    try {
      const { result, cancelled } = await submitAndPollSparrowJob({
        groupKey,
        truePoly: Boolean(state.truePoly),
        allow180Global: Boolean(state.allow180Global),
        allow90Global: Boolean(state.allow90Global),
        timeLimitSec,
        parallelRuns: 1,
        onTick: (elapsed, pct) => {
          if (fill) fill.style.width = `${Math.max(5, pct)}%`;
          if (txt) txt.textContent = `Sparrow continuous nesting… ${elapsed}s / ${timeLimitSec}s`;
        },
      });
      if (result) {
        const finalBadge = cancelled
          ? `${badgeLabel || 'Sparrow'} · Stopped`
          : (result.engine || badgeLabel || 'Sparrow (jagua-rs Continuous)');
        renderNestingResult(result, finalBadge);
        return result;
      }
      if (cancelled) showToast('Server nesting cancelled');
      return state.lastResult;
    } finally {
      nestRunning = false;
      nestStopRequested = false;
      activeServerNestJobId = null;
      bar?.classList.add('hidden');
      if (runBtn) runBtn.disabled = false;
      if (aiBtn) aiBtn.disabled = false;
    }
  }

  async function runAutoBestMaxNest() {
    if (nestRunning) return state.lastResult;
    nestRunning = true;
    nestStopRequested = false;
    activeServerNestJobId = null;

    const bar = document.getElementById('nest-progress-bar');
    const txt = document.getElementById('nest-progress-text');
    const fill = document.getElementById('nest-progress-fill');
    const runBtn = document.getElementById('btn-run-nest');
    const aiBtn = document.getElementById('btn-ai-advise');

    if (runBtn) runBtn.disabled = true;
    if (aiBtn) aiBtn.disabled = true;
    bar?.classList.remove('hidden');
    if (fill) fill.style.width = '4%';

    const groupKey = state.layoutMode === 'product' ? state.activeProduct : state.activeFabric;
    // Auto-optimize safe cutting rules while strictly keeping Allow 90° Rotation as user set it
    const effectiveTruePoly = true;
    const activeMat = state.layoutMode === 'fabric' ? getMaterialObj(groupKey) : null;
    const effectiveAllow180 = activeMat ? activeMat.allow180 !== false : true;
    const effectiveAllow90 = Boolean(state.allow90Global);

    const isBetterNest = (cand, best) => {
      if (!cand || !Array.isArray(cand.placed) || cand.placed.length === 0) return false;
      if (!best || !Array.isArray(best.placed) || best.placed.length === 0) return true;
      if (cand.placed.length !== best.placed.length) return cand.placed.length > best.placed.length;
      return cand.markerLengthCm < best.markerLengthCm - 0.05;
    };

    let bestResult = null;
    let bestBadge = 'Auto-Best Max';

    try {
      // Phase 1: Instant 4-combo Browser LNS sweep across Group-by-Product × Large-at-Edges
      const lnsCombos = [
        { groupByProduct: false, largePartsAtEdges: false, label: 'LNS Free Pack' },
        { groupByProduct: true, largePartsAtEdges: false, label: 'LNS Grouped' },
        { groupByProduct: false, largePartsAtEdges: true, label: 'LNS Large at Edges' },
        { groupByProduct: true, largePartsAtEdges: true, label: 'LNS Grouped + Edges' },
      ];
      for (let i = 0; i < lnsCombos.length; i++) {
        if (nestStopRequested) break;
        const c = lnsCombos[i];
        if (fill) fill.style.width = `${Math.round(((i + 1) / lnsCombos.length) * 12)}%`;
        if (txt) {
          txt.textContent = `Auto-Best Max · Testing cutting rule ${i + 1}/${lnsCombos.length} (${c.label})…`;
        }
        await new Promise(resolve => setTimeout(resolve, 15));
        const res = nestBatch(
          state.layoutMode,
          groupKey,
          state.rollWidthCm,
          state.selvageCm,
          state.spacingCm,
          effectiveTruePoly,
          effectiveAllow180,
          {
            quality: 'standard',
            allow90Global: effectiveAllow90,
            allowMirrorGlobal: Boolean(state.allowMirrorGlobal),
            groupByProduct: c.groupByProduct,
            largePartsAtEdges: c.largePartsAtEdges,
            rectSnap: Boolean(state.rectSnap),
          }
        );
        if (isBetterNest(res, bestResult)) {
          bestResult = res;
          bestBadge = `Auto-Best Max · ${c.label}`;
          renderNestingResult(bestResult, bestBadge);
        }
      }

      // Phase 2: Parallel Multi-Seed Server Sparrow (3 concurrent 45s workers across CPU cores)
      if (!nestStopRequested) {
        const totalSec = 45;
        const parallelWorkers = 3;
        try {
          const { result } = await submitAndPollSparrowJob({
            groupKey,
            truePoly: effectiveTruePoly,
            allow180Global: effectiveAllow180,
            allow90Global: effectiveAllow90,
            timeLimitSec: totalSec,
            parallelRuns: parallelWorkers,
            onTick: (elapsed, pct) => {
              const overallPct = Math.min(99, Math.round(12 + (pct / 100) * 88));
              if (fill) fill.style.width = `${overallPct}%`;
              const bestInfo = bestResult
                ? ` · Baseline: ${(bestResult.markerLengthCm / 100).toFixed(2)} m (${bestResult.utilization.toFixed(1)}%)`
                : '';
              if (txt) {
                const timeLabel = elapsed > totalSec
                  ? `Finalizing (${elapsed}s)`
                  : `${elapsed}s/${totalSec}s`;
                txt.textContent = `Auto-Best Max · Sparrow Parallel (${parallelWorkers}×${totalSec}s) · ${timeLabel}${bestInfo}`;
              }
            },
          });
          if (result && isBetterNest(result, bestResult)) {
            bestResult = result;
            bestBadge = result.engine || `Auto-Best Max · Sparrow Parallel (${parallelWorkers}×${totalSec}s)`;
            renderNestingResult(bestResult, bestBadge);
          }
        } catch (err) {
          if (!bestResult) throw err;
        }
      }

      if (bestResult) {
        const finalBadge = nestStopRequested ? `${bestBadge} · Stopped` : bestBadge;
        bestResult._winnerBadge = finalBadge;
        renderNestingResult(bestResult, finalBadge);
        return bestResult;
      }
      return state.lastResult;
    } finally {
      nestRunning = false;
      nestStopRequested = false;
      activeServerNestJobId = null;
      bar?.classList.add('hidden');
      if (runBtn) runBtn.disabled = false;
      if (aiBtn) aiBtn.disabled = false;
    }
  }

  async function runLiveOptimalNest({ customOrderings = [], lnsIterations = 110, badgeLabel = 'AccuNest LNS · Optimal' } = {}) {
    if (nestRunning) return state.lastResult;
    nestRunning = true;
    nestStopRequested = false;

    const bar = document.getElementById('nest-progress-bar');
    const txt = document.getElementById('nest-progress-text');
    const fill = document.getElementById('nest-progress-fill');
    const runBtn = document.getElementById('btn-run-nest');
    const aiBtn = document.getElementById('btn-ai-advise');

    if (runBtn) runBtn.disabled = true;
    if (aiBtn) aiBtn.disabled = true;
    bar?.classList.remove('hidden');
    if (fill) fill.style.width = '4%';

    const groupKey = state.layoutMode === 'product' ? state.activeProduct : state.activeFabric;
    try {
      const finalRes = await nestBatchAsync(
        state.layoutMode,
        groupKey,
        state.rollWidthCm,
        state.selvageCm,
        state.spacingCm,
        state.truePoly,
        state.allow180Global,
        {
          allow90Global: state.allow90Global,
          groupByProduct: state.groupByProduct,
          largePartsAtEdges: state.largePartsAtEdges,
          rectSnap: Boolean(state.rectSnap),
          customOrderings,
          lnsIterations,
          shouldStop: () => nestStopRequested,
          onProgress: (bestRes, step, total, improved) => {
            const pct = Math.max(5, Math.min(100, Math.round((step / Math.max(1, total)) * 100)));
            if (fill) fill.style.width = `${pct}%`;
            if (txt) {
              txt.textContent = `جاري التعشيق الفائق (${step}/${total}) · أفضل طول: ${(bestRes.markerLengthCm / 100).toFixed(2)} م · الاستفادة ${bestRes.utilization.toFixed(1)}% · الهالك ${bestRes.waste.toFixed(1)}%`;
            }
            if (improved) {
              renderNestingResult(bestRes, badgeLabel);
            }
          }
        }
      );
      renderNestingResult(finalRes, badgeLabel);
      return finalRes;
    } finally {
      nestRunning = false;
      nestStopRequested = false;
      bar?.classList.add('hidden');
      if (runBtn) runBtn.disabled = false;
      if (aiBtn) aiBtn.disabled = false;
    }
  }

  document.getElementById('btn-run-nest').addEventListener('click', async () => {
    const prevLen = state.lastResult?.markerLengthCm || 0;
    renderGroupPills();
    const useSparrow =
      state.sparrowEnabled &&
      (state.nestEngineMode === 'sparrow-fast' || state.nestEngineMode === 'sparrow-max');

    if (useSparrow) {
      try {
        const res = state.nestEngineMode === 'sparrow-max'
          ? await runAutoBestMaxNest()
          : await runServerSparrowNest(12, 'Sparrow High-Density (12s)');
        if (!res) return;
        const engName = res._winnerBadge || res.engine || 'Sparrow (jagua-rs Continuous)';
        const savedCm = prevLen > 0 ? prevLen - res.markerLengthCm : 0;
        if (savedCm >= 0.4) {
          showToast(`${engName}: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util (saved ${savedCm.toFixed(1)} cm/layer!)`);
        } else {
          showToast(`${engName}: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util`);
        }
      } catch (err) {
        showToast(err?.message || 'Server nesting failed');
      }
      return;
    }

    const res = await runLiveOptimalNest({ lnsIterations: 110, badgeLabel: 'AccuNest LNS · Optimal' });
    const savedCm = prevLen > 0 ? prevLen - res.markerLengthCm : 0;
    if (savedCm >= 0.4) {
      showToast(`Optimal Nesting: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util (saved ${savedCm.toFixed(1)} cm/layer!)`);
    } else {
      showToast(`Optimal Nesting: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util`);
    }
  });

  document.getElementById('btn-export-svg').addEventListener('click', () => exportSVG(showToast));
  document.getElementById('btn-export-dxf').addEventListener('click', () => exportDXF(showToast));
  document.getElementById('btn-export-csv').addEventListener('click', () => exportCSV(showToast));
  document.getElementById('btn-print').addEventListener('click', () => {
    const activeSaved = getActiveSavedNest();
    if (activeSaved) {
      const liveSnapshot = serializeNestResultSnapshot(state.lastResult) || activeSaved.result;
      printSavedNestSheet({ ...activeSaved, result: liveSnapshot }, showToast);
      return;
    }
    window.print();
  });

  document.getElementById('btn-open-digitizer').addEventListener('click', () => { renderMaterialsBar(); document.getElementById('digitizer-panel').classList.remove('hidden'); });
  document.getElementById('btn-close-digitizer').addEventListener('click', () => document.getElementById('digitizer-panel').classList.add('hidden'));
  document.getElementById('dig-file').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      lastDigitizerDataUrl = ev.target.result;
      const img = new Image();
      img.onload = () => { document.getElementById('dig-placeholder').classList.add('hidden'); setDigitizerImage(img); };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
  document.getElementById('dig-thresh').addEventListener('input', processDigitizerPhoto);

  document.getElementById('btn-save-pattern').addEventListener('click', () => {
    const name = document.getElementById('dig-name').value.trim() || `Part_${state.patterns.length + 1}`;
    const prod = document.getElementById('dig-prod').value.trim() || 'CUSTOM';
    const fabric = document.getElementById('dig-fabric').value || state.materials[0].name;
    const w = Math.max(1, parseFloat(document.getElementById('dig-w').value) || 30);
    const h = Math.max(1, parseFloat(document.getElementById('dig-h').value) || 30);
    const qty = Math.max(1, parseInt(document.getElementById('dig-qty').value, 10) || 1);
    const orient = document.getElementById('dig-orient').value;
    const allow180 = document.getElementById('dig-allow180').checked;

    const newId = `${prod}-${state.patterns.length + 1}`;
    state.patterns.push({
      id: newId, name, product: prod, fabric, widthCm: w, heightCm: h,
      qtyPerUnit: qty, orientation: orient, allow180, color: PALETTE[state.patterns.length % PALETTE.length], poly: state.digitizerPoly
    });
    if (lastDigitizerDataUrl) {
      const threshVal = parseInt(document.getElementById('dig-thresh')?.value || '155', 10);
      savePartSource(makePartSourceKey(prod, newId), {
        dataUrl: lastDigitizerDataUrl,
        settings: { brightness: threshVal, saturation: 26, morphPasses: 3, smoothPasses: 3, minAreaPct: 0.8 }
      });
    }
    if (!getOrderItem(prod)) state.orderItems.push({ product: prod, targetUnits: 60, setsPerLayer: 3, layerMode: 'auto', manualLayers: 20 });
    saveState();
    document.getElementById('digitizer-panel').classList.add('hidden');
    renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(`Saved ${name} under ${prod}`);
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    downloadBlob(JSON.stringify({ materials: state.materials, patterns: state.patterns, orderItems: state.orderItems }, null, 2), 'pattern_library_backup.json', 'application/json');
    showToast('Library & materials backed up to JSON');
  });

  document.getElementById('in-import-patterncut')?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const parsed = JSON.parse(ev.target.result);
        const appendEl = document.getElementById('chk-import-append');
        const append = appendEl ? Boolean(appendEl.checked) : true;
        if (!importPatternCutProduct(parsed, { append })) {
          showToast('Invalid PatternCut JSON (expected { id, name, parts: [...] })');
        }
      } catch (_) {
        showToast('Invalid PatternCut JSON file');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('in-import-json').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (Array.isArray(parsed.patterns)) {
          state.patterns = parsed.patterns;
          if (Array.isArray(parsed.materials) && parsed.materials.length > 0) state.materials = parsed.materials;
          if (Array.isArray(parsed.orderItems)) state.orderItems = parsed.orderItems;
          if (state.materials.length > 0 && !state.materials.some(m => m.name === state.activeFabric)) {
            applyMaterialToRollControls(state.materials[0].name);
          }
          saveState(); renderMaterialsBar(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
          showToast('Library imported successfully');
        } else if (importPatternCutProduct(parsed, { append: document.getElementById('chk-import-append')?.checked !== false })) {
          // Handled PatternCut product JSON cleanly if uploaded here too
        } else {
          showToast('Unrecognized JSON format');
        }
      } catch (_) {
        showToast('Invalid JSON file');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  });

  // Products Library Search & Pinned Filter
  document.getElementById('in-library-search')?.addEventListener('input', (e) => {
    state.librarySearchQuery = e.target.value || '';
    renderPatternLibrary();
  });
  document.getElementById('btn-clear-library-search')?.addEventListener('click', () => {
    state.librarySearchQuery = '';
    const inp = document.getElementById('in-library-search');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
    renderPatternLibrary();
  });
  document.getElementById('btn-library-pinned-only')?.addEventListener('click', () => {
    state.libraryPinnedOnly = !state.libraryPinnedOnly;
    renderPatternLibrary();
  });
  document.getElementById('btn-library-group-cat')?.addEventListener('click', () => {
    state.libraryGroupByCategory = !state.libraryGroupByCategory;
    if (state.libraryGroupByCategory) state.libraryCategoryFilter = '';
    saveUiSession();
    renderPatternLibrary();
  });

  // Manage Categories Modal
  const openCategoryModal = () => {
    renderCategoryManagerModal();
    document.getElementById('category-modal')?.classList.remove('hidden');
    window.lucide?.createIcons();
    setTimeout(() => document.getElementById('in-new-category-name')?.focus(), 40);
  };
  const closeCategoryModal = () => {
    document.getElementById('category-modal')?.classList.add('hidden');
  };
  const submitNewCategory = () => {
    const inp = document.getElementById('in-new-category-name');
    const name = inp?.value.trim() || '';
    if (!name) return showToast('Enter a category name first');
    const added = addCustomCategory(name);
    if (inp) inp.value = '';
    if (added) {
      saveState();
      renderPatternLibrary();
      renderCategoryManagerModal();
      showToast(`Added category "${name}"`);
    } else {
      showToast(`Category "${name}" already exists`);
    }
  };
  document.getElementById('btn-manage-categories')?.addEventListener('click', openCategoryModal);
  document.getElementById('btn-close-category-modal')?.addEventListener('click', closeCategoryModal);
  document.getElementById('btn-done-category-modal')?.addEventListener('click', closeCategoryModal);
  document.getElementById('category-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeCategoryModal();
  });
  document.getElementById('btn-add-category')?.addEventListener('click', submitNewCategory);
  document.getElementById('in-new-category-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitNewCategory();
    }
  });

  document.getElementById('btn-reset-defaults').addEventListener('click', () => {
    state.materials = structuredClone(defaults.materials);
    state.patterns = structuredClone(defaults.patterns);
    state.orderItems = structuredClone(defaults.orderItems);
    state.productCovers = structuredClone(defaults.productCovers || {});
    state.pinnedProducts = structuredClone(defaults.pinnedProducts || []);
    state.productCategories = structuredClone(defaults.productCategories || {});
    state.customCategories = structuredClone(defaults.customCategories || []);
    state.selectedLibraryProduct = null;
    state.activeProduct = state.orderItems[0]?.product || state.patterns[0]?.product || '';
    if (state.materials.length > 0) applyMaterialToRollControls(state.materials[0].name);
    saveState(); renderMaterialsBar(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast('Restored workspace to last loaded state');
  });

  document.getElementById('btn-run-optimizer').addEventListener('click', () => runRollWidthOptimizer(switchTab));
  document.getElementById('opt-fabric-select').addEventListener('change', (e) => {
    state.optFabricSelect = e.target.value;
    saveUiSession();
    runRollWidthOptimizer(switchTab);
  });

  // ==================== AI & PYTHON BACKEND FEATURES ====================
  document.getElementById('btn-ai-order')?.addEventListener('click', async () => {
    const text = document.getElementById('in-ai-order').value.trim();
    if (!text) return showToast('Enter an order in Arabic or English first');
    if (!state.apiAvailable) return showToast('Start the Python Docker backend to use AI features');
    showToast('AI parsing order...');
    try {
      const resp = await apiFetch('/api/ai/parse-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      const data = await resp.json();
      if (!resp.ok) return showToast(data.detail || 'AI order parse failed');
      if (Array.isArray(data.orderItems) && data.orderItems.length > 0) {
        state.orderItems = data.orderItems;
        saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
        showToast(data.summary || 'Order updated by AI');
      }
    } catch (_) { showToast('Could not reach AI backend'); }
  });

  function captureAiSnapshot(res) {
    const totalMeters = res.totalRollLengthCm / 100;
    const pairFlags = {};
    state.patterns.forEach(p => {
      pairFlags[p.id] = { allow180: Boolean(p.allow180), pairOpposite: Boolean(p.pairOpposite) };
    });
    const baseWc = calculateWeightCost({
      markerLengthCm: res.markerLengthCm,
      layers: res.layers,
      metersPerKg: state.metersPerKg,
      costPerKg: state.costPerKg,
      unitsCut: res.unitsCut
    });
    return {
      rollWidthCm: state.rollWidthCm,
      selvageCm: state.selvageCm,
      spacingCm: state.spacingCm,
      truePoly: state.truePoly,
      allow180Global: state.allow180Global,
      allow90Global: state.allow90Global,
      groupByProduct: state.groupByProduct,
      largePartsAtEdges: state.largePartsAtEdges,
      orderItems: structuredClone(state.orderItems),
      pairFlags,
      prevResult: res,
      baseline: {
        waste: res.waste,
        utilization: res.utilization,
        totalMeters,
        markerMeters: res.markerLengthCm / 100,
        layers: res.layers,
        layerWeightKg: Number(baseWc.layerWeightKg.toFixed(2)),
        totalWeightKg: Number(baseWc.totalWeightKg.toFixed(2)),
        costEgp: Math.round(baseWc.totalCostEgp)
      }
    };
  }

  function syncAiControlModeUI() {
    const isFull = state.aiControlMode === 'full';
    const btnCtrl = document.getElementById('btn-ai-mode-controlled');
    const btnFull = document.getElementById('btn-ai-mode-full');
    if (btnCtrl) {
      btnCtrl.classList.toggle('bg-indigo-600', !isFull);
      btnCtrl.classList.toggle('text-white', !isFull);
      btnCtrl.classList.toggle('text-indigo-700', isFull);
      btnCtrl.classList.toggle('hover:bg-indigo-100', isFull);
    }
    if (btnFull) {
      btnFull.classList.toggle('bg-amber-600', isFull);
      btnFull.classList.toggle('text-white', isFull);
      btnFull.classList.toggle('text-indigo-700', !isFull);
      btnFull.classList.toggle('hover:bg-indigo-100', !isFull);
    }
  }

  try {
    const savedAiMode = localStorage.getItem('nestor_ai_control_mode');
    if (savedAiMode === 'full' || savedAiMode === 'controlled') {
      state.aiControlMode = savedAiMode;
    }
  } catch (_) { }
  syncAiControlModeUI();

  document.querySelectorAll('[data-ai-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.aiMode === 'full' ? 'full' : 'controlled';
      state.aiControlMode = nextMode;
      try { localStorage.setItem('nestor_ai_control_mode', nextMode); } catch (_) { }
      saveUiSession();
      syncAiControlModeUI();
      showToast(
        nextMode === 'full'
          ? 'AI Mode: Full Control (controls all roll, order & nesting options — 90° Rotation stays locked)'
          : 'AI Mode: Controlled (controls nesting options only — Roll Width, Sets/Lay, Selvage, Blade Gap & 90° Rotation stay locked)'
      );
    });
  });

  function simulateEdits(edits, mode, groupKey) {
    const isFull = state.aiControlMode === 'full';
    const savedOrders = state.orderItems;
    const tempOrders = structuredClone(savedOrders);

    if (isFull && Array.isArray(edits.orderUpdates)) {
      for (const upd of edits.orderUpdates) {
        const item = tempOrders.find(o => o.product === upd.product);
        if (item && Number.isFinite(Number(upd.setsPerLayer))) {
          item.setsPerLayer = Math.max(1, Math.round(Number(upd.setsPerLayer)));
        }
      }
    }

    const wCm = isFull
      ? Math.max(80, Math.min(260, Math.round(Number(edits.rollWidthCm ?? state.rollWidthCm))))
      : state.rollWidthCm;
    const selvCm = isFull && Number.isFinite(Number(edits.selvageCm))
      ? Math.max(0.5, Math.min(10, Number(edits.selvageCm)))
      : state.selvageCm;
    const gapCm = isFull && Number.isFinite(Number(edits.spacingCm))
      ? Math.max(0, Math.min(3, Number(edits.spacingCm)))
      : state.spacingCm;
    const truePoly = typeof edits.truePoly === 'boolean' ? edits.truePoly : state.truePoly;
    const allow180 = typeof edits.allow180Global === 'boolean' ? edits.allow180Global : state.allow180Global;
    const groupByProduct = typeof edits.groupByProduct === 'boolean' ? edits.groupByProduct : state.groupByProduct;
    const largePartsAtEdges = typeof edits.largePartsAtEdges === 'boolean' ? edits.largePartsAtEdges : state.largePartsAtEdges;

    let sim;
    try {
      state.orderItems = tempOrders;
      // Allow 90° Rotation is ALWAYS preserved in both Controlled and Full Control modes
      sim = nestBatch(mode, groupKey, wCm, selvCm, gapCm, truePoly, allow180, {
        quality: 'fast',
        allow90Global: state.allow90Global,
        groupByProduct,
        largePartsAtEdges
      });
    } finally {
      state.orderItems = savedOrders;
    }

    const totalMeters = sim.totalRollLengthCm / 100;
    const simWc = calculateWeightCost({
      markerLengthCm: sim.markerLengthCm,
      layers: sim.layers,
      metersPerKg: state.metersPerKg,
      costPerKg: state.costPerKg,
      unitsCut: sim.unitsCut
    });
    return {
      placedCount: sim.placed.length,
      unfitCount: sim.unfitCount,
      wastePct: Number(sim.waste.toFixed(2)),
      utilizationPct: Number(sim.utilization.toFixed(2)),
      totalMeters: Number(totalMeters.toFixed(2)),
      markerMeters: Number((sim.markerLengthCm / 100).toFixed(2)),
      layers: sim.layers,
      layerWeightKg: Number(simWc.layerWeightKg.toFixed(2)),
      totalWeightKg: Number(simWc.totalWeightKg.toFixed(2)),
      costEgp: Math.round(simWc.totalCostEgp),
      edits: isFull
        ? {
          rollWidthCm: wCm,
          selvageCm: selvCm,
          spacingCm: gapCm,
          truePoly,
          allow180Global: allow180,
          groupByProduct,
          largePartsAtEdges,
          orderUpdates: edits.orderUpdates || []
        }
        : {
          truePoly,
          allow180Global: allow180,
          groupByProduct,
          largePartsAtEdges
        }
    };
  }

  function generateVerifiedCandidates(res) {
    const isFull = state.aiControlMode === 'full';
    const mode = res.mode;
    const groupKey = res.groupKey;
    const baseWaste = res.waste;
    const baseWc = calculateWeightCost({
      markerLengthCm: res.markerLengthCm,
      layers: res.layers,
      metersPerKg: state.metersPerKg,
      costPerKg: state.costPerKg,
      unitsCut: res.unitsCut
    });
    const baseCost = Math.round(baseWc.totalCostEgp);

    const involvedProds = [...new Set(res.placed.map(it => it.pattern.product))];
    const hasDirectionalNap = res.placed.some(it => {
      const fab = String(it.pattern.fabric || '').toLowerCase();
      return !it.pattern.allow180 || fab.includes('velvet') || fab.includes('قطيفة');
    });
    const bestAllow180 = hasDirectionalNap ? state.allow180Global : true;

    const trials = [];
    const seenKeys = new Set();
    const tryAdd = (labelAr, edits) => {
      const key = JSON.stringify(edits);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      const out = simulateEdits(edits, mode, groupKey);
      if (out.placedCount === 0 || out.unfitCount > res.unfitCount) return;
      const wasteSaved = Number((baseWaste - out.wastePct).toFixed(2));
      const costSaved = baseCost - out.costEgp;
      if (wasteSaved >= 0.1 || costSaved >= 5) {
        trials.push({ labelAr, wasteSaved, costSaved, ...out });
      }
    };

    // Stacking option combinations (available in BOTH Controlled & Full Control; 90° Rotation is NEVER changed)
    const groupOpts = involvedProds.length > 1 ? [true, false] : [state.groupByProduct];
    const edgeOpts = [false, true];
    for (const grp of groupOpts) {
      for (const edge of edgeOpts) {
        const descParts = ['تحسين خيارات التعشيق'];
        if (!state.truePoly) descParts.push('تفعيل التعشيق الحقيقي للمنحنيات');
        if (bestAllow180 !== state.allow180Global) descParts.push(bestAllow180 ? 'تفعيل قلب 180°' : 'قفل 0°');
        if (involvedProds.length > 1 && grp !== state.groupByProduct) {
          descParts.push(grp ? 'تجميع قطع نفس المنتج معاً' : 'حرية تداخل القطع بين المنتجات لتقليل الهالك');
        }
        if (edge !== state.largePartsAtEdges) {
          descParts.push(edge ? 'وضع القطع الكبيرة على أطراف التوب' : 'توزيع حر للقطع الكبيرة');
        }
        tryAdd(descParts.join(' + '), {
          rollWidthCm: state.rollWidthCm,
          selvageCm: state.selvageCm,
          spacingCm: state.spacingCm,
          truePoly: true,
          allow180Global: bestAllow180,
          groupByProduct: grp,
          largePartsAtEdges: edge,
          orderUpdates: []
        });
      }
    }

    const bestStackingOpts = [...trials].sort((a, b) => a.wastePct - b.wastePct || a.costEgp - b.costEgp)[0]?.edits || {
      truePoly: true,
      allow180Global: bestAllow180,
      groupByProduct: state.groupByProduct,
      largePartsAtEdges: state.largePartsAtEdges
    };

    if (isFull) {
      const optGrp = bestStackingOpts.groupByProduct ?? state.groupByProduct;
      const optEdge = bestStackingOpts.largePartsAtEdges ?? state.largePartsAtEdges;

      // Full Control: explore Sets/Lay, Roll Width, Selvage, and Blade Gap (still NEVER 90° Rotation)
      if (involvedProds.length === 1) {
        const prod = involvedProds[0];
        for (const sets of [1, 2, 3, 4, 5, 6]) {
          tryAdd(`تعديل عدد الأطقم في الرقة لـ ${prod} إلى ${sets} على عرض توب ${state.rollWidthCm} سم`, {
            rollWidthCm: state.rollWidthCm,
            selvageCm: state.selvageCm,
            spacingCm: state.spacingCm,
            truePoly: true,
            allow180Global: bestAllow180,
            groupByProduct: optGrp,
            largePartsAtEdges: optEdge,
            orderUpdates: [{ product: prod, setsPerLayer: sets }]
          });
        }
      } else if (involvedProds.length > 1) {
        for (const sets of [2, 3, 4, 5]) {
          tryAdd(`توحيد عدد الأطقم في الرقة إلى ${sets} لكل المنتجات على عرض توب ${state.rollWidthCm} سم`, {
            rollWidthCm: state.rollWidthCm,
            selvageCm: state.selvageCm,
            spacingCm: state.spacingCm,
            truePoly: true,
            allow180Global: bestAllow180,
            groupByProduct: optGrp,
            largePartsAtEdges: optEdge,
            orderUpdates: involvedProds.map(p => ({ product: p, setsPerLayer: sets }))
          });
        }
        for (const prod of involvedProds.slice(0, 3)) {
          const cur = getOrderItem(prod)?.setsPerLayer || 3;
          for (const sets of [cur - 1, cur + 1, cur + 2]) {
            if (sets < 1 || sets > 8 || sets === cur) continue;
            tryAdd(`تعديل عدد الأطقم في الرقة لـ ${prod} إلى ${sets}`, {
              rollWidthCm: state.rollWidthCm,
              selvageCm: state.selvageCm,
              spacingCm: state.spacingCm,
              truePoly: true,
              allow180Global: bestAllow180,
              groupByProduct: optGrp,
              largePartsAtEdges: optEdge,
              orderUpdates: [{ product: prod, setsPerLayer: sets }]
            });
          }
        }
      }

      // Tighter selvage / blade gap on current roll width
      const tightSelv = Math.min(state.selvageCm, 1.0);
      const tightGap = Math.min(state.spacingCm, 0.2);
      if (state.selvageCm > 1.0 || state.spacingCm > 0.2) {
        tryAdd(`تقليل البرسل إلى ${tightSelv} سم وخلوص المقص إلى ${tightGap} سم`, {
          rollWidthCm: state.rollWidthCm,
          selvageCm: tightSelv,
          spacingCm: tightGap,
          truePoly: true,
          allow180Global: bestAllow180,
          groupByProduct: optGrp,
          largePartsAtEdges: optEdge,
          orderUpdates: []
        });
      }

      // Standard supplier roll widths (both standalone and combined with best Sets/Lay + tight selvage/gap)
      const bestSameWidth = [...trials].sort((a, b) => a.wastePct - b.wastePct || a.costEgp - b.costEgp)[0];
      const widthOptions = [140, 145, 150, 155, 160, 170, 180];
      for (const wCm of widthOptions) {
        if (wCm === state.rollWidthCm) continue;
        tryAdd(`تغيير عرض التوب إلى ${wCm} سم`, {
          rollWidthCm: wCm,
          selvageCm: state.selvageCm,
          spacingCm: state.spacingCm,
          truePoly: true,
          allow180Global: bestAllow180,
          groupByProduct: optGrp,
          largePartsAtEdges: optEdge,
          orderUpdates: []
        });
        if (bestSameWidth && Array.isArray(bestSameWidth.edits.orderUpdates) && bestSameWidth.edits.orderUpdates.length > 0) {
          tryAdd(`تغيير عرض التوب إلى ${wCm} سم مع تعديل عدد الأطقم وتقليل البرسل وخلوص المقص`, {
            rollWidthCm: wCm,
            selvageCm: tightSelv,
            spacingCm: tightGap,
            truePoly: true,
            allow180Global: bestAllow180,
            groupByProduct: optGrp,
            largePartsAtEdges: optEdge,
            orderUpdates: bestSameWidth.edits.orderUpdates
          });
        }
      }
    }

    trials.sort((a, b) => (a.wastePct - b.wastePct) || (a.costEgp - b.costEgp));

    const picked = [];
    const sameW = trials.find(t => (t.edits.rollWidthCm ?? state.rollWidthCm) === state.rollWidthCm);
    if (sameW) picked.push(sameW);
    for (const t of trials) {
      if (picked.length >= 4) break;
      if (!picked.includes(t)) picked.push(t);
    }

    return picked.map((t, idx) => ({
      id: `cand_${idx + 1}`,
      descriptionAr: t.labelAr,
      sameRollWidth: (t.edits.rollWidthCm ?? state.rollWidthCm) === state.rollWidthCm,
      wastePct: t.wastePct,
      utilizationPct: t.utilizationPct,
      totalMeters: t.totalMeters,
      layers: t.layers,
      costEgp: t.costEgp,
      wasteSavedPct: t.wasteSaved,
      costSavedEgp: t.costSaved,
      edits: t.edits
    }));
  }

  function describeAppliedEditsAr(beforeSnap, appliedEdits) {
    const lines = [];
    if (state.aiControlMode === 'full') {
      if (typeof appliedEdits.rollWidthCm === 'number' && appliedEdits.rollWidthCm !== beforeSnap.rollWidthCm) {
        lines.push(`تغيير عرض التوب من ${beforeSnap.rollWidthCm} سم إلى ${appliedEdits.rollWidthCm} سم`);
      }
      if (typeof appliedEdits.selvageCm === 'number' && appliedEdits.selvageCm !== beforeSnap.selvageCm) {
        lines.push(`تعديل البرسل الجانبي من ${beforeSnap.selvageCm} سم إلى ${appliedEdits.selvageCm} سم`);
      }
      if (typeof appliedEdits.spacingCm === 'number' && appliedEdits.spacingCm !== beforeSnap.spacingCm) {
        lines.push(`تعديل خلوص المقص من ${beforeSnap.spacingCm} سم إلى ${appliedEdits.spacingCm} سم`);
      }
      for (const upd of (appliedEdits.orderUpdates || [])) {
        const prev = beforeSnap.orderItems.find(o => o.product === upd.product);
        if (prev && prev.setsPerLayer !== upd.setsPerLayer) {
          lines.push(`تغيير عدد الأطقم في الرقة للمنتج ${upd.product} من ${prev.setsPerLayer} إلى ${upd.setsPerLayer}`);
        }
      }
    }
    if (appliedEdits.truePoly && !beforeSnap.truePoly) {
      lines.push('تفعيل التعشيق الحقيقي للمنحنيات لتداخل القطع وتقليل الفراغات');
    }
    if (appliedEdits.allow180Global !== beforeSnap.allow180Global) {
      lines.push(appliedEdits.allow180Global ? 'السماح بقلب القطع 180 درجة لتقليل الفاقد' : 'قفل اتجاه القص على 0 درجة للحفاظ على اتجاه الوبرة');
    }
    if (typeof appliedEdits.groupByProduct === 'boolean' && appliedEdits.groupByProduct !== beforeSnap.groupByProduct) {
      lines.push(appliedEdits.groupByProduct ? 'تفعيل تجميع قطع نفس المنتج معاً على التوب' : 'إتاحة تداخل قطع المنتجات المختلفة معاً لتقليل الهالك');
    }
    if (typeof appliedEdits.largePartsAtEdges === 'boolean' && appliedEdits.largePartsAtEdges !== beforeSnap.largePartsAtEdges) {
      lines.push(appliedEdits.largePartsAtEdges ? 'تفعيل وضع القطع الكبيرة على أطراف التوب وملء الوسط بالقطع الأصغر' : 'إلغاء تقييد القطع الكبيرة بالأطراف لفتح فراغات تعشيق أضيق');
    }
    return lines;
  }

  function applyAiEditsToState(edits) {
    const isFull = state.aiControlMode === 'full';
    if (isFull) {
      if (Number.isFinite(Number(edits.rollWidthCm))) {
        state.rollWidthCm = Math.max(80, Math.min(260, Math.round(Number(edits.rollWidthCm))));
      }
      if (Number.isFinite(Number(edits.selvageCm))) {
        state.selvageCm = Math.max(0.5, Math.min(10, Number(edits.selvageCm)));
      }
      if (Number.isFinite(Number(edits.spacingCm))) {
        state.spacingCm = Math.max(0, Math.min(3, Number(edits.spacingCm)));
      }
      const widthEl = document.getElementById('in-roll-width');
      const selvEl = document.getElementById('in-selvage');
      const gapEl = document.getElementById('in-spacing');
      if (widthEl) widthEl.value = String(state.rollWidthCm);
      if (selvEl) selvEl.value = String(state.selvageCm);
      if (gapEl) gapEl.value = String(state.spacingCm);

      if (Array.isArray(edits.orderUpdates)) {
        for (const upd of edits.orderUpdates) {
          const item = getOrderItem(upd.product);
          if (item && Number.isFinite(Number(upd.setsPerLayer))) {
            item.setsPerLayer = Math.max(1, Math.round(Number(upd.setsPerLayer)));
          }
        }
      }
    }

    // Allow 90° Rotation is NEVER modified by AI (in either Controlled or Full Control mode)
    state.truePoly = typeof edits.truePoly === 'boolean' ? edits.truePoly : state.truePoly;
    state.allow180Global = typeof edits.allow180Global === 'boolean' ? edits.allow180Global : state.allow180Global;
    state.groupByProduct = typeof edits.groupByProduct === 'boolean' ? edits.groupByProduct : state.groupByProduct;
    state.largePartsAtEdges = typeof edits.largePartsAtEdges === 'boolean' ? edits.largePartsAtEdges : state.largePartsAtEdges;

    const polyEl = document.getElementById('chk-true-poly');
    const allowEl = document.getElementById('chk-allow-180');
    const grpEl = document.getElementById('chk-group-product');
    const edgeEl = document.getElementById('chk-large-edges');
    if (polyEl) polyEl.checked = state.truePoly;
    if (allowEl) allowEl.checked = state.allow180Global;
    if (grpEl) grpEl.checked = state.groupByProduct;
    if (edgeEl) edgeEl.checked = state.largePartsAtEdges;

    syncRollLabels();
    saveState();
    if (isFull) {
      renderOrderInputs();
      renderGroupPills();
    }
    runAndRenderNesting();
  }

  function restoreAiUndoSnapshot() {
    if (!aiUndoSnapshot) return;
    const snap = aiUndoSnapshot;
    aiUndoSnapshot = null;

    state.rollWidthCm = snap.rollWidthCm;
    if (typeof snap.selvageCm === 'number') state.selvageCm = snap.selvageCm;
    if (typeof snap.spacingCm === 'number') state.spacingCm = snap.spacingCm;
    state.truePoly = snap.truePoly;
    state.allow180Global = snap.allow180Global;
    state.allow90Global = Boolean(snap.allow90Global);
    if (typeof snap.groupByProduct === 'boolean') state.groupByProduct = snap.groupByProduct;
    if (typeof snap.largePartsAtEdges === 'boolean') state.largePartsAtEdges = snap.largePartsAtEdges;
    state.orderItems = structuredClone(snap.orderItems);
    if (snap.pairFlags) {
      state.patterns.forEach(p => {
        if (snap.pairFlags[p.id]) {
          p.allow180 = snap.pairFlags[p.id].allow180;
          p.pairOpposite = snap.pairFlags[p.id].pairOpposite;
        }
      });
    }

    const widthEl = document.getElementById('in-roll-width');
    const selvEl = document.getElementById('in-selvage');
    const gapEl = document.getElementById('in-spacing');
    const polyEl = document.getElementById('chk-true-poly');
    const allowEl = document.getElementById('chk-allow-180');
    const allow90El = document.getElementById('chk-allow-90');
    const grpEl = document.getElementById('chk-group-product');
    const edgeEl = document.getElementById('chk-large-edges');
    if (widthEl) widthEl.value = String(state.rollWidthCm);
    if (selvEl) selvEl.value = String(state.selvageCm);
    if (gapEl) gapEl.value = String(state.spacingCm);
    if (polyEl) polyEl.checked = state.truePoly;
    if (allowEl) allowEl.checked = state.allow180Global;
    if (allow90El) allow90El.checked = state.allow90Global;
    if (grpEl) grpEl.checked = state.groupByProduct;
    if (edgeEl) edgeEl.checked = state.largePartsAtEdges;

    syncRollLabels();
    saveState();
    renderOrderInputs();
    renderGroupPills();
    renderPatternLibrary();
    if (snap.prevResult) {
      renderNestingResult(snap.prevResult);
    } else {
      runAndRenderNesting();
    }

    document.getElementById('ai-compare-bar')?.classList.add('hidden');
    showToast('تم التراجع عن تعديلات الذكاء الاصطناعي واستعادة الوضع السابق');
  }

  document.getElementById('btn-ai-undo')?.addEventListener('click', restoreAiUndoSnapshot);
  document.getElementById('btn-ai-keep')?.addEventListener('click', () => {
    aiUndoSnapshot = null;
    document.getElementById('ai-compare-bar')?.classList.add('hidden');
    showToast('تم اعتماد تعديلات الذكاء الاصطناعي بنجاح');
  });

  document.getElementById('btn-ai-advise')?.addEventListener('click', async () => {
    const r = state.lastResult;
    if (!r || r.placed.length === 0) return showToast('أضف منتجاً للطلب أولاً قبل التحليل');
    if (!state.apiAvailable) return showToast('يرجى تشغيل الخادم لاستخدام الذكاء الاصطناعي');
    if (nestRunning) return;

    const btn = document.getElementById('btn-ai-advise');
    if (btn) btn.disabled = true;
    showToast('الذكاء الاصطناعي يحلل أشكال القطع ويجهز خطة التعشيق الفائق...');

    try {
      const beforeSnap = captureAiSnapshot(r);
      const candidates = generateVerifiedCandidates(r);

      const uniquePartsMap = new Map();
      for (const it of r.placed) {
        const p = state.patterns.find(x => x.id === it.pattern.id) || it.pattern;
        if (!uniquePartsMap.has(p.id)) {
          uniquePartsMap.set(p.id, {
            id: p.id,
            name: p.name,
            product: p.product,
            fabric: p.fabric,
            widthCm: p.widthCm,
            heightCm: p.heightCm,
            fillRatio: Number(polygonAreaNorm(p.poly).toFixed(3)),
            qtyPerUnit: p.qtyPerUnit,
            allow180: Boolean(p.allow180),
            pairOpposite: Boolean(p.pairOpposite)
          });
        }
      }

      const resp = await apiFetch('/api/ai/perfect-nest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: r.label,
          rollWidthCm: r.rollWidthCm,
          usableWidthCm: r.usableW,
          selvageCm: r.selvageCm,
          markerLengthCm: Number(r.markerLengthCm.toFixed(1)),
          totalRollLengthCm: Number(r.totalRollLengthCm.toFixed(1)),
          layers: r.layers,
          setsSummary: r.setsSummary,
          utilizationPct: Number(r.utilization.toFixed(2)),
          wastePct: Number(r.waste.toFixed(2)),
          metersPerKg: state.metersPerKg,
          layerWeightKg: beforeSnap.baseline.layerWeightKg,
          totalWeightKg: beforeSnap.baseline.totalWeightKg,
          costPerKgEgp: state.costPerKg,
          totalCostEgp: beforeSnap.baseline.costEgp,
          allow180Global: state.allow180Global,
          allow90Global: state.allow90Global,
          groupByProduct: state.groupByProduct,
          largePartsAtEdges: state.largePartsAtEdges,
          aiControlMode: state.aiControlMode,
          parts: [...uniquePartsMap.values()],
          candidates
        })
      });
      const data = await resp.json();
      if (!resp.ok) return showToast(data.detail || 'تعذر تشغيل التعشيق الذكي');

      // 1. Resolve verified parameter edits
      let chosen = null;
      if (data.chosenCandidateId) {
        chosen = candidates.find(c => c.id === data.chosenCandidateId) || null;
      }
      if (!chosen && candidates.length > 0 && candidates[0].wasteSavedPct >= 0.25) {
        chosen = candidates[0];
      }

      const isFull = state.aiControlMode === 'full';
      const appliedLines = [
        isFull
          ? 'وضع الذكاء الاصطناعي: تحكم كامل (Full Control — يشمل التوب، الأطقم، البرسل، الخلوص، وخيارات التعشيق بدون تدوير 90°)'
          : 'وضع الذكاء الاصطناعي: تحكم مقيّد (Controlled — يتحكم في خيارات التعشيق فقط مع تثبيت التوب والأطقم والبرسل والخلوص وتدوير 90°)'
      ];
      if (chosen && chosen.edits) {
        appliedLines.push(...describeAppliedEditsAr(beforeSnap, chosen.edits));
        applyAiEditsToState(chosen.edits);
      }

      // 2. Apply AI-recommended concave opposite-pair (0°/180°) on irregular/strip pieces
      const validIds = new Set(uniquePartsMap.keys());
      const aiPairIds = Array.isArray(data.pairOppositeIds)
        ? data.pairOppositeIds.filter(id => validIds.has(id))
        : [];
      const newlyPaired = [];
      for (const pid of aiPairIds) {
        const p = state.patterns.find(x => x.id === pid);
        if (p && !p.pairOpposite) {
          p.pairOpposite = true;
          p.allow180 = true;
          newlyPaired.push(pid);
        }
      }
      if (newlyPaired.length > 0) {
        appliedLines.push(`تفعيل التعشيق المتعاكس (0°/180°) للقطع المقوسة: ${newlyPaired.join('، ')}`);
      }

      // 3. Execute live 120-iteration LNS-SA + Compaction guided by Gemini's customOrderings!
      const customOrderings = Array.isArray(data.customOrderings)
        ? data.customOrderings.filter(arr => Array.isArray(arr) && arr.length > 0)
        : [];
      if (customOrderings.length > 0) {
        appliedLines.push(`تشغيل محرك التعشيق الفائق (120 دورة LNS + ترتيبات الذكاء الاصطناعي المخصصة)`);
      } else {
        appliedLines.push('تشغيل محرك التعشيق الفائق (120 دورة LNS + ضغط نهائي بدقة 0.5 سم)');
      }

      saveState();
      renderPatternLibrary();
      if (btn) btn.disabled = false; // runLiveOptimalNest manages disabled state cleanly

      const after = await runLiveOptimalNest({
        customOrderings,
        lnsIterations: 120,
        badgeLabel: isFull ? 'AI Full Control · AccuNest LNS' : 'AI Controlled · AccuNest LNS'
      });

      const afterMeters = after.totalRollLengthCm / 100;
      const afterWc = calculateWeightCost({
        markerLengthCm: after.markerLengthCm,
        layers: after.layers,
        metersPerKg: state.metersPerKg,
        costPerKg: state.costPerKg,
        unitsCut: after.unitsCut
      });
      const afterCost = Math.round(afterWc.totalCostEgp);
      const wasteDiff = beforeSnap.baseline.waste - after.waste;
      const costDiff = beforeSnap.baseline.costEgp - afterCost;

      aiUndoSnapshot = beforeSnap;
      document.getElementById('ai-before-stats').textContent =
        `الهالك ${beforeSnap.baseline.waste.toFixed(1)}% · الاستفادة ${beforeSnap.baseline.utilization.toFixed(1)}% · ${beforeSnap.baseline.totalMeters.toFixed(2)} م · ${beforeSnap.baseline.totalWeightKg.toFixed(2)} كجم · ${beforeSnap.baseline.costEgp.toLocaleString()} ج.م`;
      document.getElementById('ai-after-stats').textContent =
        `الهالك ${after.waste.toFixed(1)}% · الاستفادة ${after.utilization.toFixed(1)}% · ${afterMeters.toFixed(2)} م · ${afterWc.totalWeightKg.toFixed(2)} كجم · ${afterCost.toLocaleString()} ج.م`;

      const badgeParts = [];
      if (wasteDiff > 0.05) badgeParts.push(`تقليل الهالك ${wasteDiff.toFixed(1)}%`);
      if (costDiff > 0) badgeParts.push(`توفير ${costDiff.toLocaleString()} ج.م`);
      document.getElementById('ai-savings-badge').textContent =
        badgeParts.length > 0 ? badgeParts.join(' · ') : 'تم تطبيق أفضل تعشيق متاح';

      const appliedUl = document.getElementById('ai-applied-list');
      appliedUl.replaceChildren(...appliedLines.map(line => {
        const li = document.createElement('li');
        li.textContent = line;
        return li;
      }));
      document.getElementById('ai-compare-bar')?.classList.remove('hidden');

      document.getElementById('ai-advisor-headline').textContent = data.headline || '';
      const explEl = document.getElementById('ai-advisor-explanation');
      if (explEl) {
        explEl.textContent = data.explanation || '';
        explEl.classList.toggle('hidden', !data.explanation);
      }
      const tipsEl = document.getElementById('ai-advisor-tips');
      tipsEl.replaceChildren(...(data.tips || []).map(t => {
        const li = document.createElement('li');
        li.textContent = String(t);
        return li;
      }));
      document.getElementById('ai-advisor-box').classList.remove('hidden');
      window.lucide?.createIcons();
      showToast(
        costDiff > 0
          ? `اكتمل التعشيق الذكي: توفير ${costDiff.toLocaleString()} ج.م (${wasteDiff.toFixed(1)}% أقل هالك)!`
          : 'اكتمل التعشيق الذكي — يمكنك مراجعة النتيجة أو التراجع'
      );
    } catch (_) {
      showToast('تعذر الاتصال بالخادم');
    } finally {
      if (btn && !nestRunning) btn.disabled = false;
    }
  });

  document.getElementById('btn-close-ai-advisor')?.addEventListener('click', () => {
    document.getElementById('ai-advisor-box').classList.add('hidden');
  });

  document.getElementById('btn-ai-read-photo')?.addEventListener('click', async () => {
    const file = document.getElementById('dig-file').files?.[0];
    if (!file) return showToast('Upload a pattern photo first');
    if (!state.apiAvailable) return showToast('Start the Python Docker backend to use OpenCV + AI Vision');
    showToast('Running Python OpenCV + Gemini Vision...');
    const fd = new FormData();
    fd.append('file', file);
    fd.append('orientation', document.getElementById('dig-orient').value);
    try {
      const resp = await apiFetch('/api/ai/read-pattern', { method: 'POST', body: fd });
      const data = await resp.json();
      if (!resp.ok) return showToast(data.detail || 'Photo analysis failed');
      if (data.cv?.poly) state.digitizerPoly = data.cv.poly;
      if (data.aiUsed && data.ai) {
        if (data.ai.product) document.getElementById('dig-prod').value = data.ai.product;
        if (data.ai.name) document.getElementById('dig-name').value = data.ai.name;
        if (data.ai.orientation) document.getElementById('dig-orient').value = data.ai.orientation;
        if (typeof data.ai.allow180 === 'boolean') document.getElementById('dig-allow180').checked = data.ai.allow180;
        if (data.ai.qtyPerUnit) document.getElementById('dig-qty').value = data.ai.qtyPerUnit;
        if (data.ai.widthCm) document.getElementById('dig-w').value = data.ai.widthCm;
        if (data.ai.heightCm) document.getElementById('dig-h').value = data.ai.heightCm;
        showToast(data.ai.notes || 'OpenCV contour + AI labels extracted!');
      } else {
        showToast('Python OpenCV polygon extracted! (Add GEMINI_API_KEY for AI label reading)');
      }
    } catch (_) { showToast('Could not reach Python backend'); }
  });

  document.getElementById('btn-export-full-csv').addEventListener('click', () => {
    const rows = state._summaryRows || renderFullSummary();
    exportFullSummaryCSV(rows, showToast);
  });
}

let lastSyncedTs = 0;

async function handleExternalSync(msg) {
  if (!msg || msg.type !== 'nestor-state-updated') return;
  const ts = Number(msg.ts || Date.now());
  if (ts <= lastSyncedTs) return;
  lastSyncedTs = ts;

  let nextDb = null;
  if (state.apiAvailable) {
    try {
      const resp = await apiFetch('/api/state');
      if (resp.ok) nextDb = await resp.json();
    } catch (_) { }
  }
  if (!nextDb && msg.state && Array.isArray(msg.state.patterns)) {
    nextDb = msg.state;
  }
  if (!nextDb) {
    try {
      const saved = JSON.parse(localStorage.getItem(getUserStorageKey()) || 'null');
      if (saved && Array.isArray(saved.patterns)) nextDb = saved;
    } catch (_) { }
  }
  if (!nextDb) return;

  if (Array.isArray(nextDb.materials) && nextDb.materials.length > 0) state.materials = nextDb.materials;
  if (Array.isArray(nextDb.patterns)) state.patterns = nextDb.patterns;
  if (Array.isArray(nextDb.orderItems)) state.orderItems = nextDb.orderItems;
  if (nextDb.productCovers && typeof nextDb.productCovers === 'object') state.productCovers = nextDb.productCovers;
  if (Array.isArray(nextDb.pinnedProducts)) state.pinnedProducts = nextDb.pinnedProducts;
  if (nextDb.productCategories && typeof nextDb.productCategories === 'object') state.productCategories = nextDb.productCategories;
  if (Array.isArray(nextDb.customCategories)) state.customCategories = nextDb.customCategories;

  if (msg.product && state.layoutMode === 'product') {
    state.activeProduct = msg.product;
  }

  renderMaterialsBar();
  renderOrderInputs();
  renderGroupPills();
  renderPatternLibrary();
  runAndRenderNesting();

  const summaryView = document.getElementById('view-summary');
  if (summaryView && !summaryView.classList.contains('hidden')) {
    renderFullSummary();
  }

  if (msg.product) {
    const verb = msg.isUpdate ? 'Updated' : 'Added';
    const countText = msg.partsCount ? ` (${msg.partsCount} parts)` : '';
    showToast(`${verb} "${msg.product}"${countText} from PatternCut Studio`);
  }
}

function setupPatternCutSyncListener() {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel('nestor_sync_channel');
      ch.onmessage = ev => { handleExternalSync(ev.data); };
    } catch (_) { }
  }

  window.addEventListener('storage', ev => {
    if (ev.key === 'nestor_theme' && ev.newValue) {
      document.documentElement.classList.toggle('dark', ev.newValue === 'dark');
      syncThemeToggleUI();
      if (state.lastResult) {
        const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
        renderNestingResult(state.lastResult, currentBadge);
      } else {
        runAndRenderNesting();
      }
      return;
    }
    if (ev.key !== 'nestor_sync_event' || !ev.newValue) return;
    try {
      handleExternalSync(JSON.parse(ev.newValue));
    } catch (_) { }
  });
}

function initAccountUI() {
  const { email } = getAuth();
  const navEmailEl = document.getElementById('nav-user-email');
  const openAccountBtn = document.getElementById('btn-open-account');
  const modalEmailEl = document.getElementById('account-modal-email');
  const securityEmailEl = document.getElementById('account-security-email');

  const syncAccountNavLabel = () => {
    if (navEmailEl) navEmailEl.textContent = 'Account';
    if (openAccountBtn) {
      openAccountBtn.title = email ? `Account Settings (${email})` : 'Account Settings';
    }
  };
  syncAccountNavLabel();
  if (modalEmailEl && email) modalEmailEl.textContent = email;
  if (securityEmailEl && email) securityEmailEl.textContent = email;

  const modal = document.getElementById('account-modal');
  const deleteStartBtn = document.getElementById('btn-delete-account-start');
  const deleteConfirmBox = document.getElementById('delete-account-confirm-box');
  const deleteConfirmBtn = document.getElementById('btn-delete-account-confirm');
  const deleteCancelBtn = document.getElementById('btn-delete-account-cancel');
  const deleteErrorEl = document.getElementById('delete-account-error');

  // ---- Modal Tabs ----
  const switchAccountTab = (tabName) => {
    ['security', 'account'].forEach(t => {
      document.getElementById(`acct-pane-${t}`)?.classList.toggle('hidden', t !== tabName);
      const btn = modal?.querySelector(`[data-acct-tab="${t}"]`);
      if (btn) {
        btn.classList.toggle('border-blue-600', t === tabName);
        btn.classList.toggle('text-blue-600', t === tabName);
        btn.classList.toggle('border-transparent', t !== tabName);
        btn.classList.toggle('text-slate-500', t !== tabName);
      }
    });
    window.lucide?.createIcons();
  };
  modal?.querySelectorAll('[data-acct-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchAccountTab(btn.dataset.acctTab));
  });

  // ---- Theme Buttons Inside Settings ----
  const syncModalThemeButtons = () => {
    const isDark = document.documentElement.classList.contains('dark');
    const lightBtn = document.getElementById('btn-set-theme-light');
    const darkBtn = document.getElementById('btn-set-theme-dark');
    if (lightBtn) {
      lightBtn.classList.toggle('border-blue-600', !isDark);
      lightBtn.classList.toggle('bg-blue-50', !isDark);
      lightBtn.classList.toggle('text-blue-700', !isDark);
    }
    if (darkBtn) {
      darkBtn.classList.toggle('border-blue-600', isDark);
      darkBtn.classList.toggle('bg-blue-50', isDark);
      darkBtn.classList.toggle('text-blue-700', isDark);
    }
  };
  const setThemeExplicit = (dark) => {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('nestor_theme', dark ? 'dark' : 'light'); } catch (_) {}
    syncThemeToggleUI();
    syncModalThemeButtons();
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge);
    }
  };
  document.getElementById('btn-set-theme-light')?.addEventListener('click', () => setThemeExplicit(false));
  document.getElementById('btn-set-theme-dark')?.addEventListener('click', () => setThemeExplicit(true));

  // ---- Populate & Save User Settings ----
  const populateSettingsForm = () => {
    const s = normalizeUserSettings(state.userSettings);
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = String(val); };
    setVal('set-workshop-name', s.workshopName);
    setVal('set-def-target', s.defaultTargetUnits);
    setVal('set-def-sets', s.defaultSetsPerLayer);
    setVal('set-def-selvage', s.defaultSelvageCm);
    setVal('set-def-spacing', s.defaultSpacingCm);
    setVal('set-def-engine', s.defaultNestEngine);
    setVal('set-def-ai-mode', s.defaultAiControlMode);
    const labelsEl = document.getElementById('set-show-labels');
    if (labelsEl) labelsEl.checked = s.showMarkerLabels;
    syncModalThemeButtons();
  };

  const readSettingsForm = () => normalizeUserSettings({
    workshopName: document.getElementById('set-workshop-name')?.value || '',
    defaultTargetUnits: document.getElementById('set-def-target')?.value,
    defaultSetsPerLayer: document.getElementById('set-def-sets')?.value,
    defaultSelvageCm: document.getElementById('set-def-selvage')?.value,
    defaultSpacingCm: document.getElementById('set-def-spacing')?.value,
    defaultNestEngine: document.getElementById('set-def-engine')?.value,
    defaultAiControlMode: document.getElementById('set-def-ai-mode')?.value,
    showMarkerLabels: document.getElementById('set-show-labels')?.checked !== false,
  });

  document.getElementById('btn-save-user-settings')?.addEventListener('click', () => {
    state.userSettings = readSettingsForm();
    saveState();
    syncAccountNavLabel();
    if (state.lastResult) {
      const currentBadge = document.getElementById('marker-engine-badge')?.textContent || null;
      renderNestingResult(state.lastResult, currentBadge);
    }
    showToast('Settings saved');
  });

  document.getElementById('btn-apply-settings-now')?.addEventListener('click', () => {
    const s = readSettingsForm();
    state.userSettings = s;
    state.selvageCm = s.defaultSelvageCm;
    state.spacingCm = s.defaultSpacingCm;
    state.nestEngineMode = s.defaultNestEngine;
    state.aiControlMode = s.defaultAiControlMode;

    const selvEl = document.getElementById('in-selvage');
    const gapEl = document.getElementById('in-spacing');
    if (selvEl) selvEl.value = String(state.selvageCm);
    if (gapEl) gapEl.value = String(state.spacingCm);
    syncNestEngineUI();
    syncRollLabels();
    syncAccountNavLabel();
    saveState();
    runAndRenderNesting();
    showToast('Settings saved and applied to current roll');
  });

  // ---- Change Password Form ----
  const pwForm = document.getElementById('form-change-password');
  const pwCur = document.getElementById('in-current-password');
  const pwNew = document.getElementById('in-new-password');
  const pwConfirm = document.getElementById('in-confirm-new-password');
  const pwShowChk = document.getElementById('chk-show-passwords');
  const pwFeedback = document.getElementById('change-password-feedback');
  const pwSubmitBtn = document.getElementById('btn-change-password');

  const setPwFeedback = (msg, isError) => {
    if (!pwFeedback) return;
    if (!msg) {
      pwFeedback.classList.add('hidden');
      return;
    }
    pwFeedback.textContent = msg;
    pwFeedback.classList.remove('hidden', 'bg-rose-50', 'text-rose-700', 'border-rose-200', 'bg-emerald-50', 'text-emerald-700', 'border-emerald-200', 'border');
    if (isError) {
      pwFeedback.classList.add('bg-rose-50', 'text-rose-700', 'border', 'border-rose-200');
    } else {
      pwFeedback.classList.add('bg-emerald-50', 'text-emerald-700', 'border', 'border-emerald-200');
    }
  };

  pwShowChk?.addEventListener('change', () => {
    const t = pwShowChk.checked ? 'text' : 'password';
    if (pwCur) pwCur.type = t;
    if (pwNew) pwNew.type = t;
    if (pwConfirm) pwConfirm.type = t;
  });

  pwForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setPwFeedback('', false);
    const current_password = pwCur?.value || '';
    const new_password = pwNew?.value || '';
    const confirm_password = pwConfirm?.value || '';

    if (!current_password) return setPwFeedback('Please enter your current password.', true);
    if (new_password.length < 6) return setPwFeedback('New password must be at least 6 characters.', true);
    if (new_password !== confirm_password) return setPwFeedback('New password and confirmation do not match.', true);
    if (new_password === current_password) return setPwFeedback('New password must be different from your current password.', true);

    if (pwSubmitBtn) pwSubmitBtn.disabled = true;
    try {
      const resp = await changePassword({ current_password, new_password });
      if (pwCur) pwCur.value = '';
      if (pwNew) pwNew.value = '';
      if (pwConfirm) pwConfirm.value = '';
      setPwFeedback(resp?.message || 'Password updated successfully!', false);
      showToast('Password updated successfully');
    } catch (err) {
      setPwFeedback(err?.message || 'Failed to update password', true);
    } finally {
      if (pwSubmitBtn) pwSubmitBtn.disabled = false;
    }
  });

  // ---- Workspace Data Tools ----
  document.getElementById('btn-modal-export-json')?.addEventListener('click', () => {
    document.getElementById('btn-export-json')?.click();
  });

  document.getElementById('btn-modal-clear-cache')?.addEventListener('click', () => {
    try {
      localStorage.removeItem(getUiSessionKey());
      localStorage.removeItem(getLastNestKey());
    } catch (_) {}
    showToast('Cleared local UI & nest cache');
  });

  const closeAccountModal = () => {
    modal?.classList.add('hidden');
    deleteConfirmBox?.classList.add('hidden');
    deleteStartBtn?.classList.remove('hidden');
    deleteErrorEl?.classList.add('hidden');
    setPwFeedback('', false);
    if (pwCur) pwCur.value = '';
    if (pwNew) pwNew.value = '';
    if (pwConfirm) pwConfirm.value = '';
  };

  openAccountBtn?.addEventListener('click', () => {
    switchAccountTab('security');
    modal?.classList.remove('hidden');
    window.lucide?.createIcons();
  });

  document.getElementById('btn-close-account-modal')?.addEventListener('click', closeAccountModal);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeAccountModal();
  });

  const handleSignOut = () => logout(true);
  document.getElementById('btn-sign-out')?.addEventListener('click', handleSignOut);
  document.getElementById('btn-modal-sign-out')?.addEventListener('click', handleSignOut);

  deleteStartBtn?.addEventListener('click', () => {
    deleteStartBtn.classList.add('hidden');
    deleteConfirmBox?.classList.remove('hidden');
    deleteErrorEl?.classList.add('hidden');
  });

  deleteCancelBtn?.addEventListener('click', () => {
    deleteConfirmBox?.classList.add('hidden');
    deleteStartBtn?.classList.remove('hidden');
    deleteErrorEl?.classList.add('hidden');
  });

  deleteConfirmBtn?.addEventListener('click', async () => {
    deleteConfirmBtn.disabled = true;
    deleteConfirmBtn.textContent = 'Deleting…';
    deleteErrorEl?.classList.add('hidden');
    try {
      await deleteAccount();
      logout(true);
    } catch (err) {
      if (deleteErrorEl) {
        deleteErrorEl.textContent = err?.message || 'Failed to delete account';
        deleteErrorEl.classList.remove('hidden');
      }
      deleteConfirmBtn.disabled = false;
      deleteConfirmBtn.textContent = 'Yes, permanently delete';
    }
  });
}

async function init() {
  if (!requireAuth()) return;
  await loadInitialData();
  const hadSession = loadUiSession();
  bindEvents();
  syncNestEngineUI();
  initAccountUI();
  setupPatternCutSyncListener();
  syncThemeToggleUI();
  renderMaterialsBar();
  if (!hadSession) {
    const us = normalizeUserSettings(state.userSettings);
    state.selvageCm = us.defaultSelvageCm;
    state.spacingCm = us.defaultSpacingCm;
    state.nestEngineMode = us.defaultNestEngine;
    state.aiControlMode = us.defaultAiControlMode;
    const selvEl = document.getElementById('in-selvage');
    const gapEl = document.getElementById('in-spacing');
    if (selvEl) selvEl.value = String(state.selvageCm);
    if (gapEl) gapEl.value = String(state.spacingCm);
    syncNestEngineUI();
    if (state.activeFabric) applyMaterialToRollControls(state.activeFabric);
  } else {
    const widthEl = document.getElementById('in-roll-width');
    const selvEl = document.getElementById('in-selvage');
    const gapEl = document.getElementById('in-spacing');
    const mpkEl = document.getElementById('in-meters-per-kg');
    const gsmEl = document.getElementById('in-gsm');
    const costKgEl = document.getElementById('in-cost-kg');
    const polyEl = document.getElementById('chk-true-poly');
    const allow180El = document.getElementById('chk-allow-180');
    const allow90El = document.getElementById('chk-allow-90');
    const allowMirrorEl = document.getElementById('chk-allow-mirror');
    const groupEl = document.getElementById('chk-group-product');
    const largeEdgesEl = document.getElementById('chk-large-edges');
    const rectSnapEl = document.getElementById('chk-rect-snap');
    const handTraceEl = document.getElementById('chk-hand-tracing');
    const autoMatchEl = document.getElementById('chk-auto-match-layers');
    const targetLayersEl = document.getElementById('in-target-layers');
    const layerOptModeEl = document.getElementById('sel-layer-opt-mode');
    if (widthEl) widthEl.value = String(state.rollWidthCm);
    if (selvEl) selvEl.value = String(state.selvageCm);
    if (gapEl) gapEl.value = String(state.spacingCm);
    if (mpkEl) mpkEl.value = String(state.metersPerKg);
    if (gsmEl) {
      const syncedGsm = Number.isFinite(state.gsm) && state.gsm > 0
        ? Math.round(state.gsm)
        : Math.round(metersPerKgToGsm(state.metersPerKg, state.rollWidthCm));
      state.gsm = syncedGsm;
      gsmEl.value = String(syncedGsm);
    }
    if (costKgEl) costKgEl.value = String(state.costPerKg);
    if (polyEl) polyEl.checked = Boolean(state.truePoly);
    if (allow180El) allow180El.checked = Boolean(state.allow180Global);
    if (allow90El) allow90El.checked = Boolean(state.allow90Global);
    if (allowMirrorEl) allowMirrorEl.checked = Boolean(state.allowMirrorGlobal);
    if (groupEl) groupEl.checked = Boolean(state.groupByProduct);
    if (largeEdgesEl) largeEdgesEl.checked = Boolean(state.largePartsAtEdges);
    if (rectSnapEl) rectSnapEl.checked = state.rectSnap !== false;
    if (handTraceEl) handTraceEl.checked = Boolean(state.handTracingMode);
    if (autoMatchEl) autoMatchEl.checked = Boolean(state.autoMatchLayers);
    if (targetLayersEl) targetLayersEl.value = String(state.targetLayersCap || 100);
    if (layerOptModeEl) layerOptModeEl.value = state.layerOptMode === 'exact' ? 'exact' : 'max';
  }
  syncRollLabels();
  const gridBtn = document.getElementById('btn-toggle-grid');
  if (gridBtn) {
    const active = Boolean(state.showRulerGrid);
    gridBtn.classList.toggle('bg-blue-600', active);
    gridBtn.classList.toggle('text-white', active);
    gridBtn.classList.toggle('border-blue-600', active);
    gridBtn.classList.toggle('hover:bg-blue-700', active);
    gridBtn.classList.toggle('bg-white', !active);
    gridBtn.classList.toggle('text-slate-700', !active);
    gridBtn.classList.toggle('border-slate-300', !active);
    gridBtn.classList.toggle('hover:bg-slate-50', !active);
  }
  renderOrderInputs();
  renderGroupPills();
  const optSel = document.getElementById('opt-fabric-select');
  if (optSel && state.optFabricSelect && [...optSel.options].some(o => o.value === state.optFabricSelect)) {
    optSel.value = state.optFabricSelect;
  }
  const savedNest = hadSession ? loadLastNestResult() : null;
  if (savedNest) {
    renderNestingResult(savedNest.result, savedNest.badgeText);
  } else {
    runAndRenderNesting();
  }
  initSavedNestsUI({
    showToast,
    switchTab,
    renderNestingResult,
    runAndRenderNesting,
    renderOrderInputs,
    renderGroupPills,
    syncRollLabels,
  });
  setOpenModel3DHandler((prod) => openProductIn3DStudio(prod));
  initModel3DStudioUI({
    showToast,
    switchTab,
    onSummariesChanged: () => {
      if (state.activeTab === 'library') renderPatternLibrary();
      if (state.lastResult && state.activeTab === 'nesting') {
        const badge = document.getElementById('marker-engine-badge')?.textContent || null;
        renderNestingResult(state.lastResult, badge, { keepManualHistory: true });
      }
    },
  });
  await loadSavedNests();
  renderActiveSavedBanner();
  if (state.activeTab && state.activeTab !== 'nesting') {
    switchTab(state.activeTab, { preserveLibraryProduct: true });
  }
  window.addEventListener('beforeunload', saveUiSession);
  window.lucide?.createIcons();
}

init();
