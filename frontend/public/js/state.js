import { apiFetch, getUserStorageKey, getUiSessionKey, isAuthenticated } from './auth.js?v=20261214b';

export const PALETTE = ['#2563eb', '#059669', '#7c3aed', '#db2777', '#d97706', '#0891b2', '#4f46e5', '#e11d48', '#16a34a'];
export const STORAGE_KEY = 'pattern_nest_studio_v3';

export const defaults = { materials: [], patterns: [], orderItems: [], productCovers: {} };

export const state = {
  apiAvailable: false,
  aiEnabled: false,
  materials: [],
  patterns: [],
  orderItems: [],
  productCovers: {},
  activeTab: 'nesting',
  selectedLibraryProduct: null,
  optFabricSelect: '',
  layoutMode: 'product',
  activeProduct: '',
  activeFabric: '',
  rollWidthCm: 150,
  selvageCm: 2.0,
  spacingCm: 0.4,
  costPerMeter: 120,
  truePoly: true,
  allow180Global: true,
  allow90Global: false,
  groupByProduct: true,
  largePartsAtEdges: false,
  aiControlMode: 'controlled',
  lastResult: null,
  optChart: null,
  digitizerPoly: [[0, 0], [1, 0], [1, 1], [0, 1]]
};

export async function loadInitialData() {
  try {
    const h = await fetch('/api/health');
    if (h.ok) {
      const info = await h.json();
      state.apiAvailable = true;
      state.aiEnabled = Boolean(info.aiEnabled);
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
      state.activeProduct = state.orderItems[0]?.product || state.patterns[0]?.product || '';
      state.activeFabric = state.materials[0]?.name || state.patterns[0]?.fabric || '';
      defaults.materials = structuredClone(state.materials);
      defaults.patterns = structuredClone(state.patterns);
      defaults.orderItems = structuredClone(state.orderItems);
      defaults.productCovers = structuredClone(state.productCovers);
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
      state.activeProduct = state.orderItems[0]?.product || state.patterns[0]?.product || '';
      state.activeFabric = state.materials[0]?.name || state.patterns[0]?.fabric || '';
      return;
    }
  } catch (_) {}

  state.materials = [];
  state.patterns = [];
  state.orderItems = [];
  state.productCovers = {};
  state.activeProduct = '';
  state.activeFabric = '';
}

export function saveUiSession() {
  const snap = {
    activeTab: state.activeTab || 'nesting',
    selectedLibraryProduct: state.selectedLibraryProduct || null,
    optFabricSelect: state.optFabricSelect || '',
    layoutMode: state.layoutMode === 'fabric' ? 'fabric' : 'product',
    activeProduct: state.activeProduct || '',
    activeFabric: state.activeFabric || '',
    rollWidthCm: state.rollWidthCm,
    selvageCm: state.selvageCm,
    spacingCm: state.spacingCm,
    costPerMeter: state.costPerMeter,
    truePoly: Boolean(state.truePoly),
    allow180Global: Boolean(state.allow180Global),
    allow90Global: Boolean(state.allow90Global),
    groupByProduct: Boolean(state.groupByProduct),
    largePartsAtEdges: Boolean(state.largePartsAtEdges),
    aiControlMode: state.aiControlMode === 'full' ? 'full' : 'controlled',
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

    const validTabs = new Set(['nesting', 'library', 'optimizer', 'summary']);
    if (validTabs.has(saved.activeTab)) state.activeTab = saved.activeTab;

    const prods = getUniqueProducts();
    const orderProds = getActiveOrderProducts();
    const fabrics = getUniqueFabrics();

    if (saved.selectedLibraryProduct && prods.includes(saved.selectedLibraryProduct)) {
      state.selectedLibraryProduct = saved.selectedLibraryProduct;
    } else {
      state.selectedLibraryProduct = null;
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
    if (Number.isFinite(Number(saved.costPerMeter))) {
      state.costPerMeter = Math.max(0, Number(saved.costPerMeter));
    }
    if (typeof saved.truePoly === 'boolean') state.truePoly = saved.truePoly;
    if (typeof saved.allow180Global === 'boolean') state.allow180Global = saved.allow180Global;
    if (typeof saved.allow90Global === 'boolean') state.allow90Global = saved.allow90Global;
    if (typeof saved.groupByProduct === 'boolean') state.groupByProduct = saved.groupByProduct;
    if (typeof saved.largePartsAtEdges === 'boolean') state.largePartsAtEdges = saved.largePartsAtEdges;
    if (saved.aiControlMode === 'full' || saved.aiControlMode === 'controlled') {
      state.aiControlMode = saved.aiControlMode;
    }
    return true;
  } catch (_) {
    return false;
  }
}

export function saveState() {
  const payload = {
    materials: state.materials,
    patterns: state.patterns,
    orderItems: state.orderItems,
    productCovers: state.productCovers || {},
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
export function getActiveOrderProducts() { return state.orderItems.map(o => o.product); }
export function getOrderItem(prod) { return state.orderItems.find(o => o.product === prod); }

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

export function getUniqueFabrics() {
  return [...new Set([...state.materials.map(m => m.name), ...state.patterns.map(p => p.fabric)])];
}

export function getMaterialObj(name) {
  return state.materials.find(m => m.name === name) || { name, defaultWidthCm: 150, costPerMeter: state.costPerMeter, allow180: true };
}
