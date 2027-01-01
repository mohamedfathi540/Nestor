import { apiFetch, getUserStorageKey, getUiSessionKey, getLastNestKey, isAuthenticated } from './auth.js?v=20261219a';

export const PALETTE = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#e11d48', '#0891b2', '#ea580c', '#4f46e5', '#16a34a', '#c026d3', '#0284c7', '#dc2626'];

export function getProductColor(productName, productList = null) {
  const name = String(productName || '').trim();
  if (!name) return PALETTE[0];
  const list = Array.isArray(productList) && productList.length > 0
    ? productList
    : getUniqueProducts();
  const idx = list.indexOf(name);
  if (idx >= 0) return PALETTE[idx % PALETTE.length];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  return PALETTE[Math.abs(hash) % PALETTE.length];
}
export const STORAGE_KEY = 'pattern_nest_studio_v3';

export const DEFAULT_USER_SETTINGS = {
  workshopName: '',
  defaultTargetUnits: 60,
  defaultSetsPerLayer: 3,
  defaultSelvageCm: 2.0,
  defaultSpacingCm: 0.4,
  defaultNestEngine: 'sparrow-fast',
  defaultAiControlMode: 'controlled',
  showMarkerLabels: true,
};

export function normalizeUserSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    workshopName: typeof src.workshopName === 'string' ? src.workshopName.trim().slice(0, 80) : '',
    defaultTargetUnits: Math.max(1, Math.min(100000, parseInt(src.defaultTargetUnits, 10) || 60)),
    defaultSetsPerLayer: Math.max(1, Math.min(100, parseInt(src.defaultSetsPerLayer, 10) || 3)),
    defaultSelvageCm: Number.isFinite(Number(src.defaultSelvageCm)) ? Math.max(0, Math.min(10, Number(src.defaultSelvageCm))) : 2.0,
    defaultSpacingCm: Number.isFinite(Number(src.defaultSpacingCm)) ? Math.max(0, Math.min(5, Number(src.defaultSpacingCm))) : 0.4,
    defaultNestEngine: ['sparrow-fast', 'sparrow-max', 'browser'].includes(src.defaultNestEngine) ? src.defaultNestEngine : 'sparrow-fast',
    defaultAiControlMode: src.defaultAiControlMode === 'full' ? 'full' : 'controlled',
    showMarkerLabels: src.showMarkerLabels !== false,
  };
}

export const defaults = { materials: [], patterns: [], orderItems: [], productCovers: {}, pinnedProducts: [], productCategories: {}, customCategories: [], userSettings: { ...DEFAULT_USER_SETTINGS } };

export const state = {
  apiAvailable: false,
  aiEnabled: false,
  sparrowEnabled: false,
  nestEngineMode: 'sparrow-fast',
  materials: [],
  patterns: [],
  orderItems: [],
  productCovers: {},
  pinnedProducts: [],
  productCategories: {},
  customCategories: [],
  userSettings: { ...DEFAULT_USER_SETTINGS },
  activeTab: 'nesting',
  selectedLibraryProduct: null,
  librarySearchQuery: '',
  libraryPinnedOnly: false,
  libraryCategoryFilter: '',
  libraryGroupByCategory: false,
  selectedMaterialName: null,
  optFabricSelect: '',
  layoutMode: 'product',
  activeProduct: '',
  activeFabric: '',
  orderFabricFilter: '',
  preSavedWorkspaceSnapshot: null,
  rollWidthCm: 150,
  selvageCm: 2.0,
  spacingCm: 0.4,
  metersPerKg: 3.0,
  gsm: 222,
  costPerKg: 180,
  truePoly: true,
  allow180Global: true,
  allow90Global: false,
  allowMirrorGlobal: false,
  groupByProduct: true,
  largePartsAtEdges: false,
  rectSnap: true,
  handTracingMode: false,
  showRulerGrid: false,
  preHandTraceSelvage: null,
  preHandTraceSpacing: null,
  autoMatchLayers: false,
  targetLayersCap: 100,
  layerOptMode: 'max',
  aiControlMode: 'controlled',
  lastResult: null,
  savedNests: [],
  activeSavedNestId: null,
  savedNestsSearchQuery: '',
  model3dSummaries: {},
  activeModel3dProduct: '',
  foamCostPerKg: 145,
  optChart: null,
  digitizerPoly: [[0, 0], [1, 0], [1, 1], [0, 1]]
};

export function upsertModel3dSummary(record) {
  if (!record || typeof record !== 'object') return;
  const code = String(record.product || record.modelCode || '').trim();
  if (!code) return;
  if (!state.model3dSummaries || typeof state.model3dSummaries !== 'object') {
    state.model3dSummaries = {};
  }
  const { meshJson, mesh_json, ...summary } = record;
  state.model3dSummaries[code] = summary;
  if (Number.isFinite(Number(record.foamCostPerKg)) && Number(record.foamCostPerKg) >= 0) {
    state.foamCostPerKg = Number(record.foamCostPerKg);
  }
}

export async function loadInitialData() {
  try {
    const h = await fetch('/api/health');
    if (h.ok) {
      const info = await h.json();
      state.apiAvailable = true;
      state.aiEnabled = Boolean(info.aiEnabled);
      state.sparrowEnabled = Boolean(info.sparrowEnabled);
      if (!isAuthenticated()) {
        return;
      }
      const resp = await apiFetch('/api/state');
      if (!resp.ok) {
        throw new Error('Failed to load user workspace');
      }
      const db = await resp.json();
      state.materials = Array.isArray(db.materials) ? db.materials : [];
      state.patterns = Array.isArray(db.patterns) ? db.patterns : [];
      state.orderItems = Array.isArray(db.orderItems) ? db.orderItems : [];
      state.productCovers = db.productCovers && typeof db.productCovers === 'object' ? db.productCovers : {};
      state.pinnedProducts = Array.isArray(db.pinnedProducts) ? db.pinnedProducts.filter(x => typeof x === 'string' && x.trim()) : [];
      state.productCategories = db.productCategories && typeof db.productCategories === 'object' ? db.productCategories : {};
      state.customCategories = Array.isArray(db.customCategories) ? db.customCategories.filter(x => typeof x === 'string' && x.trim()) : [];
      state.userSettings = normalizeUserSettings(db.userSettings);
      state.model3dSummaries = {};
      if (Array.isArray(db.model3dSummaries)) {
        for (const item of db.model3dSummaries) {
          upsertModel3dSummary(item);
        }
      }
      state.activeProduct = state.orderItems[0]?.product || state.patterns[0]?.product || '';
      state.activeModel3dProduct = state.activeProduct || '';
      state.activeFabric = state.materials[0]?.name || state.patterns[0]?.fabric || '';
      defaults.materials = structuredClone(state.materials);
      defaults.patterns = structuredClone(state.patterns);
      defaults.orderItems = structuredClone(state.orderItems);
      defaults.productCovers = structuredClone(state.productCovers);
      defaults.pinnedProducts = structuredClone(state.pinnedProducts);
      defaults.productCategories = structuredClone(state.productCategories);
      defaults.customCategories = structuredClone(state.customCategories);
      defaults.userSettings = structuredClone(state.userSettings);
      return;
    }
  } catch (err) {
    if (err?.status === 401) return;
  }

  // Offline / static fallback (only when backend is unreachable)
  const storageKey = getUserStorageKey();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && Array.isArray(saved.patterns)) {
      state.materials = Array.isArray(saved.materials) ? saved.materials : [];
      state.patterns = saved.patterns;
      state.orderItems = Array.isArray(saved.orderItems) ? saved.orderItems : [];
      state.productCovers = saved.productCovers && typeof saved.productCovers === 'object' ? saved.productCovers : {};
      state.pinnedProducts = Array.isArray(saved.pinnedProducts) ? saved.pinnedProducts.filter(x => typeof x === 'string' && x.trim()) : [];
      state.productCategories = saved.productCategories && typeof saved.productCategories === 'object' ? saved.productCategories : {};
      state.customCategories = Array.isArray(saved.customCategories) ? saved.customCategories.filter(x => typeof x === 'string' && x.trim()) : [];
      state.userSettings = normalizeUserSettings(saved.userSettings);
      state.activeProduct = state.orderItems[0]?.product || state.patterns[0]?.product || '';
      state.activeFabric = state.materials[0]?.name || state.patterns[0]?.fabric || '';
      return;
    }
  } catch (_) {}

  state.materials = [];
  state.patterns = [];
  state.orderItems = [];
  state.productCovers = {};
  state.pinnedProducts = [];
  state.productCategories = {};
  state.customCategories = [];
  state.userSettings = { ...DEFAULT_USER_SETTINGS };
  state.activeProduct = '';
  state.activeFabric = '';
}

export function saveUiSession() {
  const snap = {
    activeTab: state.activeTab || 'nesting',
    selectedLibraryProduct: state.selectedLibraryProduct || null,
    libraryCategoryFilter: state.libraryCategoryFilter || '',
    libraryGroupByCategory: Boolean(state.libraryGroupByCategory),
    selectedMaterialName: state.selectedMaterialName || null,
    optFabricSelect: state.optFabricSelect || '',
    layoutMode: state.layoutMode === 'fabric' ? 'fabric' : 'product',
    activeProduct: state.activeProduct || '',
    activeModel3dProduct: state.activeModel3dProduct || '',
    foamCostPerKg: Number.isFinite(Number(state.foamCostPerKg)) ? Number(state.foamCostPerKg) : 145,
    activeFabric: state.activeFabric || '',
    orderFabricFilter: state.orderFabricFilter || '',
    rollWidthCm: state.rollWidthCm,
    selvageCm: state.selvageCm,
    spacingCm: state.spacingCm,
    metersPerKg: state.metersPerKg,
    gsm: state.gsm,
    costPerKg: state.costPerKg,
    truePoly: Boolean(state.truePoly),
    allow180Global: Boolean(state.allow180Global),
    allow90Global: Boolean(state.allow90Global),
    allowMirrorGlobal: Boolean(state.allowMirrorGlobal),
    groupByProduct: Boolean(state.groupByProduct),
    largePartsAtEdges: Boolean(state.largePartsAtEdges),
    rectSnap: Boolean(state.rectSnap),
    handTracingMode: Boolean(state.handTracingMode),
    showRulerGrid: Boolean(state.showRulerGrid),
    autoMatchLayers: Boolean(state.autoMatchLayers),
    targetLayersCap: Math.max(1, parseInt(state.targetLayersCap || 100, 10) || 100),
    layerOptMode: state.layerOptMode === 'exact' ? 'exact' : 'max',
    aiControlMode: state.aiControlMode === 'full' ? 'full' : 'controlled',
    nestEngineMode: ['sparrow-fast', 'sparrow-max', 'browser'].includes(state.nestEngineMode)
      ? state.nestEngineMode
      : 'sparrow-fast',
  };
  try {
    localStorage.setItem(getUiSessionKey(), JSON.stringify(snap));
  } catch (_) {}
}

export function loadUiSession() {
  try {
    const raw = localStorage.getItem(getUiSessionKey());
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return false;

    const validTabs = new Set(['nesting', 'saved', 'library', 'model3d', 'materials', 'optimizer', 'summary']);
    if (validTabs.has(saved.activeTab)) state.activeTab = saved.activeTab;

    const prods = getUniqueProducts();
    const orderProds = getActiveOrderProducts();
    const fabrics = getUniqueFabrics();

    if (saved.activeModel3dProduct && prods.includes(saved.activeModel3dProduct)) {
      state.activeModel3dProduct = saved.activeModel3dProduct;
    }
    if (Number.isFinite(Number(saved.foamCostPerKg)) && Number(saved.foamCostPerKg) >= 0) {
      state.foamCostPerKg = Number(saved.foamCostPerKg);
    }

    if (saved.selectedLibraryProduct && prods.includes(saved.selectedLibraryProduct)) {
      state.selectedLibraryProduct = saved.selectedLibraryProduct;
    } else {
      state.selectedLibraryProduct = null;
    }
    if (typeof saved.libraryCategoryFilter === 'string') {
      state.libraryCategoryFilter = saved.libraryCategoryFilter;
    }
    if (typeof saved.libraryGroupByCategory === 'boolean') {
      state.libraryGroupByCategory = saved.libraryGroupByCategory;
    }

    if (saved.selectedMaterialName && state.materials.some(m => m.name === saved.selectedMaterialName)) {
      state.selectedMaterialName = saved.selectedMaterialName;
    } else {
      state.selectedMaterialName = null;
    }

    if (saved.layoutMode === 'fabric' || saved.layoutMode === 'product') {
      state.layoutMode = saved.layoutMode;
    }

    if (
      saved.activeProduct === '__ALL__' ||
      orderProds.includes(saved.activeProduct) ||
      prods.includes(saved.activeProduct)
    ) {
      state.activeProduct = saved.activeProduct;
    }

    if (saved.activeFabric && fabrics.includes(saved.activeFabric)) {
      state.activeFabric = saved.activeFabric;
    }
    if (typeof saved.orderFabricFilter === 'string' && (!saved.orderFabricFilter || fabrics.includes(saved.orderFabricFilter))) {
      state.orderFabricFilter = saved.orderFabricFilter;
    }

    if (typeof saved.optFabricSelect === 'string') {
      state.optFabricSelect = saved.optFabricSelect;
    }

    if (Number.isFinite(Number(saved.rollWidthCm))) {
      state.rollWidthCm = Math.max(80, Math.min(260, Number(saved.rollWidthCm)));
    }
    if (Number.isFinite(Number(saved.selvageCm))) {
      state.selvageCm = Math.max(0, Math.min(10, Number(saved.selvageCm)));
    }
    if (Number.isFinite(Number(saved.spacingCm))) {
      state.spacingCm = Math.max(0, Math.min(5, Number(saved.spacingCm)));
    }
    if (Number.isFinite(Number(saved.metersPerKg)) && Number(saved.metersPerKg) > 0) {
      state.metersPerKg = Number(saved.metersPerKg);
    }
    if (Number.isFinite(Number(saved.gsm)) && Number(saved.gsm) > 0) {
      state.gsm = Number(saved.gsm);
    }
    if (Number.isFinite(Number(saved.costPerKg))) {
      state.costPerKg = Math.max(0, Number(saved.costPerKg));
    }
    if (typeof saved.truePoly === 'boolean') state.truePoly = saved.truePoly;
    if (typeof saved.allow180Global === 'boolean') state.allow180Global = saved.allow180Global;
    if (typeof saved.allow90Global === 'boolean') state.allow90Global = saved.allow90Global;
    if (typeof saved.allowMirrorGlobal === 'boolean') state.allowMirrorGlobal = saved.allowMirrorGlobal;
    if (typeof saved.groupByProduct === 'boolean') state.groupByProduct = saved.groupByProduct;
    if (typeof saved.largePartsAtEdges === 'boolean') state.largePartsAtEdges = saved.largePartsAtEdges;
    if (typeof saved.rectSnap === 'boolean') state.rectSnap = saved.rectSnap;
    if (typeof saved.handTracingMode === 'boolean') state.handTracingMode = saved.handTracingMode;
    if (typeof saved.showRulerGrid === 'boolean') state.showRulerGrid = saved.showRulerGrid;
    if (typeof saved.autoMatchLayers === 'boolean') state.autoMatchLayers = saved.autoMatchLayers;
    if (Number.isFinite(Number(saved.targetLayersCap)) && Number(saved.targetLayersCap) >= 1) {
      state.targetLayersCap = Math.max(1, Math.round(Number(saved.targetLayersCap)));
    }
    if (saved.layerOptMode === 'exact' || saved.layerOptMode === 'max') {
      state.layerOptMode = saved.layerOptMode;
    }
    if (saved.aiControlMode === 'full' || saved.aiControlMode === 'controlled') {
      state.aiControlMode = saved.aiControlMode;
    }
    if (['sparrow-fast', 'sparrow-max', 'browser'].includes(saved.nestEngineMode)) {
      state.nestEngineMode = saved.nestEngineMode;
    }
    return true;
  } catch (_) {
    return false;
  }
}

export function saveLastNestResult(res, badgeText = null) {
  if (!res || !Array.isArray(res.placed) || res.placed.length === 0) return;
  try {
    const compact = {
      mode: res.mode,
      groupKey: res.groupKey,
      label: res.label,
      rollWidthCm: res.rollWidthCm,
      usableW: res.usableW,
      selvageCm: res.selvageCm,
      markerLengthCm: res.markerLengthCm,
      totalRollLengthCm: res.totalRollLengthCm,
      layers: res.layers,
      unitsCut: res.unitsCut,
      setsSummary: res.setsSummary,
      utilization: res.utilization,
      waste: res.waste,
      unfitCount: res.unfitCount || 0,
      badgeText: badgeText || null,
      placed: res.placed.map(it => ({
        patternId: it.pattern?.id,
        xCm: it.xCm,
        yCm: it.yCm,
        angle: it.angle,
        mirror: Boolean(it.mirror)
      }))
    };
    localStorage.setItem(getLastNestKey(), JSON.stringify(compact));
  } catch (_) {}
}

export function loadLastNestResult() {
  try {
    const raw = localStorage.getItem(getLastNestKey());
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.placed) || saved.placed.length === 0) return null;

    const currentGroupKey = state.layoutMode === 'product' ? state.activeProduct : state.activeFabric;
    if (saved.mode !== state.layoutMode || saved.groupKey !== currentGroupKey) return null;
    if (Number(saved.rollWidthCm) !== Number(state.rollWidthCm)) return null;

    const byId = new Map(state.patterns.map(p => [p.id, p]));
    const placed = [];
    for (const item of saved.placed) {
      const pat = byId.get(item.patternId);
      if (!pat) return null;
      placed.push({
        pattern: pat,
        xCm: Number(item.xCm) || 0,
        yCm: Number(item.yCm) || 0,
        angle: Number(item.angle) || 0,
        mirror: Boolean(item.mirror)
      });
    }

    const result = {
      mode: saved.mode,
      groupKey: saved.groupKey,
      label: saved.label,
      rollWidthCm: Number(saved.rollWidthCm),
      usableW: Number(saved.usableW),
      selvageCm: Number(saved.selvageCm),
      markerLengthCm: Number(saved.markerLengthCm),
      totalRollLengthCm: Number(saved.totalRollLengthCm),
      layers: Number(saved.layers),
      unitsCut: Number(saved.unitsCut),
      setsSummary: saved.setsSummary || '',
      utilization: Number(saved.utilization),
      waste: Number(saved.waste),
      unfitCount: Number(saved.unfitCount) || 0,
      placed
    };
    return { result, badgeText: saved.badgeText || null };
  } catch (_) {
    return null;
  }
}

export function saveState() {
  // While viewing/editing a saved nest, preserve the user's real live Production Order in backend/storage
  const orderItemsToPersist = (state.activeSavedNestId && state.preSavedWorkspaceSnapshot?.orderItems)
    ? state.preSavedWorkspaceSnapshot.orderItems
    : state.orderItems;
  const payload = {
    materials: state.materials,
    patterns: state.patterns,
    orderItems: orderItemsToPersist,
    productCovers: state.productCovers || {},
    pinnedProducts: Array.isArray(state.pinnedProducts) ? state.pinnedProducts : [],
    productCategories: state.productCategories || {},
    customCategories: Array.isArray(state.customCategories) ? state.customCategories : [],
    userSettings: normalizeUserSettings(state.userSettings),
  };
  try { localStorage.setItem(getUserStorageKey(), JSON.stringify(payload)); } catch (_) {}
  saveUiSession();
  if (state.apiAvailable && isAuthenticated()) {
    apiFetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(() => {});
  }
}

export function getUniqueProducts() { return [...new Set(state.patterns.map(p => p.product))]; }
export function isProductPinned(prod) { return Array.isArray(state.pinnedProducts) && state.pinnedProducts.includes(prod); }
export function togglePinProduct(prod) {
  if (!prod) return false;
  if (!Array.isArray(state.pinnedProducts)) state.pinnedProducts = [];
  const idx = state.pinnedProducts.indexOf(prod);
  if (idx >= 0) {
    state.pinnedProducts.splice(idx, 1);
    return false;
  }
  state.pinnedProducts.unshift(prod);
  return true;
}

export function getProductCategory(prod) {
  if (!prod || !state.productCategories || typeof state.productCategories !== 'object') return '';
  const val = state.productCategories[prod];
  return typeof val === 'string' ? val.trim() : '';
}

export function setProductCategory(prod, category) {
  if (!prod) return;
  if (!state.productCategories || typeof state.productCategories !== 'object') {
    state.productCategories = {};
  }
  const clean = String(category || '').trim().slice(0, 80);
  if (clean) {
    state.productCategories[prod] = clean;
    addCustomCategory(clean);
  } else {
    delete state.productCategories[prod];
  }
}

export function addCustomCategory(name) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) return false;
  if (!Array.isArray(state.customCategories)) state.customCategories = [];
  if (state.customCategories.includes(clean)) return false;
  state.customCategories.push(clean);
  return true;
}

export function renameCategory(oldName, newName) {
  const prev = String(oldName || '').trim();
  const next = String(newName || '').trim().slice(0, 80);
  if (!prev || !next || prev === next) return false;
  if (!Array.isArray(state.customCategories)) state.customCategories = [];
  const hadCustom = state.customCategories.includes(prev);
  state.customCategories = state.customCategories.filter(c => c !== prev);
  if (hadCustom || !state.customCategories.includes(next)) {
    if (!state.customCategories.includes(next)) state.customCategories.push(next);
  }
  if (state.productCategories && typeof state.productCategories === 'object') {
    for (const [prod, cat] of Object.entries(state.productCategories)) {
      if (cat === prev) state.productCategories[prod] = next;
    }
  }
  if (state.libraryCategoryFilter === prev) {
    state.libraryCategoryFilter = next;
  }
  return true;
}

export function deleteCategory(name) {
  const target = String(name || '').trim();
  if (!target) return false;
  if (Array.isArray(state.customCategories)) {
    state.customCategories = state.customCategories.filter(c => c !== target);
  }
  if (state.productCategories && typeof state.productCategories === 'object') {
    for (const [prod, cat] of Object.entries(state.productCategories)) {
      if (cat === target) delete state.productCategories[prod];
    }
  }
  if (state.libraryCategoryFilter === target) {
    state.libraryCategoryFilter = '';
  }
  return true;
}

export function getUniqueCategories() {
  const prods = new Set(getUniqueProducts());
  const cats = new Set();
  if (Array.isArray(state.customCategories)) {
    for (const c of state.customCategories) {
      if (typeof c === 'string' && c.trim()) cats.add(c.trim());
    }
  }
  if (state.productCategories && typeof state.productCategories === 'object') {
    for (const [prod, cat] of Object.entries(state.productCategories)) {
      if (prods.has(prod) && typeof cat === 'string' && cat.trim()) {
        cats.add(cat.trim());
      }
    }
  }
  return [...cats].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
export function getActiveOrderProducts() { return state.orderItems.map(o => o.product); }
export function getOrderItem(prod) { return state.orderItems.find(o => o.product === prod); }

export function createDefaultOrderItem(product) {
  const s = normalizeUserSettings(state.userSettings);
  const targetUnits = s.defaultTargetUnits;
  const setsPerLayer = s.defaultSetsPerLayer;
  const manualLayers = Math.max(1, Math.ceil(targetUnits / setsPerLayer));
  return { product, targetUnits, setsPerLayer, layerMode: 'auto', manualLayers };
}

export function calcItemLayers(ord) {
  if (!ord) return { layers: 0, unitsCut: 0, setsPerLayer: 1 };
  const sets = Math.max(1, parseInt(ord.setsPerLayer || 1, 10));
  if (ord.layerMode === 'manual') {
    const layers = Math.max(1, parseInt(ord.manualLayers || 1, 10));
    return { layers, unitsCut: layers * sets, setsPerLayer: sets };
  }
  const target = Math.max(0, parseInt(ord.targetUnits || 0, 10));
  const layers = target > 0 ? Math.ceil(target / sets) : 0;
  return { layers, unitsCut: layers * sets, setsPerLayer: sets };
}

/**
 * Find one shared layer count L and matching setsPerLayer for every active product
 * in the production order so all products share the exact same number of layers.
 * - mode === 'exact': locks L = targetLayers and computes optimal setsPerLayer = ceil(target / L).
 * - mode === 'max': searches 1..targetLayers, preferring the largest exact common divisor
 *   (0 extra units, fewest sets/lay), or minimizing total overcut units otherwise.
 */
export function findBestMatchedLayers(orderItems, targetLayers = 100, mode = 'max') {
  const active = (orderItems || []).filter(o => Math.max(0, parseInt(o.targetUnits || 0, 10)) > 0);
  if (active.length === 0) return null;

  const cap = Math.max(1, Math.floor(Number(targetLayers) || 100));
  const targets = active.map(o => Math.max(1, parseInt(o.targetUnits, 10)));
  const maxTarget = Math.max(...targets);
  const totalTarget = targets.reduce((sum, t) => sum + t, 0);

  const evaluate = (L) => {
    let extra = 0;
    let totalSets = 0;
    const perProduct = active.map((ord, idx) => {
      const target = targets[idx];
      const setsPerLayer = Math.max(1, Math.ceil(target / L));
      const unitsCut = L * setsPerLayer;
      const diff = unitsCut - target;
      extra += diff;
      totalSets += setsPerLayer;
      return { product: ord.product, target, setsPerLayer, unitsCut, extra: diff };
    });
    return {
      layers: L,
      extra,
      totalSets,
      extraPct: totalTarget > 0 ? (extra / totalTarget) * 100 : 0,
      perProduct,
    };
  };

  if (mode === 'exact') {
    return evaluate(cap);
  }

  const upperL = Math.min(cap, maxTarget);

  // 1. Exact match: largest L <= cap dividing every product's targetUnits cleanly
  const minExactL = maxTarget <= 1 ? 1 : 2;
  for (let L = upperL; L >= minExactL; L--) {
    if (targets.every(t => t % L === 0)) {
      return evaluate(L);
    }
  }

  // 2. Best approximate match: minimize total overcut units, then fewer total sets, then larger L
  const minSearchL = maxTarget > 10 ? Math.min(2, upperL) : 1;
  let best = null;
  for (let L = upperL; L >= minSearchL; L--) {
    const cand = evaluate(L);
    if (
      !best ||
      cand.extra < best.extra ||
      (cand.extra === best.extra && cand.totalSets < best.totalSets) ||
      (cand.extra === best.extra && cand.totalSets === best.totalSets && cand.layers > best.layers)
    ) {
      best = cand;
    }
  }
  return best;
}

/**
 * Apply the optimized layer count and setsPerLayer to all active products in state.orderItems
 * using state.targetLayersCap and state.layerOptMode unless overridden.
 */
export function applyBestMatchedLayers(targetLayers = state.targetLayersCap, mode = state.layerOptMode) {
  const match = findBestMatchedLayers(state.orderItems, targetLayers, mode);
  if (!match) return null;
  const byProd = new Map(match.perProduct.map(p => [p.product, p]));
  for (const ord of state.orderItems) {
    const info = byProd.get(ord.product);
    if (!info) continue;
    ord.setsPerLayer = info.setsPerLayer;
    const autoLayers = Math.ceil(info.target / info.setsPerLayer);
    ord.layerMode = autoLayers === match.layers ? 'auto' : 'manual';
    ord.manualLayers = match.layers;
  }
  return match;
}

export function getUniqueFabrics() {
  return [...new Set([...state.materials.map(m => m.name), ...state.patterns.map(p => p.fabric)])];
}

const DEFAULT_MATERIAL_SPECS = {
  composition: '',
  gsm: '',
  stretch: '',
  supplier: '',
  notes: '',
};

export function getMaterialObj(name) {
  const found = state.materials.find(m => m.name === name);
  if (found) {
    return {
      ...found,
      metersPerKg: Number.isFinite(Number(found.metersPerKg)) && Number(found.metersPerKg) > 0
        ? Number(found.metersPerKg)
        : state.metersPerKg,
      costPerKg: Number.isFinite(Number(found.costPerKg))
        ? Math.max(0, Number(found.costPerKg))
        : state.costPerKg,
      specs: found.specs && typeof found.specs === 'object'
        ? { ...DEFAULT_MATERIAL_SPECS, ...found.specs }
        : { ...DEFAULT_MATERIAL_SPECS },
      colors: Array.isArray(found.colors) ? found.colors : [],
      photoDataUrl: typeof found.photoDataUrl === 'string' ? found.photoDataUrl : '',
    };
  }
  return {
    name,
    defaultWidthCm: 150,
    metersPerKg: state.metersPerKg,
    gsm: state.gsm,
    costPerKg: state.costPerKg,
    allow180: true,
    specs: { ...DEFAULT_MATERIAL_SPECS },
    colors: [],
    photoDataUrl: '',
  };
}
