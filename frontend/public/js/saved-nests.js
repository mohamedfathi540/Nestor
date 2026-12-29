import { apiFetch, extractErrorMessage, getSavedNestsKey, isAuthenticated } from './auth.js?v=20261219a';
import { state } from './state.js?v=20261219a';
import { calculateWeightCost } from './cost-calculator.js?v=20261215l';
import { buildMarkerPreviewSVGString, printMarker1to1, printSavedNestSheet } from './exporters.js?v=20261219a';

let _callbacks = {};
let _modalState = { mode: 'create', recordId: null };
let _pendingDeleteId = null;
let _listenersBound = false;

export function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function suggestNextVersionName(originalName) {
  const raw = String(originalName || 'Saved Nest').trim();
  const match = raw.match(/^(.*?)\s*\(v(\d+)\)\s*$/i);
  const base = (match ? match[1] : raw).trim() || 'Saved Nest';
  let maxVer = match ? Math.max(1, parseInt(match[2], 10) || 1) : 1;
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escapedBase}\\s*\\(v(\\d+)\\)$`, 'i');
  for (const item of (state.savedNests || [])) {
    const nm = String(item?.name || '').trim();
    const m = nm.match(re);
    if (m) {
      const v = parseInt(m[1], 10) || 1;
      if (v > maxVer) maxVer = v;
    }
  }
  return `${base} (v${maxVer + 1})`.slice(0, 120);
}

function resolveLiveDirectionMark(pat) {
  if (!pat) return '';
  const valid = ['up', 'down', 'left', 'right'];
  const patterns = Array.isArray(state.patterns) ? state.patterns : [];
  const live =
    (pat.id ? patterns.find((x) => x && x.id === pat.id) : null) ||
    (pat.product && pat.name ? patterns.find((x) => x && x.product === pat.product && x.name === pat.name) : null);
  if (live) return valid.includes(live.directionMark) ? live.directionMark : '';
  return valid.includes(pat.directionMark) ? pat.directionMark : '';
}

export function serializeNestResultSnapshot(res, badgeText = null) {
  if (!res || !Array.isArray(res.placed)) return null;
  const resolvedBadge =
    badgeText ||
    document.getElementById('marker-engine-badge')?.textContent?.trim() ||
    res.badgeText ||
    res.engine ||
    'Saved Marker';

  const placedProducts = new Set((res.placed || []).map((it) => it?.pattern?.product).filter(Boolean));
  const relevantOrderItems = (state.orderItems || [])
    .filter((o) => placedProducts.size === 0 || placedProducts.has(o.product))
    .map((o) => ({ ...o }));

  return {
    mode: res.mode === 'fabric' ? 'fabric' : 'product',
    groupKey: String(res.groupKey || ''),
    label: String(res.label || res.groupKey || 'Marker'),
    rollWidthCm: Number(res.rollWidthCm) || state.rollWidthCm || 150,
    usableW: Number(res.usableW) || Math.max(10, (Number(res.rollWidthCm) || 150) - 2 * (Number(res.selvageCm) || 0)),
    selvageCm: Number.isFinite(Number(res.selvageCm)) ? Number(res.selvageCm) : state.selvageCm,
    spacingCm: Number.isFinite(Number(res.spacingCm)) ? Number(res.spacingCm) : state.spacingCm,
    markerLengthCm: Number(res.markerLengthCm) || 0,
    totalRollLengthCm: Number(res.totalRollLengthCm) || 0,
    layers: Math.max(1, Number(res.layers) || 1),
    unitsCut: Math.max(0, Number(res.unitsCut) || 0),
    setsSummary: String(res.setsSummary || ''),
    utilization: Number(res.utilization) || 0,
    waste: Number(res.waste) || 0,
    unfitCount: Number(res.unfitCount) || 0,
    badgeText: String(resolvedBadge),
    metersPerKg: Number(res.metersPerKg) || Number(state.metersPerKg) || 3.0,
    costPerKg: Number.isFinite(Number(res.costPerKg)) ? Number(res.costPerKg) : Number(state.costPerKg) || 180,
    nestContext: {
      orderItems: relevantOrderItems,
      layoutMode: res.mode === 'fabric' ? 'fabric' : 'product',
      activeProduct: res.mode === 'product' ? String(res.groupKey || state.activeProduct || '') : String(state.activeProduct || ''),
      activeFabric: res.mode === 'fabric' ? String(res.groupKey || state.activeFabric || '') : String(state.activeFabric || ''),
      truePoly: Boolean(state.truePoly),
      allow180Global: Boolean(state.allow180Global),
      allow90Global: Boolean(state.allow90Global),
      allowMirrorGlobal: Boolean(state.allowMirrorGlobal),
      groupByProduct: Boolean(state.groupByProduct),
      largePartsAtEdges: Boolean(state.largePartsAtEdges),
      rectSnap: state.rectSnap !== false,
      handTracingMode: Boolean(state.handTracingMode),
    },
    placed: res.placed.map((it) => {
      const p = it.pattern || {};
      return {
        xCm: Number(it.xCm) || 0,
        yCm: Number(it.yCm) || 0,
        angle: Number(it.angle) || 0,
        mirror: Boolean(it.mirror),
        pattern: {
          id: String(p.id || ''),
          name: String(p.name || p.id || 'Part'),
          product: String(p.product || ''),
          fabric: String(p.fabric || ''),
          widthCm: Number(p.widthCm) || 10,
          heightCm: Number(p.heightCm) || 10,
          qtyPerUnit: Math.max(1, Number(p.qtyPerUnit) || 1),
          orientation: p.orientation === 'vertical' ? 'vertical' : 'horizontal',
          allow180: p.allow180 !== false,
          pairOpposite: Boolean(p.pairOpposite),
          directionMark: resolveLiveDirectionMark(p),
          color: typeof p.color === 'string' ? p.color : '#2563eb',
          poly: Array.isArray(p.poly) && p.poly.length >= 3
            ? p.poly.map((pt) => [Number(pt?.[0]) || 0, Number(pt?.[1]) || 0])
            : [[0, 0], [1, 0], [1, 1], [0, 1]],
        },
      };
    }),
  };
}

export function hydrateSavedNestResult(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const placed = Array.isArray(raw.placed)
    ? raw.placed
        .filter((it) => it && it.pattern)
        .map((it) => ({
          xCm: Number(it.xCm) || 0,
          yCm: Number(it.yCm) || 0,
          angle: Number(it.angle) || 0,
          mirror: Boolean(it.mirror),
          pattern: {
            ...it.pattern,
            widthCm: Number(it.pattern.widthCm) || 10,
            heightCm: Number(it.pattern.heightCm) || 10,
            directionMark: resolveLiveDirectionMark(it.pattern),
            poly: Array.isArray(it.pattern.poly) && it.pattern.poly.length >= 3
              ? it.pattern.poly
              : [[0, 0], [1, 0], [1, 1], [0, 1]],
          },
        }))
    : [];

  return {
    mode: raw.mode === 'fabric' ? 'fabric' : 'product',
    groupKey: String(raw.groupKey || ''),
    label: String(raw.label || raw.groupKey || 'Saved Marker'),
    rollWidthCm: Number(raw.rollWidthCm) || 150,
    usableW: Number(raw.usableW) || 146,
    selvageCm: Number.isFinite(Number(raw.selvageCm)) ? Number(raw.selvageCm) : 2.0,
    spacingCm: Number.isFinite(Number(raw.spacingCm)) ? Number(raw.spacingCm) : 0.4,
    markerLengthCm: Number(raw.markerLengthCm) || 0,
    totalRollLengthCm: Number(raw.totalRollLengthCm) || 0,
    layers: Math.max(1, Number(raw.layers) || 1),
    unitsCut: Math.max(0, Number(raw.unitsCut) || 0),
    setsSummary: String(raw.setsSummary || ''),
    utilization: Number(raw.utilization) || 0,
    waste: Number(raw.waste) || 0,
    unfitCount: Number(raw.unfitCount) || 0,
    badgeText: String(raw.badgeText || 'Saved Result'),
    metersPerKg: Number(raw.metersPerKg) || state.metersPerKg || 3.0,
    costPerKg: Number.isFinite(Number(raw.costPerKg)) ? Number(raw.costPerKg) : state.costPerKg || 180,
    nestContext: raw.nestContext && typeof raw.nestContext === 'object' ? raw.nestContext : null,
    placed,
  };
}

function saveLocalFallback(items) {
  try {
    localStorage.setItem(getSavedNestsKey(), JSON.stringify(items));
  } catch (_) {}
}

function loadLocalFallback() {
  try {
    const raw = localStorage.getItem(getSavedNestsKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

export async function loadSavedNests() {
  if (state.apiAvailable && isAuthenticated()) {
    try {
      const resp = await apiFetch('/api/saved-nests', { method: 'GET' });
      if (resp.ok) {
        const data = await resp.json();
        state.savedNests = Array.isArray(data?.items) ? data.items : [];
        saveLocalFallback(state.savedNests);
        updateSavedNestsNavBadge();
        return state.savedNests;
      }
    } catch (err) {
      if (err?.status === 401) return [];
    }
  }
  state.savedNests = loadLocalFallback();
  updateSavedNestsNavBadge();
  return state.savedNests;
}

export async function createSavedNestRecord({ name, savedDate, notes, result }) {
  const payload = {
    name: String(name || '').trim().slice(0, 120),
    savedDate: savedDate || getTodayDateStr(),
    notes: String(notes || '').trim().slice(0, 4000),
    result,
  };

  if (state.apiAvailable && isAuthenticated()) {
    const resp = await apiFetch('/api/saved-nests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(extractErrorMessage(data, 'Failed to save nesting result'));
    }
    state.savedNests = [data, ...state.savedNests.filter((x) => x.id !== data.id)];
    saveLocalFallback(state.savedNests);
    updateSavedNestsNavBadge();
    return data;
  }

  const nowIso = new Date().toISOString();
  const localItem = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: payload.name,
    savedDate: payload.savedDate,
    notes: payload.notes,
    result: payload.result,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.savedNests = [localItem, ...state.savedNests];
  saveLocalFallback(state.savedNests);
  updateSavedNestsNavBadge();
  return localItem;
}

export async function updateSavedNestRecord(id, patch) {
  const body = {};
  if (patch.name !== undefined) body.name = String(patch.name).trim().slice(0, 120);
  if (patch.savedDate !== undefined) body.savedDate = String(patch.savedDate).trim();
  if (patch.notes !== undefined) body.notes = String(patch.notes).trim().slice(0, 4000);
  if (patch.result !== undefined) body.result = patch.result;

  if (state.apiAvailable && isAuthenticated()) {
    const resp = await apiFetch(`/api/saved-nests/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(extractErrorMessage(data, 'Failed to update saved nesting result'));
    }
    state.savedNests = state.savedNests.map((x) => (x.id === id ? data : x));
    saveLocalFallback(state.savedNests);
    updateSavedNestsNavBadge();
    return data;
  }

  let updated = null;
  const nowIso = new Date().toISOString();
  state.savedNests = state.savedNests.map((item) => {
    if (item.id !== id) return item;
    updated = {
      ...item,
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.savedDate !== undefined ? { savedDate: body.savedDate } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.result !== undefined ? { result: body.result } : {}),
      updatedAt: nowIso,
    };
    return updated;
  });
  saveLocalFallback(state.savedNests);
  updateSavedNestsNavBadge();
  return updated;
}

export async function deleteSavedNestRecord(id) {
  if (state.apiAvailable && isAuthenticated()) {
    const resp = await apiFetch(`/api/saved-nests/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!resp.ok && resp.status !== 404) {
      const data = await resp.json().catch(() => null);
      throw new Error(extractErrorMessage(data, 'Failed to delete saved nesting result'));
    }
  }
  state.savedNests = state.savedNests.filter((x) => x.id !== id);
  if (state.activeSavedNestId === id) {
    state.activeSavedNestId = null;
    renderActiveSavedBanner();
  }
  saveLocalFallback(state.savedNests);
  updateSavedNestsNavBadge();
}

export function getActiveSavedNest() {
  if (!state.activeSavedNestId) return null;
  return state.savedNests.find((x) => x.id === state.activeSavedNestId) || null;
}

export function updateSavedNestsNavBadge() {
  const badge = document.getElementById('nav-saved-nests-count');
  if (!badge) return;
  const count = Array.isArray(state.savedNests) ? state.savedNests.length : 0;
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
}

export function renderActiveSavedBanner() {
  const banner = document.getElementById('active-saved-nest-banner');
  if (!banner) return;
  const active = getActiveSavedNest();
  if (!active) {
    banner.classList.add('hidden');
    return;
  }

  banner.classList.remove('hidden');
  const nameEl = document.getElementById('active-saved-nest-name');
  const dateEl = document.getElementById('active-saved-nest-date');
  const notesWrap = document.getElementById('active-saved-nest-notes-wrap');
  const notesEl = document.getElementById('active-saved-nest-notes');

  if (nameEl) nameEl.textContent = active.name || 'Saved Nesting';
  if (dateEl) dateEl.textContent = active.savedDate || '';

  const notesText = String(active.notes || '').trim();
  if (notesWrap && notesEl) {
    if (notesText) {
      notesEl.textContent = notesText;
      notesEl.classList.remove('italic', 'text-slate-400');
      notesEl.classList.add('text-slate-700');
    } else {
      notesEl.textContent = 'No notes yet — click "Edit Info & Notes" to add notes over this nesting result.';
      notesEl.classList.add('italic', 'text-slate-400');
      notesEl.classList.remove('text-slate-700');
    }
  }
  window.lucide?.createIcons();
}

export function openSaveNestModal({ mode = 'create', record = null } = {}) {
  const modal = document.getElementById('save-nest-modal');
  if (!modal) return;

  const titleEl = document.getElementById('save-nest-modal-title');
  const confirmLbl = document.getElementById('lbl-confirm-save-nest');
  const summaryBar = document.getElementById('save-nest-summary-bar');
  const nameIn = document.getElementById('in-save-nest-name');
  const dateIn = document.getElementById('in-save-nest-date');
  const notesIn = document.getElementById('in-save-nest-notes');
  const errEl = document.getElementById('save-nest-error');

  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }

  if (mode === 'edit' && record) {
    _modalState = { mode: 'edit', recordId: record.id, sourceRecord: null };
    if (titleEl) titleEl.textContent = 'Edit Saved Result & Notes';
    if (confirmLbl) confirmLbl.textContent = 'Save Changes';
    if (nameIn) nameIn.value = record.name || '';
    if (dateIn) dateIn.value = record.savedDate || getTodayDateStr();
    if (notesIn) notesIn.value = record.notes || '';

    const r = record.result || {};
    if (summaryBar) {
      summaryBar.textContent =
        `${r.label || r.groupKey || 'Marker'} · ${(Number(r.markerLengthCm) || 0).toFixed(1)} × ${r.rollWidthCm || 150} cm · ${r.layers || 1} layers · Util ${(Number(r.utilization) || 0).toFixed(1)}%`;
    }
  } else if (mode === 'version' && record) {
    const useLive = state.activeSavedNestId === record.id && state.lastResult && Array.isArray(state.lastResult.placed) && state.lastResult.placed.length > 0;
    const r = useLive ? state.lastResult : record.result;
    if (!r || !Array.isArray(r.placed) || r.placed.length === 0) {
      _callbacks.showToast?.('No nesting result available to save as a new version');
      return;
    }
    _modalState = { mode: 'version', recordId: record.id, sourceRecord: useLive ? null : record };
    if (titleEl) titleEl.textContent = 'Save New Version of Saved Nest';
    if (confirmLbl) confirmLbl.textContent = 'Save New Version';
    if (nameIn) nameIn.value = suggestNextVersionName(record.name);
    if (dateIn) dateIn.value = getTodayDateStr();
    if (notesIn) notesIn.value = record.notes || '';

    if (summaryBar) {
      summaryBar.textContent =
        `New version from "${record.name}" · ${(Number(r.markerLengthCm) || 0).toFixed(1)} × ${r.rollWidthCm || 150} cm · ${r.layers || 1} layers · Util ${(Number(r.utilization) || 0).toFixed(1)}%`;
    }
  } else {
    const r = state.lastResult;
    if (!r || !Array.isArray(r.placed) || r.placed.length === 0) {
      _callbacks.showToast?.('Run a nesting layout first before saving');
      return;
    }
    _modalState = { mode: 'create', recordId: null, sourceRecord: null };
    if (titleEl) titleEl.textContent = 'Save Nesting Result';
    if (confirmLbl) confirmLbl.textContent = 'Save Result';
    const suggestedName = r.label || r.groupKey || 'Nesting Result';
    if (nameIn) nameIn.value = suggestedName;
    if (dateIn) dateIn.value = getTodayDateStr();
    if (notesIn) notesIn.value = '';

    if (summaryBar) {
      summaryBar.textContent =
        `${r.label || r.groupKey || 'Marker'} · ${(Number(r.markerLengthCm) || 0).toFixed(1)} × ${r.rollWidthCm || 150} cm · ${r.layers || 1} layers · Util ${(Number(r.utilization) || 0).toFixed(1)}%`;
    }
  }

  modal.classList.remove('hidden');
  window.lucide?.createIcons();
  setTimeout(() => {
    nameIn?.focus();
    nameIn?.select();
  }, 40);
}

function closeSaveNestModal() {
  document.getElementById('save-nest-modal')?.classList.add('hidden');
}

function reconstructOrderItemsFromSaved(hydrated) {
  const ctxOrders = hydrated?.nestContext?.orderItems;
  if (Array.isArray(ctxOrders) && ctxOrders.length > 0) {
    return ctxOrders.map((o) => ({ ...o }));
  }
  const layers = Math.max(1, Number(hydrated?.layers) || 1);
  const byProdPart = new Map();
  for (const it of (hydrated?.placed || [])) {
    const p = it?.pattern;
    if (!p || !p.product) continue;
    if (!byProdPart.has(p.product)) byProdPart.set(p.product, new Map());
    const pMap = byProdPart.get(p.product);
    const key = p.id || p.name || 'part';
    const cur = pMap.get(key) || { count: 0, qtyPerUnit: Math.max(1, Number(p.qtyPerUnit) || 1) };
    cur.count += 1;
    pMap.set(key, cur);
  }
  const out = [];
  for (const [product, pMap] of byProdPart.entries()) {
    let setsPerLayer = 1;
    for (const info of pMap.values()) {
      const est = Math.max(1, Math.round(info.count / info.qtyPerUnit));
      if (est > setsPerLayer) setsPerLayer = est;
    }
    out.push({
      product,
      targetUnits: layers * setsPerLayer,
      setsPerLayer,
      layerMode: 'auto',
      manualLayers: layers,
      bulkTogether: false,
      bulkBlocks: 2,
    });
  }
  return out;
}

function captureCurrentWorkspaceSnapshot() {
  return {
    orderItems: (state.orderItems || []).map((o) => ({ ...o })),
    layoutMode: state.layoutMode,
    activeProduct: state.activeProduct,
    activeFabric: state.activeFabric,
    orderFabricFilter: state.orderFabricFilter || '',
    rollWidthCm: state.rollWidthCm,
    selvageCm: state.selvageCm,
    spacingCm: state.spacingCm,
    metersPerKg: state.metersPerKg,
    costPerKg: state.costPerKg,
    truePoly: Boolean(state.truePoly),
    allow180Global: Boolean(state.allow180Global),
    allow90Global: Boolean(state.allow90Global),
    allowMirrorGlobal: Boolean(state.allowMirrorGlobal),
    groupByProduct: Boolean(state.groupByProduct),
    largePartsAtEdges: Boolean(state.largePartsAtEdges),
    rectSnap: state.rectSnap !== false,
    handTracingMode: Boolean(state.handTracingMode),
    lastResult: state.lastResult ? serializeNestResultSnapshot(state.lastResult) : null,
    lastBadge: document.getElementById('marker-engine-badge')?.textContent?.trim() || null,
  };
}

function syncNestControlsFromState() {
  const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = String(val); };
  const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };

  setVal('in-roll-width', state.rollWidthCm);
  setVal('in-selvage', state.selvageCm);
  setVal('in-spacing', state.spacingCm);
  setVal('in-meters-per-kg', state.metersPerKg);
  setVal('in-cost-kg', state.costPerKg);

  setChk('chk-true-poly', state.truePoly);
  setChk('chk-allow-180', state.allow180Global);
  setChk('chk-allow-90', state.allow90Global);
  setChk('chk-allow-mirror', state.allowMirrorGlobal);
  setChk('chk-group-product', state.groupByProduct);
  setChk('chk-large-edges', state.largePartsAtEdges);
  setChk('chk-rect-snap', state.rectSnap !== false);
  setChk('chk-hand-tracing', state.handTracingMode);

  _callbacks.syncRollLabels?.();
  _callbacks.renderOrderInputs?.();
  _callbacks.renderGroupPills?.();
}

export function leaveSavedNestMode() {
  const prev = state.preSavedWorkspaceSnapshot;
  state.activeSavedNestId = null;
  state.preSavedWorkspaceSnapshot = null;

  if (prev) {
    state.orderItems = (prev.orderItems || []).map((o) => ({ ...o }));
    state.layoutMode = prev.layoutMode === 'fabric' ? 'fabric' : 'product';
    state.activeProduct = prev.activeProduct || '';
    state.activeFabric = prev.activeFabric || '';
    state.orderFabricFilter = prev.orderFabricFilter || '';
    state.rollWidthCm = prev.rollWidthCm;
    state.selvageCm = prev.selvageCm;
    state.spacingCm = prev.spacingCm;
    state.metersPerKg = prev.metersPerKg;
    state.costPerKg = prev.costPerKg;
    state.truePoly = Boolean(prev.truePoly);
    state.allow180Global = Boolean(prev.allow180Global);
    state.allow90Global = Boolean(prev.allow90Global);
    state.allowMirrorGlobal = Boolean(prev.allowMirrorGlobal);
    state.groupByProduct = Boolean(prev.groupByProduct);
    state.largePartsAtEdges = Boolean(prev.largePartsAtEdges);
    state.rectSnap = prev.rectSnap !== false;
    state.handTracingMode = Boolean(prev.handTracingMode);

    syncNestControlsFromState();
    const prevHydrated = prev.lastResult ? hydrateSavedNestResult(prev.lastResult) : null;
    if (prevHydrated && prevHydrated.placed.length > 0) {
      _callbacks.renderNestingResult?.(prevHydrated, prev.lastBadge || prevHydrated.badgeText);
    } else {
      _callbacks.runAndRenderNesting?.();
    }
    _callbacks.showToast?.('Returned to your previous workspace');
  }

  renderActiveSavedBanner();
  renderSavedNestsView();
}

export function openSavedNestInEditor(record) {
  if (!record || !record.result) return;
  const hydrated = hydrateSavedNestResult(record.result);
  if (!hydrated || hydrated.placed.length === 0) {
    _callbacks.showToast?.('This saved result has no placed pieces');
    return;
  }

  // Snapshot current live workspace once before entering saved-nest view so Leave returns cleanly
  if (!state.preSavedWorkspaceSnapshot) {
    state.preSavedWorkspaceSnapshot = captureCurrentWorkspaceSnapshot();
  }

  state.activeSavedNestId = record.id;
  const ctx = hydrated.nestContext || {};

  // Restore Production Order & Layout Mode used in this saved nest
  const savedOrders = reconstructOrderItemsFromSaved(hydrated);
  if (savedOrders.length > 0) {
    state.orderItems = savedOrders;
  }
  state.layoutMode = hydrated.mode === 'fabric' ? 'fabric' : 'product';
  if (state.layoutMode === 'fabric') {
    state.activeFabric = hydrated.groupKey || ctx.activeFabric || state.activeFabric;
    state.orderFabricFilter = state.activeFabric;
  } else {
    state.activeProduct = hydrated.groupKey || ctx.activeProduct || (savedOrders.length > 1 ? '__ALL__' : (savedOrders[0]?.product || ''));
    state.orderFabricFilter = '';
  }

  // Restore exact roll & cutting rules
  state.rollWidthCm = hydrated.rollWidthCm;
  state.selvageCm = hydrated.selvageCm;
  state.spacingCm = hydrated.spacingCm;
  state.metersPerKg = hydrated.metersPerKg;
  state.costPerKg = hydrated.costPerKg;
  if (typeof ctx.truePoly === 'boolean') state.truePoly = ctx.truePoly;
  if (typeof ctx.allow180Global === 'boolean') state.allow180Global = ctx.allow180Global;
  if (typeof ctx.allow90Global === 'boolean') state.allow90Global = ctx.allow90Global;
  if (typeof ctx.allowMirrorGlobal === 'boolean') state.allowMirrorGlobal = ctx.allowMirrorGlobal;
  if (typeof ctx.groupByProduct === 'boolean') state.groupByProduct = ctx.groupByProduct;
  if (typeof ctx.largePartsAtEdges === 'boolean') state.largePartsAtEdges = ctx.largePartsAtEdges;
  if (typeof ctx.rectSnap === 'boolean') state.rectSnap = ctx.rectSnap;
  if (typeof ctx.handTracingMode === 'boolean') state.handTracingMode = ctx.handTracingMode;

  syncNestControlsFromState();
  _callbacks.switchTab?.('nesting');
  _callbacks.renderNestingResult?.(hydrated, hydrated.badgeText || 'Saved Result');
  renderActiveSavedBanner();
  _callbacks.showToast?.(`Opened "${record.name}" with its full order & settings — click "Leave Saved Nest" to return`);
}

function createIcon(name, cls = 'w-3.5 h-3.5') {
  const i = document.createElement('i');
  i.setAttribute('data-lucide', name);
  i.className = cls;
  return i;
}

function createKpiChip(label, value, valueClass = 'text-slate-900') {
  const wrap = document.createElement('div');
  wrap.className = 'rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5';
  const lbl = document.createElement('div');
  lbl.className = 'text-[10px] font-medium text-slate-500';
  lbl.textContent = label;
  const val = document.createElement('div');
  val.className = `text-xs font-bold tabular-nums ${valueClass}`;
  val.textContent = value;
  wrap.append(lbl, val);
  return wrap;
}

export function renderSavedNestsView() {
  const container = document.getElementById('saved-nests-list');
  const countEl = document.getElementById('lbl-saved-nests-count');
  const clearBtn = document.getElementById('btn-clear-saved-filters');
  if (!container) return;

  const query = (document.getElementById('in-saved-nests-search')?.value || '').trim().toLowerCase();
  const dateFilter = (document.getElementById('in-saved-nests-date')?.value || '').trim();
  clearBtn?.classList.toggle('hidden', !query && !dateFilter);

  const all = Array.isArray(state.savedNests) ? state.savedNests : [];
  const filtered = all.filter((item) => {
    if (dateFilter && item.savedDate !== dateFilter) return false;
    if (!query) return true;
    const haystack = [
      item.name,
      item.savedDate,
      item.notes,
      item.result?.label,
      item.result?.groupKey,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });

  if (countEl) {
    countEl.textContent =
      filtered.length === all.length
        ? `${all.length} saved ${all.length === 1 ? 'result' : 'results'}`
        : `${filtered.length} of ${all.length} results`;
  }

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className =
      'xl:col-span-2 bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-3';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto';
    iconWrap.appendChild(createIcon('bookmark', 'w-6 h-6'));

    const h3 = document.createElement('h3');
    h3.className = 'text-sm font-bold text-slate-900';
    h3.textContent = all.length === 0 ? 'No Saved Nesting Results Yet' : 'No Matching Saved Results';

    const p = document.createElement('p');
    p.className = 'text-xs text-slate-500 max-w-md mx-auto';
    p.textContent =
      all.length === 0
        ? 'Run any marker nesting and click "Save Result" to store it with your chosen name, date, and notes so you can edit or print it again anytime.'
        : 'Try clearing the search query or date filter to see all your saved nesting results.';

    empty.append(iconWrap, h3, p);
    container.replaceChildren(empty);
    window.lucide?.createIcons();
    return;
  }

  const cards = filtered.map((record) => {
    const r = record.result || {};
    const isActive = state.activeSavedNestId === record.id;
    const isConfirmingDelete = _pendingDeleteId === record.id;

    const card = document.createElement('article');
    card.className = `bg-white rounded-2xl border ${
      isActive ? 'border-amber-400 ring-2 ring-amber-200/70' : 'border-slate-200'
    } shadow-sm overflow-hidden flex flex-col`;

    // Header
    const header = document.createElement('div');
    header.className = 'px-4 py-3 border-b border-slate-100 flex items-start justify-between gap-2';

    const titleCol = document.createElement('div');
    titleCol.className = 'min-w-0 flex-1';

    const titleRow = document.createElement('div');
    titleRow.className = 'flex items-center gap-2 flex-wrap';

    const title = document.createElement('h3');
    title.className = 'text-sm font-bold text-slate-900 break-words';
    title.setAttribute('dir', 'auto');
    title.textContent = record.name || 'Untitled Nesting';
    titleRow.appendChild(title);

    if (isActive) {
      const activeBadge = document.createElement('span');
      activeBadge.className = 'px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold';
      activeBadge.textContent = 'Loaded in Editor';
      titleRow.appendChild(activeBadge);
    }

    const sub = document.createElement('div');
    sub.className = 'text-[11px] text-slate-500 mt-0.5 truncate';
    sub.textContent = `${r.label || r.groupKey || 'Marker'} · ${r.rollWidthCm || 150} cm roll · ${(r.placed || []).length} pcs / lay`;

    titleCol.append(titleRow, sub);

    const dateBadge = document.createElement('span');
    dateBadge.className =
      'shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold tabular-nums';
    dateBadge.appendChild(createIcon('calendar', 'w-3 h-3'));
    const dateSpan = document.createElement('span');
    dateSpan.textContent = record.savedDate || '';
    dateBadge.appendChild(dateSpan);

    header.append(titleCol, dateBadge);
    card.appendChild(header);

    // Body
    const body = document.createElement('div');
    body.className = 'p-4 space-y-3 flex-1';

    // Mini SVG Preview
    const previewBox = document.createElement('div');
    previewBox.className = 'rounded-xl border border-slate-200 bg-slate-50/70 p-2 overflow-hidden cursor-pointer hover:border-blue-300 transition';
    previewBox.title = 'Click to open and edit in Marker Nesting';
    previewBox.addEventListener('click', () => openSavedNestInEditor(record));

    if (Array.isArray(r.placed) && r.placed.length > 0) {
      const isDark = document.documentElement.classList.contains('dark');
      const svgStr = buildMarkerPreviewSVGString(r, { scale: 1.5, showLabels: false, darkMode: isDark });
      const parsed = new DOMParser().parseFromString(svgStr, 'image/svg+xml');
      if (parsed.documentElement && parsed.documentElement.nodeName.toLowerCase() === 'svg') {
        const svgEl = document.importNode(parsed.documentElement, true);
        svgEl.style.maxHeight = '140px';
        svgEl.style.width = '100%';
        previewBox.appendChild(svgEl);
      }
    } else {
      const noPrev = document.createElement('div');
      noPrev.className = 'text-xs text-slate-400 text-center py-6';
      noPrev.textContent = 'No preview available';
      previewBox.appendChild(noPrev);
    }
    body.appendChild(previewBox);

    // KPI Row
    const cutLenCm = Number(r.markerLengthCm) || 0;
    const layers = Number(r.layers) || 1;
    const util = Number(r.utilization) || 0;
    const waste = Number(r.waste) || 0;
    const wc = calculateWeightCost({
      markerLengthCm: cutLenCm,
      layers,
      metersPerKg: Number(r.metersPerKg) || state.metersPerKg,
      costPerKg: Number(r.costPerKg) || state.costPerKg,
      unitsCut: Number(r.unitsCut) || 0,
      utilization: util,
    });

    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'grid grid-cols-2 sm:grid-cols-4 gap-2';
    kpiGrid.append(
      createKpiChip('1-Layer Cut', `${(cutLenCm / 100).toFixed(2)} m`),
      createKpiChip('Layers', `${layers}L (${r.unitsCut || 0} u)`, 'text-blue-700'),
      createKpiChip('Util / Waste', `${util.toFixed(1)}% / ${waste.toFixed(1)}%`, 'text-emerald-700'),
      createKpiChip('Est. Cost', `${Math.round(wc.totalCostEgp).toLocaleString()} EGP`)
    );
    body.appendChild(kpiGrid);

    // Notes Block
    const notesBox = document.createElement('div');
    notesBox.className = 'rounded-xl bg-amber-50/70 border border-amber-200/80 px-3 py-2 space-y-1';
    const notesHead = document.createElement('div');
    notesHead.className = 'flex items-center justify-between gap-2';
    const notesLbl = document.createElement('span');
    notesLbl.className = 'text-[10px] font-bold uppercase tracking-wider text-amber-800 flex items-center gap-1';
    notesLbl.appendChild(createIcon('sticky-note', 'w-3 h-3'));
    const notesLblTxt = document.createElement('span');
    notesLblTxt.textContent = 'Notes';
    notesLbl.appendChild(notesLblTxt);

    const quickNoteBtn = document.createElement('button');
    quickNoteBtn.type = 'button';
    quickNoteBtn.className = 'text-[11px] font-semibold text-amber-800 hover:text-amber-950 underline';
    quickNoteBtn.textContent = record.notes ? 'Edit Notes' : '+ Add Notes';
    quickNoteBtn.addEventListener('click', () => openSaveNestModal({ mode: 'edit', record }));

    notesHead.append(notesLbl, quickNoteBtn);

    const notesBody = document.createElement('p');
    notesBody.className = record.notes
      ? 'text-xs text-slate-700 whitespace-pre-wrap leading-relaxed line-clamp-3'
      : 'text-xs text-slate-400 italic';
    notesBody.setAttribute('dir', 'auto');
    notesBody.textContent = record.notes || 'No notes added yet.';

    notesBox.append(notesHead, notesBody);
    body.appendChild(notesBox);

    card.appendChild(body);

    // Footer Actions
    const footer = document.createElement('div');
    footer.className = 'px-4 py-2.5 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2';

    const leftActions = document.createElement('div');
    leftActions.className = 'flex flex-wrap items-center gap-1.5';

    const btnOpen = document.createElement('button');
    btnOpen.type = 'button';
    btnOpen.className = 'px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition';
    btnOpen.append(createIcon('pencil-ruler', 'w-3.5 h-3.5'));
    const btnOpenTxt = document.createElement('span');
    btnOpenTxt.textContent = 'Open & Edit';
    btnOpen.appendChild(btnOpenTxt);
    btnOpen.addEventListener('click', () => openSavedNestInEditor(record));

    const btnPrintSheet = document.createElement('button');
    btnPrintSheet.type = 'button';
    btnPrintSheet.className = 'px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 transition';
    btnPrintSheet.append(createIcon('printer', 'w-3.5 h-3.5'));
    const btnPrintTxt = document.createElement('span');
    btnPrintTxt.textContent = 'Print';
    btnPrintSheet.appendChild(btnPrintTxt);
    btnPrintSheet.addEventListener('click', () => printSavedNestSheet(record, _callbacks.showToast));

    const btnPrint1to1 = document.createElement('button');
    btnPrint1to1.type = 'button';
    btnPrint1to1.className = 'px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 transition';
    btnPrint1to1.title = 'Print at 1:1 actual scale with 10×10 cm verification square';
    btnPrint1to1.append(createIcon('ruler', 'w-3.5 h-3.5'));
    const btn1to1Txt = document.createElement('span');
    btn1to1Txt.textContent = '1:1 Print';
    btnPrint1to1.appendChild(btn1to1Txt);
    btnPrint1to1.addEventListener('click', () => {
      printMarker1to1(_callbacks.showToast, record.result, {
        name: record.name,
        savedDate: record.savedDate,
        notes: record.notes,
      });
    });

    const btnNewVer = document.createElement('button');
    btnNewVer.type = 'button';
    btnNewVer.className = 'px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center gap-1 transition';
    btnNewVer.title = 'Save a new version copy of this saved nest';
    btnNewVer.append(createIcon('copy-plus', 'w-3.5 h-3.5'));
    const btnNewVerTxt = document.createElement('span');
    btnNewVerTxt.textContent = 'New Version';
    btnNewVer.appendChild(btnNewVerTxt);
    btnNewVer.addEventListener('click', () => openSaveNestModal({ mode: 'version', record }));

    leftActions.append(btnOpen, btnNewVer, btnPrintSheet, btnPrint1to1);

    const rightActions = document.createElement('div');
    rightActions.className = 'flex items-center gap-1.5';

    if (isConfirmingDelete) {
      const btnConfirmDel = document.createElement('button');
      btnConfirmDel.type = 'button';
      btnConfirmDel.className = 'px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition';
      btnConfirmDel.textContent = 'Confirm Delete';
      btnConfirmDel.addEventListener('click', async () => {
        try {
          await deleteSavedNestRecord(record.id);
          _pendingDeleteId = null;
          renderSavedNestsView();
          _callbacks.showToast?.(`Deleted "${record.name}"`);
        } catch (err) {
          _callbacks.showToast?.(err?.message || 'Failed to delete');
        }
      });

      const btnCancelDel = document.createElement('button');
      btnCancelDel.type = 'button';
      btnCancelDel.className = 'px-2 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 text-xs font-semibold transition';
      btnCancelDel.textContent = 'Cancel';
      btnCancelDel.addEventListener('click', () => {
        _pendingDeleteId = null;
        renderSavedNestsView();
      });

      rightActions.append(btnConfirmDel, btnCancelDel);
    } else {
      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'px-2 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center gap-1 transition';
      btnDel.title = 'Delete saved nesting result';
      btnDel.appendChild(createIcon('trash-2', 'w-3.5 h-3.5'));
      btnDel.addEventListener('click', () => {
        _pendingDeleteId = record.id;
        renderSavedNestsView();
      });
      rightActions.appendChild(btnDel);
    }

    footer.append(leftActions, rightActions);
    card.appendChild(footer);

    return card;
  });

  container.replaceChildren(...cards);
  window.lucide?.createIcons();
}

export function initSavedNestsUI(callbacks) {
  _callbacks = callbacks || {};
  if (_listenersBound) return;
  _listenersBound = true;

  // Save Result button in Marker Nesting toolbar
  document.getElementById('btn-save-nest-result')?.addEventListener('click', () => {
    openSaveNestModal({ mode: 'create' });
  });

  // Save Current Marker button inside Saved Results tab
  document.getElementById('btn-saved-tab-save-current')?.addEventListener('click', () => {
    openSaveNestModal({ mode: 'create' });
  });

  // Modal close / cancel
  document.getElementById('btn-close-save-nest-modal')?.addEventListener('click', closeSaveNestModal);
  document.getElementById('btn-cancel-save-nest')?.addEventListener('click', closeSaveNestModal);
  document.getElementById('save-nest-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'save-nest-modal') closeSaveNestModal();
  });

  // Modal submit (Create or Update metadata)
  document.getElementById('form-save-nest')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameIn = document.getElementById('in-save-nest-name');
    const dateIn = document.getElementById('in-save-nest-date');
    const notesIn = document.getElementById('in-save-nest-notes');
    const errEl = document.getElementById('save-nest-error');
    const submitBtn = document.getElementById('btn-confirm-save-nest');

    const name = (nameIn?.value || '').trim();
    const savedDate = (dateIn?.value || '').trim() || getTodayDateStr();
    const notes = (notesIn?.value || '').trim();

    if (!name) {
      if (errEl) {
        errEl.textContent = 'Please enter a name for this nesting result.';
        errEl.classList.remove('hidden');
      }
      nameIn?.focus();
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      if (_modalState.mode === 'edit' && _modalState.recordId) {
        const updated = await updateSavedNestRecord(_modalState.recordId, {
          name,
          savedDate,
          notes,
        });
        closeSaveNestModal();
        renderActiveSavedBanner();
        renderSavedNestsView();
        _callbacks.showToast?.(`Updated "${updated?.name || name}"`);
      } else {
        const snapshot = _modalState.mode === 'version' && _modalState.sourceRecord?.result
          ? structuredClone(_modalState.sourceRecord.result)
          : serializeNestResultSnapshot(state.lastResult);
        if (!snapshot || !Array.isArray(snapshot.placed) || snapshot.placed.length === 0) {
          throw new Error('No nesting result available to save.');
        }
        const created = await createSavedNestRecord({
          name,
          savedDate,
          notes,
          result: snapshot,
        });
        if (_modalState.mode !== 'version' || !_modalState.sourceRecord) {
          state.activeSavedNestId = created.id;
        }
        closeSaveNestModal();
        renderActiveSavedBanner();
        renderSavedNestsView();
        _callbacks.showToast?.(
          _modalState.mode === 'version'
            ? `Saved new version "${created.name}" (${created.savedDate})`
            : `Saved "${created.name}" (${created.savedDate})`
        );
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || 'Failed to save nesting result.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Active Saved Result Banner buttons
  document.getElementById('btn-active-saved-save-changes')?.addEventListener('click', async () => {
    const active = getActiveSavedNest();
    if (!active) return;
    const snapshot = serializeNestResultSnapshot(state.lastResult);
    if (!snapshot || snapshot.placed.length === 0) {
      _callbacks.showToast?.('Nothing to save');
      return;
    }
    const btn = document.getElementById('btn-active-saved-save-changes');
    if (btn) btn.disabled = true;
    try {
      await updateSavedNestRecord(active.id, { result: snapshot });
      renderActiveSavedBanner();
      renderSavedNestsView();
      _callbacks.showToast?.(`Saved layout changes to "${active.name}"`);
    } catch (err) {
      _callbacks.showToast?.(err?.message || 'Failed to save layout changes');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('btn-active-saved-save-version')?.addEventListener('click', () => {
    const active = getActiveSavedNest();
    if (active) openSaveNestModal({ mode: 'version', record: active });
  });

  document.getElementById('btn-active-saved-edit-meta')?.addEventListener('click', () => {
    const active = getActiveSavedNest();
    if (active) openSaveNestModal({ mode: 'edit', record: active });
  });

  document.getElementById('btn-active-saved-print')?.addEventListener('click', () => {
    const active = getActiveSavedNest();
    if (!active) return;
    // Print the live state (including any unsaved piece moves) with the active saved metadata
    const liveSnapshot = serializeNestResultSnapshot(state.lastResult) || active.result;
    printSavedNestSheet(
      {
        ...active,
        result: liveSnapshot,
      },
      _callbacks.showToast
    );
  });

  document.getElementById('btn-active-saved-close')?.addEventListener('click', () => {
    leaveSavedNestMode();
  });

  // Search & Date Filters
  document.getElementById('in-saved-nests-search')?.addEventListener('input', () => {
    renderSavedNestsView();
  });
  document.getElementById('in-saved-nests-date')?.addEventListener('change', () => {
    renderSavedNestsView();
  });
  document.getElementById('btn-clear-saved-filters')?.addEventListener('click', () => {
    const s = document.getElementById('in-saved-nests-search');
    const d = document.getElementById('in-saved-nests-date');
    if (s) s.value = '';
    if (d) d.value = '';
    renderSavedNestsView();
  });
}
