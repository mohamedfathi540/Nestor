export const PALETTE = ['#2563eb', '#059669', '#7c3aed', '#db2777', '#d97706', '#0891b2', '#4f46e5', '#e11d48', '#16a34a'];
export const STORAGE_KEY = 'pattern_nest_studio_v3';

export const defaults = { materials: [], patterns: [], orderItems: [] };

export const state = {
  apiAvailable: false,
  aiEnabled: false,
  materials: [],
  patterns: [],
  orderItems: [],
  layoutMode: 'product',
  activeProduct: 'HT204',
  activeFabric: 'Heidi (هايدي)',
  rollWidthCm: 150,
  selvageCm: 2.0,
  spacingCm: 0.4,
  costPerMeter: 120,
  truePoly: true,
  allow180Global: true,
  allow90Global: false,
  groupByProduct: true,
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
      const db = await fetch('/api/state').then(r => r.json());
      state.materials = db.materials;
      state.patterns = db.patterns;
      state.orderItems = db.orderItems;
      defaults.materials = structuredClone(db.materials);
      defaults.patterns = structuredClone(db.patterns);
      defaults.orderItems = structuredClone(db.orderItems);
      return;
    }
  } catch (_) {}

  // Offline / static fallback
  const [mats, pats, orders] = await Promise.all([
    fetch('data/materials.json').then(r => r.json()),
    fetch('data/products.json').then(r => r.json()),
    fetch('data/default-order.json').then(r => r.json())
  ]);
  defaults.materials = mats;
  defaults.patterns = pats;
  defaults.orderItems = orders;

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && Array.isArray(saved.patterns) && saved.patterns.length > 0) {
      state.materials = Array.isArray(saved.materials) && saved.materials.length > 0 ? saved.materials : structuredClone(mats);
      state.patterns = saved.patterns;
      state.orderItems = Array.isArray(saved.orderItems) ? saved.orderItems : structuredClone(orders);
      return;
    }
  } catch (_) {}

  state.materials = structuredClone(mats);
  state.patterns = structuredClone(pats);
  state.orderItems = structuredClone(orders);
}

export function saveState() {
  const payload = { materials: state.materials, patterns: state.patterns, orderItems: state.orderItems };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(payload)); } catch (_) {}
  if (state.apiAvailable) {
    fetch('/api/state', {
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
