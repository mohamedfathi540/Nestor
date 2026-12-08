import { state, defaults, PALETTE, loadInitialData, saveState, getOrderItem, getMaterialObj } from './state.js';
import { setDigitizerImage, processDigitizerPhoto } from './digitizer.js';
import { downloadBlob, exportSVG, exportDXF, exportCSV, exportFullSummaryCSV } from './exporters.js';
import {
  showToast, syncRollLabels, renderOrderInputs, renderGroupPills,
  runAndRenderNesting, renderMaterialsBar, renderPatternLibrary,
  runRollWidthOptimizer, renderFullSummary,
  applyMaterialToRollControls, setEditMaterialHandler
} from './renderer.js';

let editingMaterialName = null;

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
  const nameInput = document.getElementById('mat-name');

  if (materialName) {
    const mat = state.materials.find(m => m.name === materialName) || getMaterialObj(materialName);
    editingMaterialName = materialName;
    if (titleEl) titleEl.textContent = 'Edit Fabric Material';
    if (saveBtn) saveBtn.textContent = 'Update Material';
    nameInput.value = mat.name;
    document.getElementById('mat-width').value = mat.defaultWidthCm ?? state.rollWidthCm;
    document.getElementById('mat-cost').value = mat.costPerMeter ?? state.costPerMeter;
    document.getElementById('mat-allow180').checked = mat.allow180 !== false;
  } else {
    editingMaterialName = null;
    if (titleEl) titleEl.textContent = 'Add New Fabric Material';
    if (saveBtn) saveBtn.textContent = 'Save Material';
    nameInput.value = '';
    document.getElementById('mat-width').value = state.rollWidthCm;
    document.getElementById('mat-cost').value = state.costPerMeter;
    document.getElementById('mat-allow180').checked = true;
  }
  document.getElementById('material-modal').classList.remove('hidden');
  nameInput.focus();
}

function closeMaterialModal() {
  editingMaterialName = null;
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

  document.getElementById('btn-open-material-modal').addEventListener('click', () => openMaterialModal());
  document.getElementById('btn-lib-add-material').addEventListener('click', () => openMaterialModal());
  document.getElementById('btn-edit-roll-material').addEventListener('click', () => {
    const selected = document.getElementById('in-roll-material').value || state.activeFabric;
    if (!selected) return showToast('No fabric material selected');
    openMaterialModal(selected);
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
  document.getElementById('btn-run-nest').addEventListener('click', () => { renderGroupPills(); runAndRenderNesting(); showToast('Marker optimized'); });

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

    state.patterns.push({
      id: `${prod}-${state.patterns.length + 1}`, name, product: prod, fabric, widthCm: w, heightCm: h,
      qtyPerUnit: qty, orientation: orient, allow180, color: PALETTE[state.patterns.length % PALETTE.length], poly: state.digitizerPoly
    });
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
        }
      } catch (_) { showToast('Invalid JSON file'); }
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

  document.getElementById('btn-ai-advise')?.addEventListener('click', async () => {
    const r = state.lastResult;
    if (!r) return;
    if (!state.apiAvailable) return showToast('Start the Python Docker backend to use AI Advisor');
    showToast('AI analyzing cutting waste...');
    try {
      const resp = await fetch('/api/ai/advise-waste', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: r.label, rollWidthCm: r.rollWidthCm, markerLengthCm: r.markerLengthCm,
          totalRollLengthCm: r.totalRollLengthCm, layers: r.layers, setsSummary: r.setsSummary,
          utilizationPct: r.utilization, wastePct: r.waste, costPerMeterEgp: state.costPerMeter
        })
      });
      const data = await resp.json();
      if (!resp.ok) return showToast(data.detail || 'AI Advisor failed');
      document.getElementById('ai-advisor-headline').textContent = data.headline || '';
      const tipsEl = document.getElementById('ai-advisor-tips');
      tipsEl.replaceChildren(...(data.tips || []).map(t => {
        const li = document.createElement('li');
        li.textContent = String(t);
        return li;
      }));
      document.getElementById('ai-advisor-box').classList.remove('hidden');
      window.lucide?.createIcons();
    } catch (_) { showToast('Could not reach AI backend'); }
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

async function init() {
  await loadInitialData();
  bindEvents();
  renderMaterialsBar();
  applyMaterialToRollControls(state.activeFabric);
  syncRollLabels();
  renderOrderInputs();
  renderGroupPills();
  runAndRenderNesting();
  window.lucide?.createIcons();
}

init();
