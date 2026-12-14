import { state, defaults, PALETTE, STORAGE_KEY, loadInitialData, saveState, getOrderItem, getMaterialObj } from './state.js?v=20261214';
import { nestBatch } from './nesting-engine.js?v=20261214';
import { setDigitizerImage, processDigitizerPhoto } from './digitizer.js?v=20261214';
import { downloadBlob, exportSVG, exportDXF, exportCSV, exportFullSummaryCSV } from './exporters.js?v=20261214';
import {
  showToast, syncRollLabels, renderOrderInputs, renderGroupPills,
  runAndRenderNesting, renderMaterialsBar, renderPatternLibrary,
  runRollWidthOptimizer, renderFullSummary,
  applyMaterialToRollControls, setEditMaterialHandler,
  setEditPartShapeHandler, deleteMaterialByName
} from './renderer.js?v=20261214';
import { openPartEditor, bindPartEditorEvents } from './part-editor.js?v=20261214';
import { makePartSourceKey, savePartSource } from './part-sources.js?v=20261214';

let editingMaterialName = null;
let deleteMaterialConfirmPending = false;
let lastDigitizerDataUrl = null;
let aiUndoSnapshot = null;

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
  try { localStorage.setItem('psf_theme', isDark ? 'dark' : 'light'); } catch (_) {}
  syncThemeToggleUI();
  runAndRenderNesting();
  const optView = document.getElementById('view-optimizer');
  if (optView && !optView.classList.contains('hidden')) {
    runRollWidthOptimizer(switchTab);
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const active = b.dataset.tab === tabName;
    b.classList.toggle('active', active);
    b.classList.toggle('text-slate-600', !active);
  });
  ['nesting', 'library', 'optimizer', 'summary'].forEach(t => {
    document.getElementById(`view-${t}`).classList.toggle('hidden', t !== tabName);
  });
  if (tabName === 'optimizer') runRollWidthOptimizer(switchTab);
  if (tabName === 'summary') renderFullSummary();
  if (tabName === 'library') renderPatternLibrary();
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
    nameInput.value = mat.name;
    document.getElementById('mat-width').value = mat.defaultWidthCm ?? state.rollWidthCm;
    document.getElementById('mat-cost').value = mat.costPerMeter ?? state.costPerMeter;
    document.getElementById('mat-allow180').checked = mat.allow180 !== false;
  } else {
    editingMaterialName = null;
    if (titleEl) titleEl.textContent = 'Add New Fabric Material';
    if (saveBtn) saveBtn.textContent = 'Save Material';
    if (delBtn) delBtn.classList.add('hidden');
    nameInput.value = '';
    document.getElementById('mat-width').value = state.rollWidthCm;
    document.getElementById('mat-cost').value = state.costPerMeter;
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
    costPerMeter: state.costPerMeter || 120,
    allow180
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
    pts.push([
      Math.max(0, Math.min(1, Number(x.toFixed(4)))),
      Math.max(0, Math.min(1, Number(y.toFixed(4))))
    ]);
  }
  return pts.length >= 3 ? pts : fallback;
}

function importPatternCutProduct(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.parts) || parsed.parts.length === 0) {
    return false;
  }

  const prodCode = String(parsed.id || parsed.name || 'CUSTOM').trim().slice(0, 80) || 'CUSTOM';
  const existingForProd = state.patterns.filter(p => p.product === prodCode);
  const existingColorById = new Map(existingForProd.map(p => [p.id, p.color]));
  const isUpdate = existingForProd.length > 0;

  // Keep patterns belonging to other products
  const keptPatterns = state.patterns.filter(p => p.product !== prodCode);
  const usedIds = new Set(keptPatterns.map(p => p.id));

  const newParts = parsed.parts.map((part, idx) => {
    const rawId = String(part?.id || `${prodCode}-${idx + 1}`).trim().slice(0, 80) || `${prodCode}-${idx + 1}`;
    let partId = rawId;
    let suffix = 2;
    while (usedIds.has(partId)) {
      partId = `${rawId}_${suffix++}`;
    }
    usedIds.add(partId);

    const partName = String(part?.name || `Part ${idx + 1}`).trim().slice(0, 120) || `Part ${idx + 1}`;
    const allow180Raw = typeof part?.allow180 === 'boolean' ? part.allow180 : undefined;
    const fabricName = resolveOrCreateMaterial(part?.fabric, allow180Raw ?? true);
    const matObj = getMaterialObj(fabricName);

    const wCm = Math.max(0.5, Math.min(1000, Number(part?.wCm ?? part?.widthCm) || 30));
    const hCm = Math.max(0.5, Math.min(1000, Number(part?.hCm ?? part?.heightCm) || 30));
    const qtyPerUnit = Math.max(1, Math.min(100, parseInt(part?.qty ?? part?.qtyPerUnit ?? 1, 10) || 1));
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
  showToast(`${isUpdate ? 'Updated' : 'Imported'} ${prodCode} (${newParts.length} parts) from PatternCut JSON`);
  return true;
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.querySelectorAll('[data-layout-mode]').forEach(btn => btn.addEventListener('click', () => {
    state.layoutMode = btn.dataset.layoutMode;
    renderGroupPills(); runAndRenderNesting();
  }));

  document.getElementById('btn-add-order-prod').addEventListener('click', () => {
    const prod = document.getElementById('sel-add-order-prod').value;
    if (!prod || getOrderItem(prod)) return;
    state.orderItems.push({ product: prod, targetUnits: 60, setsPerLayer: 3, layerMode: 'auto', manualLayers: 20 });
    if (state.layoutMode === 'product') state.activeProduct = prod;
    saveState(); renderOrderInputs(); renderGroupPills(); runAndRenderNesting();
    showToast(`Added ${prod} to production order`);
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
    const partName = document.getElementById('new-prod-part-name').value.trim() || '1_ Main Part';
    const w = Math.max(1, parseFloat(document.getElementById('new-prod-w').value) || 40);
    const h = Math.max(1, parseFloat(document.getElementById('new-prod-h').value) || 30);
    const fabric = document.getElementById('new-prod-fabric').value || state.materials[0].name;

    state.patterns.push({
      id: `${code}-1`, name: partName, product: code, fabric, widthCm: w, heightCm: h,
      qtyPerUnit: 1, orientation: 'horizontal', allow180: getMaterialObj(fabric).allow180 !== false,
      color: PALETTE[state.patterns.length % PALETTE.length], poly: [[0, 0], [1, 0], [1, 1], [0, 1]]
    });
    if (!getOrderItem(code)) state.orderItems.push({ product: code, targetUnits: 60, setsPerLayer: 3, layerMode: 'auto', manualLayers: 20 });
    saveState(); closeProductModal(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast(`Created product ${code}`);
  });

  document.getElementById('btn-save-material').addEventListener('click', () => {
    const name = document.getElementById('mat-name').value.trim();
    if (!name) return showToast('Please enter a fabric material name');
    if (name.length > 100) return showToast('Material name must be 100 characters or fewer');

    const defaultWidthCm = Math.max(80, Math.min(260, parseInt(document.getElementById('mat-width').value || '150', 10)));
    const costPerMeter = Math.max(0, Math.min(5000, parseFloat(document.getElementById('mat-cost').value || '120')));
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
        existing.costPerMeter = costPerMeter;
        existing.allow180 = allow180;
      } else {
        state.materials.push({ name, defaultWidthCm, costPerMeter, allow180 });
      }

      state.patterns.forEach(p => {
        if (p.fabric === originalName) {
          p.fabric = name;
          if (allow180 !== prevAllow180) {
            p.allow180 = allow180;
          }
        }
      });

      if (state.activeFabric === originalName || state.activeFabric === name) {
        applyMaterialToRollControls(name);
      }

      saveState();
      closeMaterialModal();
      renderMaterialsBar();
      renderGroupPills();
      renderPatternLibrary();
      runAndRenderNesting();
      showToast(`Updated fabric material: ${name}`);
      return;
    }

    if (state.materials.some(m => m.name.toLowerCase() === name.toLowerCase())) return showToast('Material already exists');
    state.materials.push({ name, defaultWidthCm, costPerMeter, allow180 });
    saveState();
    closeMaterialModal();
    renderMaterialsBar();
    renderGroupPills();
    renderPatternLibrary();
    showToast(`Added fabric material: ${name}`);
  });

  document.getElementById('in-roll-width').addEventListener('input', e => { state.rollWidthCm = parseInt(e.target.value, 10); syncRollLabels(); runAndRenderNesting(); });
  document.getElementById('in-selvage').addEventListener('change', e => { state.selvageCm = Math.max(0, parseFloat(e.target.value) || 0); syncRollLabels(); runAndRenderNesting(); });
  document.getElementById('in-spacing').addEventListener('change', e => { state.spacingCm = Math.max(0, parseFloat(e.target.value) || 0); runAndRenderNesting(); });
  document.getElementById('in-cost-meter').addEventListener('change', e => { state.costPerMeter = Math.max(0, parseFloat(e.target.value) || 0); runAndRenderNesting(); });
  document.getElementById('chk-true-poly').addEventListener('change', e => { state.truePoly = e.target.checked; runAndRenderNesting(); });
  document.getElementById('chk-allow-180').addEventListener('change', e => { state.allow180Global = e.target.checked; runAndRenderNesting(); });
  document.getElementById('btn-run-nest').addEventListener('click', () => {
    const prevLen = state.lastResult?.markerLengthCm || 0;
    renderGroupPills();
    const res = runAndRenderNesting('deep');
    const savedCm = prevLen > 0 ? prevLen - res.markerLengthCm : 0;
    if (savedCm >= 0.4) {
      showToast(`Deep Optimal Nesting: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util (saved ${savedCm.toFixed(1)} cm/layer!)`);
    } else {
      showToast(`Deep Optimal Nesting: ${(res.markerLengthCm / 100).toFixed(2)} m · ${res.utilization.toFixed(1)}% util`);
    }
  });

  document.getElementById('btn-export-svg').addEventListener('click', () => exportSVG(showToast));
  document.getElementById('btn-export-dxf').addEventListener('click', () => exportDXF(showToast));
  document.getElementById('btn-export-csv').addEventListener('click', () => exportCSV(showToast));
  document.getElementById('btn-print').addEventListener('click', () => window.print());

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
        if (!importPatternCutProduct(parsed)) {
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
        } else if (importPatternCutProduct(parsed)) {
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

  document.getElementById('btn-reset-defaults').addEventListener('click', () => {
    state.materials = structuredClone(defaults.materials);
    state.patterns = structuredClone(defaults.patterns);
    state.orderItems = structuredClone(defaults.orderItems);
    state.activeProduct = state.orderItems[0]?.product || 'HT204';
    if (state.materials.length > 0) applyMaterialToRollControls(state.materials[0].name);
    saveState(); renderMaterialsBar(); renderOrderInputs(); renderGroupPills(); renderPatternLibrary(); runAndRenderNesting();
    showToast('Reset to default HT204 & HT202 products');
  });

  document.getElementById('btn-run-optimizer').addEventListener('click', () => runRollWidthOptimizer(switchTab));
  document.getElementById('opt-fabric-select').addEventListener('change', () => runRollWidthOptimizer(switchTab));

  // ==================== AI & PYTHON BACKEND FEATURES ====================
  document.getElementById('btn-ai-order')?.addEventListener('click', async () => {
    const text = document.getElementById('in-ai-order').value.trim();
    if (!text) return showToast('Enter an order in Arabic or English first');
    if (!state.apiAvailable) return showToast('Start the Python Docker backend to use AI features');
    showToast('AI parsing order...');
    try {
      const resp = await fetch('/api/ai/parse-order', {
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
    return {
      rollWidthCm: state.rollWidthCm,
      truePoly: state.truePoly,
      allow180Global: state.allow180Global,
      orderItems: structuredClone(state.orderItems),
      baseline: {
        waste: res.waste,
        utilization: res.utilization,
        totalMeters,
        markerMeters: res.markerLengthCm / 100,
        layers: res.layers,
        costEgp: Math.round(totalMeters * state.costPerMeter)
      }
    };
  }

  function simulateEdits(edits, mode, groupKey) {
    const savedOrders = state.orderItems;
    const tempOrders = structuredClone(savedOrders);
    if (Array.isArray(edits.orderUpdates)) {
      for (const upd of edits.orderUpdates) {
        const item = tempOrders.find(o => o.product === upd.product);
        if (item && Number.isFinite(Number(upd.setsPerLayer))) {
          item.setsPerLayer = Math.max(1, Math.min(20, Math.round(Number(upd.setsPerLayer))));
        }
      }
    }
    const wCm = Math.max(80, Math.min(260, Math.round(Number(edits.rollWidthCm ?? state.rollWidthCm))));
    const truePoly = typeof edits.truePoly === 'boolean' ? edits.truePoly : state.truePoly;
    const allow180 = typeof edits.allow180Global === 'boolean' ? edits.allow180Global : state.allow180Global;

    let sim;
    try {
      state.orderItems = tempOrders;
      sim = nestBatch(mode, groupKey, wCm, state.selvageCm, state.spacingCm, truePoly, allow180, { quality: 'fast' });
    } finally {
      state.orderItems = savedOrders;
    }

    const totalMeters = sim.totalRollLengthCm / 100;
    return {
      placedCount: sim.placed.length,
      unfitCount: sim.unfitCount,
      wastePct: Number(sim.waste.toFixed(2)),
      utilizationPct: Number(sim.utilization.toFixed(2)),
      totalMeters: Number(totalMeters.toFixed(2)),
      markerMeters: Number((sim.markerLengthCm / 100).toFixed(2)),
      layers: sim.layers,
      costEgp: Math.round(totalMeters * state.costPerMeter),
      edits: {
        rollWidthCm: wCm,
        truePoly,
        allow180Global: allow180,
        orderUpdates: edits.orderUpdates || []
      }
    };
  }

  function generateVerifiedCandidates(res) {
    const mode = res.mode;
    const groupKey = res.groupKey;
    const baseWaste = res.waste;
    const baseCost = Math.round((res.totalRollLengthCm / 100) * state.costPerMeter);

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
      if (wasteSaved >= 0.2 || costSaved >= 10) {
        trials.push({ labelAr, wasteSaved, costSaved, ...out });
      }
    };

    // 1. Same roll width: test truePoly + allow180 (if non-nap) and setsPerLayer 1..6
    if (!state.truePoly || (!hasDirectionalNap && !state.allow180Global)) {
      tryAdd('تفعيل التعشيق الحقيقي للمنحنيات والقلب 180° على نفس عرض التوب', {
        rollWidthCm: state.rollWidthCm,
        truePoly: true,
        allow180Global: bestAllow180,
        orderUpdates: []
      });
    }

    if (involvedProds.length === 1) {
      const prod = involvedProds[0];
      for (const sets of [1, 2, 3, 4, 5, 6]) {
        tryAdd(`تعديل عدد الأطقم في الرقة لـ ${prod} إلى ${sets} على عرض توب ${state.rollWidthCm} سم`, {
          rollWidthCm: state.rollWidthCm,
          truePoly: true,
          allow180Global: bestAllow180,
          orderUpdates: [{ product: prod, setsPerLayer: sets }]
        });
      }
    } else if (involvedProds.length > 1) {
      for (const sets of [2, 3, 4, 5]) {
        tryAdd(`توحيد عدد الأطقم في الرقة إلى ${sets} لكل المنتجات على عرض توب ${state.rollWidthCm} سم`, {
          rollWidthCm: state.rollWidthCm,
          truePoly: true,
          allow180Global: bestAllow180,
          orderUpdates: involvedProds.map(p => ({ product: p, setsPerLayer: sets }))
        });
      }
      for (const prod of involvedProds.slice(0, 3)) {
        const cur = getOrderItem(prod)?.setsPerLayer || 3;
        for (const sets of [cur - 1, cur + 1, cur + 2]) {
          if (sets < 1 || sets > 8 || sets === cur) continue;
          tryAdd(`تعديل عدد الأطقم في الرقة لـ ${prod} إلى ${sets}`, {
            rollWidthCm: state.rollWidthCm,
            truePoly: true,
            allow180Global: bestAllow180,
            orderUpdates: [{ product: prod, setsPerLayer: sets }]
          });
        }
      }
    }

    // 2. Test standard supplier roll widths with current sets & best same-width sets
    const bestSameWidth = [...trials].sort((a, b) => a.wastePct - b.wastePct || a.costEgp - b.costEgp)[0];
    const widthOptions = [140, 145, 150, 155, 160, 170, 180];
    for (const wCm of widthOptions) {
      if (wCm === state.rollWidthCm) continue;
      tryAdd(`تغيير عرض التوب إلى ${wCm} سم`, {
        rollWidthCm: wCm,
        truePoly: true,
        allow180Global: bestAllow180,
        orderUpdates: []
      });
      if (bestSameWidth && bestSameWidth.edits.orderUpdates.length > 0) {
        tryAdd(`تغيير عرض التوب إلى ${wCm} سم مع تعديل عدد الأطقم في الرقة`, {
          rollWidthCm: wCm,
          truePoly: true,
          allow180Global: bestAllow180,
          orderUpdates: bestSameWidth.edits.orderUpdates
        });
      }
    }

    trials.sort((a, b) => (a.wastePct - b.wastePct) || (a.costEgp - b.costEgp));

    const picked = [];
    const sameW = trials.find(t => t.edits.rollWidthCm === state.rollWidthCm);
    if (sameW) picked.push(sameW);
    for (const t of trials) {
      if (picked.length >= 4) break;
      if (!picked.includes(t)) picked.push(t);
    }

    return picked.map((t, idx) => ({
      id: `cand_${idx + 1}`,
      descriptionAr: t.labelAr,
      sameRollWidth: t.edits.rollWidthCm === state.rollWidthCm,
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
    if (appliedEdits.rollWidthCm !== beforeSnap.rollWidthCm) {
      lines.push(`تغيير عرض التوب من ${beforeSnap.rollWidthCm} سم إلى ${appliedEdits.rollWidthCm} سم`);
    }
    if (appliedEdits.truePoly && !beforeSnap.truePoly) {
      lines.push('تفعيل التعشيق الحقيقي للمنحنيات لتداخل القطع وتقليل الفراغات');
    }
    if (appliedEdits.allow180Global !== beforeSnap.allow180Global) {
      lines.push(appliedEdits.allow180Global ? 'السماح بقلب القطع 180 درجة لتقليل الفاقد' : 'قفل اتجاه القص على 0 درجة للحفاظ على اتجاه الوبرة');
    }
    for (const upd of (appliedEdits.orderUpdates || [])) {
      const prev = beforeSnap.orderItems.find(o => o.product === upd.product);
      if (prev && prev.setsPerLayer !== upd.setsPerLayer) {
        lines.push(`تغيير عدد الأطقم في الرقة للمنتج ${upd.product} من ${prev.setsPerLayer} إلى ${upd.setsPerLayer}`);
      }
    }
    return lines;
  }

  function applyAiEditsToState(edits) {
    state.rollWidthCm = Math.max(80, Math.min(260, Math.round(Number(edits.rollWidthCm ?? state.rollWidthCm))));
    state.truePoly = typeof edits.truePoly === 'boolean' ? edits.truePoly : state.truePoly;
    state.allow180Global = typeof edits.allow180Global === 'boolean' ? edits.allow180Global : state.allow180Global;

    const widthEl = document.getElementById('in-roll-width');
    const polyEl = document.getElementById('chk-true-poly');
    const allowEl = document.getElementById('chk-allow-180');
    if (widthEl) widthEl.value = String(state.rollWidthCm);
    if (polyEl) polyEl.checked = state.truePoly;
    if (allowEl) allowEl.checked = state.allow180Global;

    if (Array.isArray(edits.orderUpdates)) {
      for (const upd of edits.orderUpdates) {
        const item = getOrderItem(upd.product);
        if (item && Number.isFinite(Number(upd.setsPerLayer))) {
          item.setsPerLayer = Math.max(1, Math.min(20, Math.round(Number(upd.setsPerLayer))));
        }
      }
    }

    syncRollLabels();
    saveState();
    renderOrderInputs();
    renderGroupPills();
    runAndRenderNesting();
  }

  function restoreAiUndoSnapshot() {
    if (!aiUndoSnapshot) return;
    const snap = aiUndoSnapshot;
    aiUndoSnapshot = null;

    state.rollWidthCm = snap.rollWidthCm;
    state.truePoly = snap.truePoly;
    state.allow180Global = snap.allow180Global;
    state.orderItems = structuredClone(snap.orderItems);

    const widthEl = document.getElementById('in-roll-width');
    const polyEl = document.getElementById('chk-true-poly');
    const allowEl = document.getElementById('chk-allow-180');
    if (widthEl) widthEl.value = String(state.rollWidthCm);
    if (polyEl) polyEl.checked = state.truePoly;
    if (allowEl) allowEl.checked = state.allow180Global;

    syncRollLabels();
    saveState();
    renderOrderInputs();
    renderGroupPills();
    runAndRenderNesting();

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
    if (!state.apiAvailable) return showToast('يرجى تشغيل الخادم لاستخدام توصيات الذكاء الاصطناعي');

    const btn = document.getElementById('btn-ai-advise');
    if (btn) btn.disabled = true;
    showToast('جاري تحليل هالك القص وتجربة أفضل التعديلات...');

    try {
      const beforeSnap = captureAiSnapshot(r);
      const candidates = generateVerifiedCandidates(r);

      const resp = await fetch('/api/ai/advise-waste', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: r.label,
          rollWidthCm: r.rollWidthCm,
          markerLengthCm: r.markerLengthCm,
          totalRollLengthCm: r.totalRollLengthCm,
          layers: r.layers,
          setsSummary: r.setsSummary,
          utilizationPct: Number(r.utilization.toFixed(2)),
          wastePct: Number(r.waste.toFixed(2)),
          costPerMeterEgp: state.costPerMeter,
          totalCostEgp: beforeSnap.baseline.costEgp,
          candidates
        })
      });
      const data = await resp.json();
      if (!resp.ok) return showToast(data.detail || 'تعذر تحليل هالك القص');

      // Choose verified candidate selected by Gemini (or best verified candidate if AI chose null despite clear savings)
      let chosen = null;
      if (data.chosenCandidateId) {
        chosen = candidates.find(c => c.id === data.chosenCandidateId) || null;
      }
      if (!chosen && data.edits && typeof data.edits === 'object') {
        const sim = simulateEdits(data.edits, r.mode, r.groupKey);
        if (sim.placedCount > 0 && (sim.wastePct < beforeSnap.baseline.waste - 0.1 || sim.costEgp < beforeSnap.baseline.costEgp - 5)) {
          chosen = { edits: sim.edits };
        }
      }
      if (!chosen && candidates.length > 0) {
        chosen = candidates[0];
      }

      const compareBar = document.getElementById('ai-compare-bar');
      if (chosen && chosen.edits) {
        const appliedLines = describeAppliedEditsAr(beforeSnap, chosen.edits);
        if (appliedLines.length > 0) {
          aiUndoSnapshot = beforeSnap;
          applyAiEditsToState(chosen.edits);

          const after = state.lastResult;
          const afterMeters = after.totalRollLengthCm / 100;
          const afterCost = Math.round(afterMeters * state.costPerMeter);
          const wasteDiff = beforeSnap.baseline.waste - after.waste;
          const costDiff = beforeSnap.baseline.costEgp - afterCost;

          document.getElementById('ai-before-stats').textContent =
            `الهالك ${beforeSnap.baseline.waste.toFixed(1)}% · الاستفادة ${beforeSnap.baseline.utilization.toFixed(1)}% · ${beforeSnap.baseline.totalMeters.toFixed(2)} م · ${beforeSnap.baseline.costEgp.toLocaleString()} ج.م`;
          document.getElementById('ai-after-stats').textContent =
            `الهالك ${after.waste.toFixed(1)}% · الاستفادة ${after.utilization.toFixed(1)}% · ${afterMeters.toFixed(2)} م · ${afterCost.toLocaleString()} ج.م`;

          const badgeParts = [];
          if (wasteDiff > 0.05) badgeParts.push(`تقليل الهالك ${wasteDiff.toFixed(1)}%`);
          if (costDiff > 0) badgeParts.push(`توفير ${costDiff.toLocaleString()} ج.م`);
          document.getElementById('ai-savings-badge').textContent =
            badgeParts.length > 0 ? badgeParts.join(' · ') : 'تم تطبيق التعديل المقترح';

          const appliedUl = document.getElementById('ai-applied-list');
          appliedUl.replaceChildren(...appliedLines.map(line => {
            const li = document.createElement('li');
            li.textContent = line;
            return li;
          }));
          compareBar?.classList.remove('hidden');
          showToast('تم تنفيذ تعديلات الذكاء الاصطناعي — يمكنك مراجعة النتيجة أو التراجع');
        } else {
          compareBar?.classList.add('hidden');
        }
      } else {
        aiUndoSnapshot = null;
        compareBar?.classList.add('hidden');
      }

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
    } catch (_) {
      showToast('تعذر الاتصال بالخادم');
    } finally {
      if (btn) btn.disabled = false;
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
      const resp = await fetch('/api/ai/read-pattern', { method: 'POST', body: fd });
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
  if (!msg || msg.type !== 'psf-state-updated') return;
  const ts = Number(msg.ts || Date.now());
  if (ts <= lastSyncedTs) return;
  lastSyncedTs = ts;

  let nextDb = null;
  if (state.apiAvailable) {
    try {
      const resp = await fetch('/api/state');
      if (resp.ok) nextDb = await resp.json();
    } catch (_) {}
  }
  if (!nextDb && msg.state && Array.isArray(msg.state.patterns)) {
    nextDb = msg.state;
  }
  if (!nextDb) {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && Array.isArray(saved.patterns)) nextDb = saved;
    } catch (_) {}
  }
  if (!nextDb) return;

  if (Array.isArray(nextDb.materials) && nextDb.materials.length > 0) state.materials = nextDb.materials;
  if (Array.isArray(nextDb.patterns)) state.patterns = nextDb.patterns;
  if (Array.isArray(nextDb.orderItems)) state.orderItems = nextDb.orderItems;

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
      const ch = new BroadcastChannel('psf_sync_channel');
      ch.onmessage = ev => { handleExternalSync(ev.data); };
    } catch (_) {}
  }

  window.addEventListener('storage', ev => {
    if (ev.key === 'psf_theme' && ev.newValue) {
      document.documentElement.classList.toggle('dark', ev.newValue === 'dark');
      syncThemeToggleUI();
      runAndRenderNesting();
      return;
    }
    if (ev.key !== 'psf_sync_event' || !ev.newValue) return;
    try {
      handleExternalSync(JSON.parse(ev.newValue));
    } catch (_) {}
  });
}

async function init() {
  await loadInitialData();
  bindEvents();
  setupPatternCutSyncListener();
  syncThemeToggleUI();
  renderMaterialsBar();
  applyMaterialToRollControls(state.activeFabric);
  syncRollLabels();
  renderOrderInputs();
  renderGroupPills();
  runAndRenderNesting();
  window.lucide?.createIcons();
}

init();
