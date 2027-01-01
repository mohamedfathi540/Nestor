/**
 * Nestor Live 3D CAD Studio, Multi-Angle Cover Photo Calibration & Batch Controller
 * (frontend/public/js/model3d-view.js)
 *
 * Upgraded & enhanced from nestor_3d_module:
 *  - Exports `mountNestor3DModule`, `serializeStlMm`, `serializeObjCm`, `buildBinaryStlBlob`,
 *    `evalSeatHeight`, `buildWatertightSeatMesh`, `createNestor3DViewer`
 *  - Exact 1:1 mathematical parity with `backend/app/model3d_engine.py` across all 5 geometry
 *    families and all 10 per-SKU surface profiles (including genus-1 donut & keyhole through-holes)
 *  - Simultaneous 60 FPS mesh & Divergence-Theorem volume updates on every slider drag
 *  - Per-product cover photo + optional extra multi-angle photos calibration via Gemini Vision / OpenCV
 *  - Strict DOM creation (`createElement` / `textContent` / `replaceChildren` — zero `innerHTML`)
 */

import { apiFetch as defaultApiFetch } from './auth.js?v=20261219a';
import {
  state,
  saveUiSession,
  getUniqueProducts,
  getProductCategory,
  getUniqueCategories,
  upsertModel3dSummary,
} from './state.js?v=20261219a';
import { calculateFoamCoreCost } from './cost-calculator.js?v=20261215l';

export const DEFAULT_PHOTO_PARAMS = {
  surfaceProfile: 'coccyx_horned',
  baseWedgeCm: 7.4,
  rearHornGain: 0.0,
  outerSlopeGain: 0.0,
  domeCrownCm: 0.0,
  uSaddleDepth: 0.0,
  wellDepth: 0.0,
  thighChannelDepth: 0.0,
  centerChannelDepth: 0.0,
  botBevelCm: 0.35,
  useSideProfile: true,
  hasCenterHole: false,
  holeWidthCm: 0.0,
  holeDepthCm: 0.0,
  holeOffsetZRatio: 0.5,
  rimFilletCm: 0.75,
  hasCoolingGel: false,
  coverColorHex: '#283882',
};

const FAMILY_LABELS = {
  seat_coccyx: 'Coccyx / Orthopedic Seat',
  backrest_bolstered: 'Bolstered Lumbar Backrest',
  pillow_contoured: 'Contoured Cervical Pillow',
  wedge_block: 'Inclined Support Wedge',
  extruded_profile: 'Extruded Cushion Profile',
};

export function interp1(val, xs, ys) {
  if (!xs?.length) return 6.8;
  if (val <= xs[0]) return ys[0];
  const n = xs.length;
  if (val >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= val) lo = mid;
    else hi = mid;
  }
  const t = (val - xs[lo]) / (xs[hi] - xs[lo] || 1e-9);
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

const _h5MeanCache = new WeakMap();
function meanH5(mesh) {
  let v = _h5MeanCache.get(mesh);
  if (v === undefined) {
    const arr = mesh.h5Perp || [];
    v = arr.length ? arr.reduce((s, x) => s + Number(x), 0) / arr.length : 8.0;
    _h5MeanCache.set(mesh, v);
  }
  return v;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * Per-vertex top-surface height (cm). Mirrors `evaluate_mesh_json` in backend/app/model3d_engine.py 1:1.
 * Height fields are driven by the SKU's own digitized strips (h5Perp side/gusset profile, hfSamples front/end wall).
 */
export function evalSeatHeight(
  mesh,
  x,
  z,
  dEdge,
  sa,
  bucket,
  photoCalibrated = true,
  pp = DEFAULT_PHOTO_PARAMS
) {
  const family = mesh.family || 'seat_coccyx';
  const subMode = mesh.subMode || '';
  const zMax = mesh.zMax || 44.77;
  const t = clamp01(z / zMax);
  const ax = Math.abs(x);
  const halfW = Math.max(1.0, 0.5 * (mesh.widthCm || 44.0));
  const uNorm = clamp01(ax / halfW);
  const axRef = ax * (22.25 / halfW);
  const p = { ...DEFAULT_PHOTO_PARAMS, ...(pp || {}) };
  const rimR = Number.isFinite(Number(p.rimFilletCm)) ? Number(p.rimFilletCm) : 0.75;
  const rimFillet = rimR * Math.exp(-Math.pow(dEdge / 1.45, 1.5));
  const s5 = mesh.s5Frac || [0, 1];
  const h5 = mesh.h5Perp || [8, 8];

  if (family === 'backrest_bolstered') {
    const dSide = interp1(t, s5, h5);
    if (subMode === 'hourglass_knee') {
      const lobeLift = 1.6 * Math.pow(uNorm, 1.5);
      const legSaddle =
        (2.2 + 0.8 * bucket) * (1.0 - 0.75 * uNorm * uNorm) * Math.exp(-Math.pow((t - 0.5) / 0.34, 2));
      return Math.max(1.5, dSide + lobeLift - legSaddle - (photoCalibrated ? rimFillet : 0.0) - 2.0 * sa);
    }
    const endDist = Math.min(z, Math.max(0, zMax - z));
    const endWrapTaper = 0.38 + 0.62 * Math.pow(clamp01(endDist / 4.2), 0.75);
    if (photoCalibrated) {
      const tClipped = Math.max(0.04, Math.min(0.96, t));
      const wingCrown =
        Number(mesh.wingCrownCm ?? 2.15) *
        Math.exp(-Math.pow((uNorm - 0.76) / 0.24, 2)) *
        Math.sin(Math.PI * tClipped);
      const spineCradle =
        (Number(mesh.spineCradleCm ?? 1.15) + 0.75 * bucket) * (1.0 - Math.pow(uNorm, 1.8)) * (0.45 + 0.55 * t);
      const lumbarSwell =
        (Number(mesh.lumbarSwellCm ?? 1.45) - 0.35 * bucket) *
        (1.0 - 0.4 * uNorm * uNorm) *
        Math.exp(-Math.pow((t - 0.3) / 0.24, 2));
      const hRaw = (dSide + wingCrown + lumbarSwell - spineCradle) * endWrapTaper;
      return Math.max(1.4, hRaw - 0.65 * rimFillet - 2.0 * sa);
    }
    const spineCradle = (1.1 + 0.6 * bucket) * (1.0 - Math.pow(uNorm, 1.6));
    return Math.max(1.4, (dSide - spineCradle) * endWrapTaper - 2.0 * sa);
  }

  if (family === 'pillow_contoured') {
    const angU = Math.atan2(x, -(z - 0.46 * zMax));
    const arcFrac = clamp01((angU + Math.PI) / (2.0 * Math.PI));
    const wave = interp1(arcFrac, s5, h5);
    const tubeDome = 2.15 * Math.pow(clamp01(dEdge / 3.8), 0.65);
    const neckCradle =
      (0.85 + 0.55 * bucket) * Math.exp(-Math.pow(uNorm / 0.42, 2)) * Math.exp(-Math.pow((t - 0.62) / 0.26, 2));
    const hRaw = 0.86 * wave + tubeDome - neckCradle;
    return Math.max(2.0, hRaw - (photoCalibrated ? 1.15 * rimFillet : 0.0) - 2.0 * sa);
  }

  if (family === 'wedge_block') {
    const hLong = interp1(t, s5, h5);
    const rimTerm = photoCalibrated ? rimFillet : 0.0;
    if (mesh.hasCrossProfile) {
      const hCross = interp1(x, mesh.xfSamples, mesh.hfSamples);
      const h5Max = Math.max(1.0, ...h5.map(Number));
      const longScale = hLong / h5Max;
      const valleyBoost = 0.75 * bucket * Math.exp(-Math.pow(uNorm / 0.42, 2));
      return Math.max(1.5, hCross * longScale - valleyBoost - rimTerm - 2.0 * sa);
    }
    if (subMode === 'leg_channel') {
      const ch = Number(mesh.legChannelDepthCm ?? p.centerChannelDepth ?? 3.2);
      const sideBolster = 1.8 * Math.exp(-Math.pow((uNorm - 0.78) / 0.26, 2));
      const legValley = (Math.max(2.6, ch) + 0.85 * bucket) * Math.exp(-Math.pow(uNorm / 0.42, 2));
      return Math.max(1.5, hLong + sideBolster - legValley - rimTerm - 2.0 * sa);
    }
    const ch = Number(mesh.legChannelDepthCm ?? p.centerChannelDepth ?? 0.6);
    const centerDip = (Math.max(0.6, ch) + 0.6 * bucket) * (1.0 - uNorm * uNorm) * Math.sin(Math.PI * t);
    return Math.max(1.2, hLong - centerDip - rimTerm - 2.0 * sa);
  }

  if (family === 'extruded_profile') {
    const flatH = Number(mesh.extrudeHeightCm ?? 7.5) - 0.6 * bucket;
    return Math.max(1.2, flatH - (photoCalibrated ? rimFillet : 0.0) - 2.0 * sa);
  }

  // Seat family — driven by the SKU's own side/gusset strip profile when useSideProfile=true
  const hFront = interp1(x, mesh.xfSamples, mesh.hfSamples);
  const hasFrontWall = mesh.hasFrontWall === true;
  const useSide = Boolean(mesh.useSideProfile ?? p.useSideProfile ?? false);
  const hSidePat = interp1(t, s5, h5);

  if (photoCalibrated) {
    const baseWedge = Number(p.baseWedgeCm ?? 7.4);
    const baseProfile = useSide ? hSidePat * (baseWedge / Math.max(1.0, meanH5(mesh))) : baseWedge;
    const rearHorn =
      Number(p.rearHornGain ?? 0) *
      Math.exp(-Math.pow((axRef - 8.2) / 7.8, 2)) *
      Math.exp(-Math.pow((t - 0.15) / 0.25, 2));
    const outerSlope =
      Number(p.outerSlopeGain ?? 0) *
      Math.exp(-Math.pow((axRef - 17.5) / 6.0, 2)) *
      Math.exp(-Math.pow((t - 0.25) / 0.36, 2));
    const domeGain = Number(p.domeCrownCm ?? 0);
    const domeProfile =
      domeGain > 0.05 ? (domeGain - 0.45 * bucket) * Math.pow(clamp01(dEdge / 5.2), 0.72) : 0.0;
    const uSaddle =
      Number(p.uSaddleDepth ?? 0) *
      Math.exp(-Math.pow(axRef / 5.2, 2.2)) *
      Math.exp(-Math.pow((t - 0.31) / 0.22, 2));
    const inward = Math.pow(clamp01((dEdge - 2.2) / 3.2), 1.2);
    const wellGain = Number(p.wellDepth ?? 0);
    const well =
      wellGain > 0.05 || Math.abs(bucket) > 0.05
        ? Math.max(0, wellGain + bucket) * inward * Math.exp(-Math.pow((t - 0.56) / 0.3, 2))
        : 0.0;
    const thighGain = Number(p.thighChannelDepth ?? 0);
    const thigh =
      thighGain > 0.05 || (hasFrontWall && bucket > 0.1)
        ? Math.max(0, thighGain + 0.5 * bucket) *
          Math.exp(-Math.pow((axRef - 10.5) / 5.8, 2)) *
          Math.exp(-Math.pow((t - 0.72) / 0.26, 2))
        : 0.0;
    const centerCh = Number(p.centerChannelDepth ?? 0);
    const slotGroove =
      centerCh > 0.05
        ? centerCh * Math.exp(-Math.pow(axRef / 4.2, 2)) * Math.exp(-Math.pow((t - 0.24) / 0.26, 2))
        : 0.0;
    const minFloor = useSide || domeGain > 0.05 ? 2.6 : 4.6 - 0.3 * bucket;
    const hBody = Math.max(
      minFloor,
      baseProfile + rearHorn + outerSlope + domeProfile - uSaddle - well - thigh - slotGroove
    );
    let hRaw = hBody;
    if (hasFrontWall) {
      const wFront = Math.pow(clamp01((t - 0.68) / 0.32), 1.6);
      hRaw = hBody * (1.0 - wFront) + hFront * wFront;
    }
    return Math.max(1.5, hRaw - rimFillet - 2.0 * sa);
  }

  // 2D-pattern-only baseline (Before cover-photo calibration)
  const hSide = hSidePat;
  if (hasFrontWall) {
    const uAbs = Math.min(1.0, axRef / 21.0);
    const hRear = 4.9 + (hSide - 4.9) * Math.pow(uAbs, 1.6);
    const thighGroove = Math.exp(-Math.pow((axRef - 10.5) / 6.2, 2));
    let hMid = hSide - (1.8 + bucket) * thighGroove * (0.4 + 0.6 * Math.sin(Math.PI * t));
    const rearBlend = clamp01((t - 0.18) / 0.35);
    hMid = hMid * rearBlend + hRear * (1.0 - rearBlend);
    const wFront = Math.pow(clamp01((t - 0.62) / 0.38), 1.5);
    return Math.max(1.5, hMid * (1.0 - wFront) + hFront * wFront - 2.0 * sa);
  }
  return Math.max(1.5, hSide - 0.5 * bucket - 2.0 * sa);
}

function resolvePartMeta(mesh) {
  const list = Array.isArray(mesh.patternParts3d) && mesh.patternParts3d.length
    ? mesh.patternParts3d
    : [
        { partIndex: 0, name: 'Top', role: 'Top Surface', colorHex: '#0ea5e9' },
        { partIndex: 1, name: 'Base', role: 'Bottom Base', colorHex: '#f59e0b' },
        { partIndex: 2, name: 'Walls', role: 'Side Walls', colorHex: '#10b981' },
      ];
  const byIdx = new Map(list.map((p) => [Number(p.partIndex), p]));
  const topIdx = Number(mesh.topPartIdx ?? list[0].partIndex);
  const botIdx = Number(mesh.botPartIdx ?? (list[1] ? list[1].partIndex : topIdx));
  const fallbackWall = Array.isArray(mesh.patternParts3d) && mesh.patternParts3d.length ? topIdx : 2;
  const edgeParts = Array.isArray(mesh.bndEdgePart) ? mesh.bndEdgePart : null;
  return { byIdx, topIdx, botIdx, fallbackWall, edgeParts };
}

/**
 * Builds the watertight solid and groups every triangle by the SKU's REAL digitized pattern part.
 * `parts` keys: `${partIndex}:top`, `${partIndex}:topGel`, `${partIndex}:bottom`, `${partIndex}:wall:<front|rear|left|right>`.
 */
export function buildWatertightSeatMesh(
  mesh,
  sa = 0.0,
  bucket = 0.0,
  photoCalibrated = true,
  photoParams = DEFAULT_PHOTO_PARAMS
) {
  const p = { ...DEFAULT_PHOTO_PARAMS, ...(photoParams || {}) };
  const baseArea = Math.max(1.0, mesh.baseArea || 1500);
  const basePerim = mesh.basePerim || 180;
  const scaleXY = Math.max(0.7, 1.0 - (sa * basePerim) / (2.0 * baseArea));
  const splayRatio = mesh.splayRatio || 1.0;
  const topScaleX = mesh.topScaleX || 1.0;
  const topScaleZ = mesh.topScaleZ || 1.0;
  const zMax = mesh.zMax || 44.77;
  const zCenter = zMax * 0.5;
  const botBevelR = Number(mesh.botBevelCm ?? p.botBevelCm ?? 0.35);
  const N = mesh.verts.length;
  const botPos = new Array(N);
  const topPos = new Array(N);
  let maxH = 0;

  for (let i = 0; i < N; i++) {
    const [vx, vz] = mesh.verts[i];
    const d = mesh.distBnd[i];
    const h = evalSeatHeight(mesh, vx, vz, d, sa, bucket, photoCalibrated, p);
    if (h > maxH) maxH = h;
    const by =
      botBevelR > 0.05 && photoCalibrated
        ? Math.min(h * 0.44, botBevelR * Math.exp(-Math.pow(d / 1.85, 1.35)))
        : 0.0;
    botPos[i] = [vx * scaleXY, by, (vz - zCenter) * scaleXY];
    topPos[i] = [vx * scaleXY * splayRatio * topScaleX, h, (vz - zCenter) * scaleXY * topScaleZ];
  }

  const meta = resolvePartMeta(mesh);
  const parts = {};
  const partKeyMeta = {};
  const allTris = [];
  const addTri = (key, partIndex, kind, side, a, b, c) => {
    if (!parts[key]) {
      parts[key] = [];
      partKeyMeta[key] = { partIndex, kind, side };
    }
    parts[key].push(a, b, c);
    allTris.push([a, b, c]);
  };

  const hasGel = Boolean(p.hasCoolingGel) && (mesh.family || 'seat_coccyx') === 'seat_coccyx';
  const gelFlags = mesh.gelFlags || [];
  for (const [i0, i1, i2] of mesh.tris) {
    const gelCount = hasGel ? (gelFlags[i0] || 0) + (gelFlags[i1] || 0) + (gelFlags[i2] || 0) : 0;
    const topKind = gelCount >= 2 ? 'topGel' : 'top';
    addTri(`${meta.topIdx}:${topKind}`, meta.topIdx, topKind, '', topPos[i0], topPos[i2], topPos[i1]);
    addTri(`${meta.botIdx}:bottom`, meta.botIdx, 'bottom', '', botPos[i0], botPos[i1], botPos[i2]);
  }

  for (let e = 0; e < mesh.bndEdges.length; e++) {
    const [u, v] = mesh.bndEdges[e];
    const pIdx = meta.edgeParts ? Number(meta.edgeParts[e] ?? meta.fallbackWall) : meta.fallbackWall;
    const mx = 0.5 * (mesh.verts[u][0] + mesh.verts[v][0]);
    const mz = 0.5 * (mesh.verts[u][1] + mesh.verts[v][1]) - zCenter;
    const side =
      Math.abs(mz) / Math.max(1, zCenter) > Math.abs(mx) / Math.max(1, 0.5 * (mesh.widthCm || 44))
        ? mz > 0 ? 'front' : 'rear'
        : mx < 0 ? 'left' : 'right';
    const key = `${pIdx}:wall:${side}`;
    addTri(key, pIdx, 'wall', side, botPos[u], topPos[u], topPos[v]);
    addTri(key, pIdx, 'wall', side, botPos[u], topPos[v], botPos[v]);
  }

  let signedVol = 0;
  let surfArea = 0;
  for (const [a, b, c] of allTris) {
    signedVol +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6.0;
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    surfArea += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
  }

  const effW = (mesh.widthCm || 44.0) * scaleXY * Math.max(1.0, splayRatio * topScaleX);
  const effD = (mesh.depthCm || zMax) * scaleXY * Math.max(1.0, topScaleZ);

  return {
    parts,
    partKeyMeta,
    partMetaByIdx: meta.byIdx,
    allTris,
    botPos,
    topPos,
    volumeCm3: Math.abs(signedVol),
    surfaceAreaCm2: surfArea,
    dims: [effW, effD, maxH],
  };
}

// ==================== CLIENT-SIDE 1:1 STL (BINARY + ASCII) & GROUPED OBJ EXPORTERS ====================

export function serializeStlMm(allTris, solidName = 'Nestor_3D_Model_mm') {
  const safeSolid = String(solidName || 'Nestor_3D_Model_mm').replace(/[^A-Za-z0-9._-]+/g, '_');
  const lines = [`solid ${safeSolid}`];
  for (let i = 0; i < allTris.length; i++) {
    const [a, b, c] = allTris[i];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    lines.push(`  facet normal ${nx.toFixed(6)} ${ny.toFixed(6)} ${nz.toFixed(6)}`);
    lines.push('    outer loop');
    lines.push(`      vertex ${(a[0] * 10).toFixed(3)} ${(a[1] * 10).toFixed(3)} ${(a[2] * 10).toFixed(3)}`);
    lines.push(`      vertex ${(b[0] * 10).toFixed(3)} ${(b[1] * 10).toFixed(3)} ${(b[2] * 10).toFixed(3)}`);
    lines.push(`      vertex ${(c[0] * 10).toFixed(3)} ${(c[1] * 10).toFixed(3)} ${(c[2] * 10).toFixed(3)}`);
    lines.push('    endloop');
    lines.push('  endfacet');
  }
  lines.push(`endsolid ${safeSolid}`);
  return lines.join('\n');
}

export function serializeObjCm(parts, header = 'Nestor 3D Model (units: cm)', built = null) {
  const safeHeader = String(header || 'Nestor 3D Model').replace(/[\r\n]+/g, ' ');
  const lines = [`# ${safeHeader}`, '# Units: centimeters (cm)', '# Groups = actual digitized pattern parts of this SKU'];
  const keyMeta = built?.partKeyMeta || {};
  const byIdx = built?.partMetaByIdx || new Map();
  const safe = (s) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const grouped = new Map();
  for (const key of Object.keys(parts)) {
    const km = keyMeta[key] || { partIndex: key, kind: key };
    const pm = byIdx.get ? byIdx.get(Number(km.partIndex)) : null;
    const base = pm
      ? `Part${Number(km.partIndex) + 1}_${safe(pm.id)}_${safe(pm.role)}`
      : `Group_${safe(key)}`;
    const gName = km.kind === 'bottom' ? `${base}_Bottom` : base;
    if (!grouped.has(gName)) grouped.set(gName, []);
    grouped.get(gName).push(...parts[key]);
  }
  let vIdx = 1;
  for (const [gName, arr] of grouped) {
    if (!arr.length) continue;
    lines.push(`g ${gName}`);
    for (let i = 0; i < arr.length; i += 3) {
      const a = arr[i];
      const b = arr[i + 1];
      const c = arr[i + 2];
      lines.push(`v ${a[0].toFixed(4)} ${a[1].toFixed(4)} ${a[2].toFixed(4)}`);
      lines.push(`v ${b[0].toFixed(4)} ${b[1].toFixed(4)} ${b[2].toFixed(4)}`);
      lines.push(`v ${c[0].toFixed(4)} ${c[1].toFixed(4)} ${c[2].toFixed(4)}`);
      lines.push(`f ${vIdx} ${vIdx + 1} ${vIdx + 2}`);
      vIdx += 3;
    }
  }
  return lines.join('\n');
}

export function buildBinaryStlBlob(allTrisCm, title = 'NestorModel') {
  const numTris = allTrisCm.length;
  const buf = new ArrayBuffer(84 + numTris * 50);
  const view = new DataView(buf);
  const headerStr = `Nestor 1:1 mm STL - ${title}`.slice(0, 78);
  for (let i = 0; i < headerStr.length; i++) {
    view.setUint8(i, headerStr.charCodeAt(i) & 0x7f);
  }
  view.setUint32(80, numTris, true);

  let offset = 84;
  for (let i = 0; i < numTris; i++) {
    const [a, b, c] = allTrisCm[i];
    const ax = a[0] * 10;
    const ay = a[1] * 10;
    const az = a[2] * 10;
    const bx = b[0] * 10;
    const by = b[1] * 10;
    const bz = b[2] * 10;
    const cx = c[0] * 10;
    const cy = c[1] * 10;
    const cz = c[2] * 10;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }
  return new Blob([buf], { type: 'model/stl' });
}

function triggerFileDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function compressPhotoFileToDataUrl(file, maxDim = 960, quality = 0.84) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

// ==================== THREE.JS R128 VIEWPORT ENGINE ====================

export function createNestor3DViewer(wrapEl, canvasEl, onMetricsChange) {
  const THREE = window.THREE;
  if (!THREE || !wrapEl || !canvasEl) return null;

  const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 500);

  // Studio 4-light rig
  scene.add(new THREE.HemisphereLight(0xf0f9ff, 0x1e293b, 0.95));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  keyLight.position.set(45, 75, 55);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
  rimLight.position.set(-50, 35, -45);
  scene.add(rimLight);
  const fillLight = new THREE.DirectionalLight(0xfde68a, 0.25);
  fillLight.position.set(0, -25, 45);
  scene.add(fillLight);

  const grid = new THREE.GridHelper(80, 8, 0x38bdf8, 0x1e293b);
  grid.position.y = -0.1;
  scene.add(grid);

  const cushionGroup = new THREE.Group();
  scene.add(cushionGroup);

  const viewerState = {
    meshJson: null,
    sa: 0.0,
    bucket: 0.0,
    density: 50,
    foamCostPerKg: 145,
    mode: 'cover',
    exploded: false,
    autoSpin: false,
    photoCalibrated: true,
    photoParams: { ...DEFAULT_PHOTO_PARAMS },
    lastBuilt: null,
  };

  function makeGeo(triVerts) {
    const pos = new Float32Array(triVerts.length * 3);
    for (let i = 0; i < triVerts.length; i++) {
      pos[i * 3] = triVerts[i][0];
      pos[i * 3 + 1] = triVerts[i][1];
      pos[i * 3 + 2] = triVerts[i][2];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    return geo;
  }

  const SIDE_DIR = { front: [0, 0, 1], rear: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0] };

  function parseHex(hex, fallback) {
    const n = parseInt(String(hex || '').replace('#', ''), 16);
    return Number.isFinite(n) ? n : fallback;
  }

  function getMaterial(key, km, built) {
    const wire = viewerState.mode === 'wireframe';
    const kind = km?.kind || 'top';
    const pm = built?.partMetaByIdx?.get ? built.partMetaByIdx.get(Number(km?.partIndex)) : null;
    if (viewerState.mode === 'parts' || viewerState.mode === 'wireframe') {
      let c = new THREE.Color(parseHex(pm?.colorHex, 0x0ea5e9));
      if (kind === 'bottom') c = c.multiplyScalar(0.62);
      return new THREE.MeshStandardMaterial({
        color: c.getHex(),
        roughness: 0.72,
        metalness: 0.05,
        wireframe: wire,
        side: THREE.DoubleSide,
      });
    }
    if (viewerState.mode === 'gel') {
      const isGel = kind === 'topGel';
      return new THREE.MeshStandardMaterial({
        color: isGel ? 0x0284c7 : 0xf1ede4,
        roughness: isGel ? 0.25 : 0.88,
        metalness: isGel ? 0.12 : 0.02,
        side: THREE.DoubleSide,
      });
    }
    if (viewerState.mode === 'black') {
      return new THREE.MeshStandardMaterial({
        color: kind === 'bottom' ? 0x0b0f19 : 0x181c26,
        roughness: 0.84,
        metalness: 0.04,
        side: THREE.DoubleSide,
      });
    }
    const coverHex = parseHex(viewerState.photoParams.coverColorHex, 0x283882);
    const factor = kind === 'bottom' ? 0.55 : kind === 'wall' ? 0.85 : 1.0;
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(coverHex).multiplyScalar(factor).getHex(),
      roughness: 0.76,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
  }

  function explodeOffset(km) {
    if (!viewerState.exploded || !km) return [0, 0, 0];
    if (km.kind === 'top' || km.kind === 'topGel') return [0, 6.5, 0];
    if (km.kind === 'bottom') return [0, -5.5, 0];
    const d = SIDE_DIR[km.side] || [0, 0, 0];
    return [d[0] * 6, 0, d[2] * 6];
  }

  function rebuildScene() {
    if (!viewerState.meshJson) return;
    while (cushionGroup.children.length > 0) {
      const child = cushionGroup.children[0];
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
      cushionGroup.remove(child);
    }

    const built = buildWatertightSeatMesh(
      viewerState.meshJson,
      viewerState.sa,
      viewerState.bucket,
      viewerState.photoCalibrated,
      viewerState.photoParams
    );
    viewerState.lastBuilt = built;

    for (const key of Object.keys(built.parts)) {
      const tris = built.parts[key];
      if (!tris?.length) continue;
      const km = built.partKeyMeta[key];
      const meshObj = new THREE.Mesh(makeGeo(tris), getMaterial(key, km, built));
      meshObj.position.set(...explodeOffset(km));
      cushionGroup.add(meshObj);
    }

    if (onMetricsChange) {
      const volCm3 = built.volumeCm3;
      const patArea = Number(viewerState.meshJson.patternAreaCm2) || built.surfaceAreaCm2;
      const surfArea = built.surfaceAreaCm2;
      onMetricsChange({
        volumeCm3: volCm3,
        volumeLiters: volCm3 / 1000.0,
        surfaceAreaCm2: surfArea,
        patternAreaCm2: patArea,
        surfaceMatchPct: patArea > 0 ? (100.0 * surfArea) / patArea : 100.0,
        dimsCm: built.dims,
        estFoamWeightG: volCm3 * (viewerState.density / 1000.0),
        state: { ...viewerState },
      });
    }
  }

  const orbit = {
    theta: 0.62,
    phi: 0.94,
    radius: 76,
    target: new THREE.Vector3(0, 5, 0),
    dragging: false,
    lx: 0,
    ly: 0,
  };
  const presets = {
    iso: { theta: 0.62, phi: 0.94, radius: 76 },
    front: { theta: 0, phi: 1.30, radius: 70 },
    rear: { theta: Math.PI, phi: 0.98, radius: 74 },
    side: { theta: Math.PI / 2, phi: 1.36, radius: 74 },
    top: { theta: 0, phi: 0.12, radius: 82 },
  };

  function updateCamera() {
    const sp = Math.sin(orbit.phi);
    camera.position.set(
      orbit.target.x + orbit.radius * sp * Math.sin(orbit.theta),
      orbit.target.y + orbit.radius * Math.cos(orbit.phi),
      orbit.target.z + orbit.radius * sp * Math.cos(orbit.theta)
    );
    camera.lookAt(orbit.target);
  }

  function resizeViewport() {
    const w = wrapEl.clientWidth;
    const h = wrapEl.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  wrapEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    orbit.dragging = true;
    orbit.lx = e.clientX;
    orbit.ly = e.clientY;
    try {
      wrapEl.setPointerCapture(e.pointerId);
    } catch (_) {}
  });
  wrapEl.addEventListener('pointermove', (e) => {
    if (!orbit.dragging) return;
    orbit.theta -= (e.clientX - orbit.lx) * 0.008;
    orbit.phi = Math.max(0.12, Math.min(Math.PI - 0.12, orbit.phi - (e.clientY - orbit.ly) * 0.008));
    orbit.lx = e.clientX;
    orbit.ly = e.clientY;
    updateCamera();
  });
  wrapEl.addEventListener('pointerup', (e) => {
    orbit.dragging = false;
    try {
      wrapEl.releasePointerCapture(e.pointerId);
    } catch (_) {}
  });
  wrapEl.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      orbit.radius = Math.max(28, Math.min(165, orbit.radius + e.deltaY * 0.06));
      updateCamera();
    },
    { passive: false }
  );

  const ro = new ResizeObserver(resizeViewport);
  ro.observe(wrapEl);
  updateCamera();
  resizeViewport();

  (function animate() {
    requestAnimationFrame(animate);
    if (viewerState.autoSpin && !orbit.dragging && viewerState.meshJson) {
      orbit.theta += 0.0065;
      updateCamera();
    }
    renderer.render(scene, camera);
  })();

  return {
    state: viewerState,
    resize: resizeViewport,
    rebuildScene,
    loadProduct(meshJson, photoParams, overrides = {}) {
      viewerState.meshJson = meshJson;
      viewerState.photoParams = { ...DEFAULT_PHOTO_PARAMS, ...(photoParams || {}) };
      if (overrides.sa !== undefined) viewerState.sa = Number(overrides.sa) || 0;
      if (overrides.bucket !== undefined) viewerState.bucket = Number(overrides.bucket) || 0;
      if (overrides.density !== undefined) viewerState.density = Number(overrides.density) || 50;
      if (overrides.foamCostPerKg !== undefined) {
        viewerState.foamCostPerKg = Number(overrides.foamCostPerKg) || 145;
      }
      if (overrides.photoCalibrated !== undefined) {
        viewerState.photoCalibrated = Boolean(overrides.photoCalibrated);
      }
      // Auto-scale orbit radius comfortably to large or small products
      const maxSpan = Math.max(meshJson?.widthCm || 44, meshJson?.depthCm || 44);
      const scale = Math.max(0.72, Math.min(1.45, maxSpan / 44.5));
      orbit.radius = Math.round(76 * scale);
      updateCamera();
      resizeViewport();
      rebuildScene();
    },
    setParam(key, value) {
      viewerState[key] = value;
      if (key === 'autoSpin') return;
      rebuildScene();
    },
    setPhotoParam(key, value) {
      viewerState.photoParams = { ...viewerState.photoParams, [key]: value };
      rebuildScene();
    },
    setPhotoParams(photoParams) {
      viewerState.photoParams = { ...viewerState.photoParams, ...(photoParams || {}) };
      viewerState.photoCalibrated = true;
      rebuildScene();
    },
    setCamera(name) {
      const p = presets[name];
      if (!p) return;
      const maxSpan = Math.max(
        viewerState.meshJson?.widthCm || 44,
        viewerState.meshJson?.depthCm || 44
      );
      const scale = Math.max(0.72, Math.min(1.45, maxSpan / 44.5));
      orbit.theta = p.theta;
      orbit.phi = p.phi;
      orbit.radius = Math.round(p.radius * scale);
      updateCamera();
    },
    getBuiltMesh: () => viewerState.lastBuilt,
  };
}

// ==================== MODULAR MOUNT API (`mountNestor3DModule`) ====================

/**
 * Mounts the full interactive Three.js r128 CAD viewer + live 60-FPS controls inside `rootEl`.
 * Compatible with standalone `model3d-panel.html` AND Nestor's integrated `#nestor-3d-root` tab.
 */
export function mountNestor3DModule(
  rootEl,
  {
    apiFetch = defaultApiFetch,
    onToast = () => {},
    onRecordLoaded = () => {},
  } = {}
) {
  if (!rootEl) return null;
  const $ = (sel) => rootEl.querySelector(sel);
  const wrapEl = $('#m3d-viewport-wrap') || $('#m3d-canvas-wrap');
  const canvasEl = $('#m3d-three-canvas') || $('#m3d-canvas');
  if (!wrapEl || !canvasEl || !window.THREE) return null;

  const moduleState = {
    product: '',
    record: null,
    extraPhotoDataUrls: [],
  };

  function setTxt(sel, val) {
    const el = $(sel);
    if (el) el.textContent = val;
  }

  function syncAdvancedSliders(pp) {
    const p = { ...DEFAULT_PHOTO_PARAMS, ...(pp || {}) };
    const pairs = [
      ['#m3d-adv-base', '#m3d-val-adv-base', Number(p.baseWedgeCm ?? 7.4), 'cm'],
      ['#m3d-adv-horn', '#m3d-val-adv-horn', Number(p.rearHornGain ?? 0), 'cm'],
      ['#m3d-adv-slope', '#m3d-val-adv-slope', Number(p.outerSlopeGain ?? 0), 'cm'],
      ['#m3d-adv-dome', '#m3d-val-adv-dome', Number(p.domeCrownCm ?? 0), 'cm'],
      ['#m3d-adv-saddle', '#m3d-val-adv-saddle', Number(p.uSaddleDepth ?? 0), 'cm'],
      ['#m3d-adv-channel', '#m3d-val-adv-channel', Number(p.centerChannelDepth ?? 0), 'cm'],
    ];
    for (const [inSel, lblSel, num, unit] of pairs) {
      const inp = $(inSel);
      if (inp) inp.value = String(num);
      setTxt(lblSel, `${num.toFixed(1)} ${unit}`);
    }
    const chkGel = $('#m3d-chk-gel');
    if (chkGel) chkGel.checked = Boolean(p.hasCoolingGel);
    const profPill = $('#m3d-profile-pill');
    if (profPill) {
      const holeSuffix = p.hasCenterHole ? ' · through-hole' : '';
      profPill.textContent = `${p.surfaceProfile || 'auto'}${holeSuffix}`;
    }
  }

  function renderPartSummaryCards(partSummary, totalAreaCm2) {
    const listEl = $('#m3d-parts-summary-list');
    if (!listEl) return;
    const items = Array.isArray(partSummary) ? partSummary : [];
    setTxt('#m3d-parts-count-badge', `${items.length} part${items.length === 1 ? '' : 's'}`);
    setTxt(
      '#m3d-parts-total-area',
      totalAreaCm2 ? `${Math.round(totalAreaCm2).toLocaleString()} cm² 2D pattern` : '-- cm²'
    );

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'text-xs text-slate-400 col-span-full';
      empty.textContent = 'No pattern part breakdown available.';
      listEl.replaceChildren(empty);
      return;
    }

    const cards = items.map((pt) => {
      const card = document.createElement('div');
      card.className =
        'rounded-xl bg-slate-950/75 border border-slate-800 px-3 py-2 flex items-center justify-between gap-2.5 text-xs';

      const colorHex = /^#[0-9a-fA-F]{6}$/.test(String(pt.colorHex || ''))
        ? pt.colorHex
        : '#0ea5e9';

      const leftGroup = document.createElement('div');
      leftGroup.className = 'flex items-center gap-2.5 min-w-0';

      // Mini 2D SVG silhouette of the actual digitized pattern polygon in the exact 3D Pattern Parts color
      const thumbWrap = document.createElement('div');
      thumbWrap.className =
        'w-10 h-10 rounded-lg bg-slate-900 border border-slate-800 shrink-0 flex items-center justify-center p-1';
      if (Array.isArray(pt.polyNorm) && pt.polyNorm.length >= 3) {
        const wCm = Math.max(0.5, Number(pt.widthCm || 1));
        const hCm = Math.max(0.5, Number(pt.heightCm || 1));
        const scale = 30 / Math.max(wCm, hCm);
        const drawW = wCm * scale;
        const drawH = hCm * scale;
        const ox = (36 - drawW) * 0.5;
        const oy = (36 - drawH) * 0.5;
        const ptsAttr = pt.polyNorm
          .map((xy) => `${(ox + Number(xy[0]) * drawW).toFixed(1)},${(oy + Number(xy[1]) * drawH).toFixed(1)}`)
          .join(' ');
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 36 36');
        svg.setAttribute('class', 'w-full h-full');
        const poly = document.createElementNS(svgNS, 'polygon');
        poly.setAttribute('points', ptsAttr);
        poly.setAttribute('fill', colorHex);
        poly.setAttribute('fill-opacity', '0.28');
        poly.setAttribute('stroke', colorHex);
        poly.setAttribute('stroke-width', '1.6');
        poly.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(poly);
        thumbWrap.appendChild(svg);
      } else {
        const dot = document.createElement('span');
        dot.className = 'w-3 h-3 rounded-full';
        dot.style.backgroundColor = colorHex;
        thumbWrap.appendChild(dot);
      }

      const left = document.createElement('div');
      left.className = 'min-w-0';
      const titleRow = document.createElement('div');
      titleRow.className = 'flex items-center gap-1.5 min-w-0';
      const swatch = document.createElement('span');
      swatch.className = 'w-2 h-2 rounded-full shrink-0';
      swatch.style.backgroundColor = colorHex;
      const title = document.createElement('span');
      title.className = 'font-semibold text-slate-100 truncate';
      title.dir = 'auto';
      title.textContent = pt.name || 'Part';
      titleRow.append(swatch, title);

      const roleLine = document.createElement('div');
      roleLine.className = 'text-[10.5px] font-medium text-sky-300/90 truncate';
      roleLine.textContent = pt.role || '3D Pattern Panel';

      const sub = document.createElement('div');
      sub.className = 'text-[10.5px] text-slate-400 truncate';
      sub.dir = 'auto';
      sub.textContent = `${pt.fabric || 'Fabric'} · ×${pt.qty || 1}`;
      left.append(titleRow, roleLine, sub);
      leftGroup.append(thumbWrap, left);

      const right = document.createElement('div');
      right.className = 'text-right shrink-0 font-mono';
      const dims = document.createElement('div');
      dims.className = 'text-[11px] font-semibold text-sky-300 tabular-nums';
      dims.textContent = `${Number(pt.widthCm || 0).toFixed(1)}×${Number(pt.heightCm || 0).toFixed(1)} cm`;
      const area = document.createElement('div');
      area.className = 'text-[10px] text-slate-400 tabular-nums';
      area.textContent = `${Math.round(Number(pt.areaCm2 || 0) * Number(pt.qty || 1)).toLocaleString()} cm²`;
      right.append(dims, area);

      card.append(leftGroup, right);
      return card;
    });
    listEl.replaceChildren(...cards);
  }

  function renderExtraPhotosStrip() {
    const wrap = $('#m3d-extra-photos-wrap');
    const strip = $('#m3d-extra-photos-strip');
    if (!wrap || !strip) return;
    if (!moduleState.extraPhotoDataUrls.length) {
      wrap.classList.add('hidden');
      strip.replaceChildren();
      return;
    }
    wrap.classList.remove('hidden');
    const nodes = moduleState.extraPhotoDataUrls.map((url, idx) => {
      const img = document.createElement('img');
      img.src = url;
      img.alt = `Angle ${idx + 1}`;
      img.className = 'w-10 h-10 rounded object-cover border border-indigo-400/50 bg-white';
      return img;
    });
    const badge = document.createElement('span');
    badge.className = 'text-[11px] text-indigo-300 font-semibold pl-1';
    badge.textContent = `${moduleState.extraPhotoDataUrls.length} extra angle(s)`;
    strip.replaceChildren(...nodes, badge);
  }

  const viewer = createNestor3DViewer(wrapEl, canvasEl, (m) => {
    setTxt('#m3d-out-vol-l', `${m.volumeLiters.toFixed(3)} L`);
    setTxt('#m3d-out-vol-cm3', `(${Math.round(m.volumeCm3).toLocaleString()} cm³)`);
    const [w, d, h] = m.dimsCm;
    setTxt('#m3d-out-dims', `${w.toFixed(1)} × ${d.toFixed(1)} × ${h.toFixed(1)} cm`);
    setTxt('#m3d-out-area', `${Math.round(m.surfaceAreaCm2).toLocaleString()} cm²`);
    setTxt('#m3d-out-match', `${m.surfaceMatchPct.toFixed(1)}% of 2D`);
    setTxt('#m3d-out-weight', `${Math.round(m.estFoamWeightG).toLocaleString()} g`);

    const costInfo = calculateFoamCoreCost({
      estFoamWeightG: m.estFoamWeightG,
      foamCostPerKg: m.state.foamCostPerKg ?? state.foamCostPerKg ?? 145,
      unitsCut: 1,
    });
    setTxt('#m3d-out-foam-cost', `${costInfo.foamCostPerUnitEgp.toFixed(1)} EGP/pc`);

    setTxt('#m3d-badge-sa', `${m.state.sa.toFixed(2)} cm seam`);
    setTxt('#m3d-val-sa', `${m.state.sa.toFixed(2)} cm`);
    const bLabel =
      Math.abs(m.state.bucket) < 0.04
        ? 'Calibrated'
        : m.state.bucket > 0
          ? 'Deeper'
          : 'Fuller';
    setTxt(
      '#m3d-val-bucket',
      `${m.state.bucket > 0 ? '+' : ''}${m.state.bucket.toFixed(1)} cm (${bLabel})`
    );
    const rimVal = Number(m.state.photoParams?.rimFilletCm ?? 0.75);
    setTxt('#m3d-val-rim', `${rimVal.toFixed(2)} cm`);
    setTxt('#m3d-val-density', `${m.state.density} kg/m³`);
  });

  function syncToolbarPills() {
    if (!viewer) return;
    rootEl.querySelectorAll('.m3d-mode-btn').forEach((btn) => {
      const mode = btn.dataset.mode || btn.dataset.m3dMode;
      btn.classList.toggle('pill-active', mode === viewer.state.mode);
    });
    $('#m3d-btn-explode')?.classList.toggle('pill-active', Boolean(viewer.state.exploded));
    $('#m3d-btn-spin')?.classList.toggle('pill-active', Boolean(viewer.state.autoSpin));

    const cmpBtn = $('#m3d-btn-compare');
    if (cmpBtn) {
      const cal = Boolean(viewer.state.photoCalibrated);
      const sku = moduleState.product;
      cmpBtn.textContent = cal
        ? sku
          ? `Cover Photo 3D (${sku})`
          : 'Multi-View Photo'
        : '2D-Only (Before)';
      cmpBtn.classList.toggle('pill-active', cal);
    }
  }

  function syncCoverCard(rec) {
    const prod = rec?.product || rec?.modelCode || moduleState.product;
    const coverUrl =
      rec?.coverDataUrl || (prod && state.productCovers ? state.productCovers[prod] : '') || '';
    const hasPhoto = typeof coverUrl === 'string' && coverUrl.startsWith('data:image/');

    const imgEl = $('#m3d-cover-preview');
    const emptyEl = $('#m3d-cover-empty');
    if (imgEl) {
      if (hasPhoto) {
        imgEl.src = coverUrl;
        imgEl.alt = `${prod} cover reference`;
        imgEl.classList.remove('hidden');
        emptyEl?.classList.add('hidden');
      } else {
        imgEl.removeAttribute('src');
        imgEl.classList.add('hidden');
        emptyEl?.classList.remove('hidden');
      }
    }

    const hex =
      viewer?.state?.photoParams?.coverColorHex || rec?.coverColorHex || '#283882';
    const picker = $('#m3d-cover-color-picker');
    if (picker && /^#[0-9a-fA-F]{6}$/.test(hex)) {
      picker.value = hex;
    }
    setTxt('#m3d-cover-hex-label', String(hex).toUpperCase());

    const pp = viewer?.state?.photoParams || rec?.photoParams || {};
    const statusText =
      pp.notes ||
      rec?.notes ||
      (hasPhoto ? `Calibrated from ${prod} cover photo` : `Reconstructed from ${prod} 2D patterns`);
    setTxt('#m3d-cal-status', statusText);
  }

  function applyRecord(rec) {
    moduleState.record = rec;
    moduleState.product = rec.product || rec.modelCode || moduleState.product;

    const sa = Number(rec.seamAllowanceCm ?? 0.0);
    const bucket = Number(rec.bucketDepthCm ?? 0.0);
    const rim = Number(rec.rimFilletCm ?? rec.photoParams?.rimFilletCm ?? 0.75);
    const density = Number(rec.foamDensityKgM3 ?? 50);
    const foamCost = Number(rec.foamCostPerKg ?? state.foamCostPerKg ?? 145);
    const photoCal =
      rec.photoCalibrated !== undefined
        ? Boolean(rec.photoCalibrated)
        : rec.contourParams?.photoCalibrated !== false;

    const sliderSa = $('#m3d-slider-sa');
    const sliderBucket = $('#m3d-slider-bucket');
    const sliderRim = $('#m3d-slider-rim');
    const selectDensity = $('#m3d-select-density');
    const costIn = $('#m3d-in-foam-cost');
    const notesIn = $('#m3d-in-notes');
    const famSel = $('#m3d-family-select');

    if (sliderSa) sliderSa.value = String(sa);
    if (sliderBucket) sliderBucket.value = String(bucket);
    if (sliderRim) sliderRim.value = String(rim);
    if (selectDensity) {
      const hasOpt = [...selectDensity.options].some((o) => Number(o.value) === Math.round(density));
      if (!hasOpt) {
        const customOpt = document.createElement('option');
        customOpt.value = String(Math.round(density));
        customOpt.textContent = `${Math.round(density)} kg/m³ — Custom`;
        selectDensity.appendChild(customOpt);
      }
      selectDensity.value = String(Math.round(density));
    }
    if (costIn) costIn.value = String(foamCost);
    if (notesIn) notesIn.value = String(rec.notes || '');
    if (famSel && rec.geometryFamily) famSel.value = rec.geometryFamily;

    const srcLabel =
      rec.sourceType === 'photo_calibrated'
        ? 'AI Photo Calibrated'
        : rec.sourceType === 'manual_calibrated'
          ? 'Saved Calibration'
          : 'Pattern + Cover Reconstructed';
    setTxt(
      '#m3d-status-badge',
      `${FAMILY_LABELS[rec.geometryFamily] || rec.geometryFamily} · ${srcLabel}`
    );
    const isWt = rec.metrics?.isWatertight !== false;
    setTxt(
      '#m3d-watertight-badge',
      isWt ? '✓ Watertight · 0 Open Edges' : 'Check Mesh Topology'
    );

    const mergedPp = {
      ...DEFAULT_PHOTO_PARAMS,
      ...(rec.photoParams || {}),
      rimFilletCm: rim,
      coverColorHex: rec.coverColorHex || rec.photoParams?.coverColorHex || '#283882',
      hasCoolingGel: Boolean(rec.hasCoolingGel ?? rec.photoParams?.hasCoolingGel ?? false),
    };
    syncAdvancedSliders(mergedPp);

    if (viewer && rec.meshJson) {
      viewer.loadProduct(rec.meshJson, mergedPp, {
        sa,
        bucket,
        density,
        foamCostPerKg: foamCost,
        photoCalibrated: photoCal,
      });
    }

    renderPartSummaryCards(rec.partSummary, rec.metrics?.patternAreaCm2);
    syncCoverCard(rec);
    syncToolbarPills();
    onRecordLoaded(rec);
  }

  // Camera presets & reset
  rootEl.querySelectorAll('.m3d-cam-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewer?.setCamera(btn.dataset.cam || btn.dataset.m3dCam);
    });
  });
  $('#m3d-btn-reset-cam')?.addEventListener('click', () => {
    viewer?.setCamera('iso');
  });
  $('#m3d-btn-spin')?.addEventListener('click', () => {
    if (!viewer) return;
    viewer.setParam('autoSpin', !viewer.state.autoSpin);
    syncToolbarPills();
  });

  // View modes & explode
  rootEl.querySelectorAll('.m3d-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode || btn.dataset.m3dMode;
      viewer?.setParam('mode', mode);
      syncToolbarPills();
    });
  });
  $('#m3d-btn-explode')?.addEventListener('click', () => {
    if (!viewer) return;
    viewer.setParam('exploded', !viewer.state.exploded);
    syncToolbarPills();
  });
  $('#m3d-btn-compare')?.addEventListener('click', () => {
    if (!viewer) return;
    viewer.setParam('photoCalibrated', !viewer.state.photoCalibrated);
    syncToolbarPills();
  });

  // Simultaneous 60-FPS primary controls
  const sliderSa = $('#m3d-slider-sa');
  sliderSa?.addEventListener('input', () => {
    viewer?.setParam('sa', parseFloat(sliderSa.value) || 0);
  });
  rootEl.querySelectorAll('.m3d-sa-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = parseFloat(btn.dataset.sa) || 0;
      if (sliderSa) sliderSa.value = String(val);
      viewer?.setParam('sa', val);
    });
  });

  const sliderBucket = $('#m3d-slider-bucket');
  sliderBucket?.addEventListener('input', () => {
    viewer?.setParam('bucket', parseFloat(sliderBucket.value) || 0);
  });

  const sliderRim = $('#m3d-slider-rim');
  sliderRim?.addEventListener('input', () => {
    viewer?.setPhotoParam('rimFilletCm', parseFloat(sliderRim.value) || 0.75);
  });

  const selectDensity = $('#m3d-select-density');
  selectDensity?.addEventListener('change', () => {
    viewer?.setParam('density', parseInt(selectDensity.value, 10) || 50);
  });

  const costInput = $('#m3d-in-foam-cost');
  costInput?.addEventListener('input', () => {
    const rate = Math.max(0, parseFloat(costInput.value) || 0);
    state.foamCostPerKg = rate;
    viewer?.setParam('foamCostPerKg', rate);
  });

  // Simultaneous 60-FPS advanced contour fine-tuning sliders
  const advBindings = [
    ['#m3d-adv-base', '#m3d-val-adv-base', 'baseWedgeCm'],
    ['#m3d-adv-horn', '#m3d-val-adv-horn', 'rearHornGain'],
    ['#m3d-adv-slope', '#m3d-val-adv-slope', 'outerSlopeGain'],
    ['#m3d-adv-dome', '#m3d-val-adv-dome', 'domeCrownCm'],
    ['#m3d-adv-saddle', '#m3d-val-adv-saddle', 'uSaddleDepth'],
    ['#m3d-adv-channel', '#m3d-val-adv-channel', 'centerChannelDepth'],
  ];
  for (const [inSel, lblSel, paramKey] of advBindings) {
    const el = $(inSel);
    el?.addEventListener('input', () => {
      const v = parseFloat(el.value) || 0;
      setTxt(lblSel, `${v.toFixed(1)} cm`);
      if (viewer && !viewer.state.photoCalibrated) {
        viewer.state.photoCalibrated = true;
        syncToolbarPills();
      }
      viewer?.setPhotoParam(paramKey, v);
    });
  }
  $('#m3d-chk-gel')?.addEventListener('change', (e) => {
    viewer?.setPhotoParam('hasCoolingGel', Boolean(e.target.checked));
  });

  // Cover color picker live override
  $('#m3d-cover-color-picker')?.addEventListener('input', (e) => {
    const hex = e.target.value;
    setTxt('#m3d-cover-hex-label', hex.toUpperCase());
    viewer?.setPhotoParam('coverColorHex', hex);
  });

  // Multi-angle extra photo attachments
  $('#m3d-extra-photos-input')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])].slice(0, 4);
    if (!files.length) return;
    try {
      for (const f of files) {
        if (moduleState.extraPhotoDataUrls.length >= 4) break;
        const url = await compressPhotoFileToDataUrl(f);
        moduleState.extraPhotoDataUrls.push(url);
      }
      renderExtraPhotosStrip();
      onToast(
        `Attached ${moduleState.extraPhotoDataUrls.length} extra angle photo(s) — click Calibrate to fuse multi-view contours`
      );
    } catch (err) {
      onToast(err?.message || 'Failed to read angle photo');
    } finally {
      e.target.value = '';
    }
  });

  $('#m3d-btn-clear-extra-photos')?.addEventListener('click', () => {
    moduleState.extraPhotoDataUrls = [];
    renderExtraPhotosStrip();
  });

  // Replace SKU cover photo inline -> saves to workspace state & immediately runs AI photo calibration
  $('#m3d-upload-cover-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    const prod = moduleState.product;
    if (!file || !prod) return;
    try {
      const dataUrl = await compressPhotoFileToDataUrl(file);
      if (!state.productCovers || typeof state.productCovers !== 'object') {
        state.productCovers = {};
      }
      state.productCovers[prod] = dataUrl;
      await apiFetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          materials: state.materials,
          patterns: state.patterns,
          orderItems: state.orderItems,
          productCovers: state.productCovers,
          pinnedProducts: state.pinnedProducts,
          productCategories: state.productCategories,
          customCategories: state.customCategories,
          userSettings: state.userSettings,
        }),
      });
      syncCoverCard({ ...(moduleState.record || {}), product: prod, coverDataUrl: dataUrl });
      onToast(`Saved new cover photo for ${prod} — calibrating 3D contours…`);
      $('#m3d-btn-calibrate-photo')?.click();
    } catch (err) {
      onToast(err?.message || 'Failed to upload cover photo');
    } finally {
      e.target.value = '';
    }
  });

  // Cover Photo AI Calibration
  $('#m3d-btn-calibrate-photo')?.addEventListener('click', async (e) => {
    const prod = moduleState.product;
    if (!prod) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    setTxt('#m3d-cal-status', `Analyzing ${prod} cover photo & 2D pattern geometry…`);
    try {
      const res = await apiFetch(
        `/api/model3d/products/${encodeURIComponent(prod)}/calibrate-photo`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            extraPhotoDataUrls: moduleState.extraPhotoDataUrls,
            seamAllowanceCm: viewer?.state?.sa ?? 0.0,
            bucketDepthCm: viewer?.state?.bucket ?? 0.0,
            foamDensityKgM3: viewer?.state?.density ?? 50.0,
            foamCostPerKg: viewer?.state?.foamCostPerKg ?? 145.0,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'Cover photo calibration failed');
      }
      applyRecord(data);
      const src =
        data.photoParams?.calibrationSource === 'gemini_vision_cover'
          ? 'Gemini Vision AI'
          : 'OpenCV Cover Analysis';
      onToast(`Calibrated ${prod} 3D contours (${src})`);
    } catch (err) {
      setTxt('#m3d-cal-status', err?.message || 'Cover photo calibration failed');
      onToast(err?.message || 'Cover photo calibration failed');
    } finally {
      btn.disabled = false;
    }
  });

  // Save Authoritative Calibration (used by both Nestor & Inspecto)
  $('#m3d-btn-save')?.addEventListener('click', async (e) => {
    const prod = moduleState.product;
    if (!prod || !viewer) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const fam =
        $('#m3d-family-select')?.value ||
        moduleState.record?.geometryFamily ||
        'seat_coccyx';
      const notes = $('#m3d-in-notes')?.value || '';
      const res = await apiFetch(
        `/api/model3d/products/${encodeURIComponent(prod)}/calibration`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            geometryFamily: fam,
            seamAllowanceCm: viewer.state.sa,
            bucketDepthCm: viewer.state.bucket,
            rimFilletCm: Number(viewer.state.photoParams?.rimFilletCm ?? 0.75),
            foamDensityKgM3: viewer.state.density,
            foamCostPerKg: viewer.state.foamCostPerKg,
            photoCalibrated: Boolean(viewer.state.photoCalibrated),
            photoParams: viewer.state.photoParams,
            notes,
          }),
        }
      );
      const saved = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(saved.detail || 'Failed to save calibration');
      }
      applyRecord(saved);
      const msg = `Saved ${prod} calibration (${saved.metrics?.volumeLiters?.toFixed(2)} L · ${Math.round(saved.metrics?.estFoamWeightG || 0)} g)`;
      setTxt('#m3d-cal-status', msg);
      onToast(msg);
    } catch (err) {
      onToast(err?.message || 'Failed to save calibration');
    } finally {
      btn.disabled = false;
    }
  });

  // Client-side 1:1 CAD exports (Binary STL mm, ASCII STL mm, Grouped Wavefront OBJ cm)
  $('#m3d-btn-export-stl')?.addEventListener('click', () => {
    const built = viewer?.getBuiltMesh();
    if (!built?.allTris?.length) return;
    const prod = moduleState.product || 'Nestor';
    const safeStem = prod.replace(/[^A-Za-z0-9._-]+/g, '_');
    const blob = buildBinaryStlBlob(built.allTris, prod);
    triggerFileDownload(blob, `${safeStem}_SA${viewer.state.sa.toFixed(2)}cm_mm.stl`);
    onToast(`Downloaded binary 1:1 STL (${prod} · mm)`);
  });

  $('#m3d-btn-export-stl-ascii')?.addEventListener('click', () => {
    const built = viewer?.getBuiltMesh();
    if (!built?.allTris?.length) return;
    const prod = moduleState.product || 'Nestor';
    const safeStem = prod.replace(/[^A-Za-z0-9._-]+/g, '_');
    const ascii = serializeStlMm(built.allTris, `${safeStem}_3D_mm`);
    triggerFileDownload(
      new Blob([ascii], { type: 'model/stl;charset=utf-8' }),
      `${safeStem}_SA${viewer.state.sa.toFixed(2)}cm_ascii_mm.stl`
    );
    onToast(`Downloaded ASCII 1:1 STL (${prod} · mm)`);
  });

  $('#m3d-btn-export-obj')?.addEventListener('click', () => {
    const built = viewer?.getBuiltMesh();
    if (!built?.parts) return;
    const prod = moduleState.product || 'Nestor';
    const safeStem = prod.replace(/[^A-Za-z0-9._-]+/g, '_');
    const obj = serializeObjCm(built.parts, `${prod} 1:1 Watertight Mesh`, built);
    triggerFileDownload(
      new Blob([obj], { type: 'text/plain;charset=utf-8' }),
      `${safeStem}_SA${viewer.state.sa.toFixed(2)}cm_cm.obj`
    );
    onToast(`Downloaded grouped Wavefront OBJ (${prod} · cm)`);
  });

  async function loadProduct(productCode) {
    const prod = String(productCode || '').trim();
    if (!prod) return null;
    moduleState.product = prod;
    moduleState.extraPhotoDataUrls = [];
    renderExtraPhotosStrip();

    const loadingEl = $('#m3d-loading-overlay');
    loadingEl?.classList.remove('hidden');
    try {
      const res = await apiFetch(`/api/model3d/products/${encodeURIComponent(prod)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Failed to load 3D model for ${prod}`);
      }
      applyRecord(data);
      return data;
    } finally {
      loadingEl?.classList.add('hidden');
    }
  }

  return {
    loadProduct,
    applyRecord,
    rebuildScene: () => viewer?.rebuildScene(),
    resize: () => viewer?.resize(),
    viewer,
    state: moduleState,
  };
}

// ==================== NESTOR WORKSPACE STUDIO & BATCH INTEGRATION ====================

let _mountedStudio = null;
let _callbacks = { showToast: () => {}, switchTab: () => {}, onSummariesChanged: () => {} };
let _initialized = false;
let _batchPollTimer = null;

function setByIdText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

export function renderModel3DProductSelector() {
  const sel = document.getElementById('m3d-product-select');
  const pillsWrap = document.getElementById('m3d-product-pills');
  const prods = getUniqueProducts();

  if (!prods.length) {
    if (sel) sel.replaceChildren();
    if (pillsWrap) {
      const msg = document.createElement('span');
      msg.className = 'text-xs text-slate-400';
      msg.textContent = 'Add digitized pattern parts in Products & Digitizer to build 3D models.';
      pillsWrap.replaceChildren(msg);
    }
    return;
  }

  if (!state.activeModel3dProduct || !prods.includes(state.activeModel3dProduct)) {
    const preferred =
      prods.find((p) =>
        ['seats', 'pillows', 'supports', 'seat', 'pillow', 'support'].includes(
          getProductCategory(p).toLowerCase()
        )
      ) || prods[0];
    state.activeModel3dProduct = preferred;
  }

  if (sel) {
    const opts = prods.map((p) => {
      const opt = document.createElement('option');
      opt.value = p;
      const cat = getProductCategory(p);
      const sum = state.model3dSummaries?.[p];
      const volTxt = sum?.metrics?.volumeLiters
        ? ` · ${Number(sum.metrics.volumeLiters).toFixed(2)} L`
        : '';
      opt.textContent = `${p}${cat ? ` [${cat}]` : ''}${volTxt}`;
      if (p === state.activeModel3dProduct) opt.selected = true;
      return opt;
    });
    sel.replaceChildren(...opts);
  }

  if (pillsWrap) {
    const priorityProds = prods.filter((p) => {
      const c = getProductCategory(p).toLowerCase();
      return (
        p === state.activeModel3dProduct ||
        ['seat', 'seats', 'pillow', 'pillows', 'support', 'supports'].includes(c) ||
        Boolean(state.model3dSummaries?.[p])
      );
    });
    const listToShow = (priorityProds.length > 0 ? priorityProds : prods).slice(0, 18);
    const pillNodes = listToShow.map((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = p === state.activeModel3dProduct;
      btn.className = active
        ? 'px-2.5 py-1 rounded-xl bg-sky-600 text-white border border-sky-400 text-xs font-semibold shadow transition flex items-center gap-1.5'
        : 'px-2.5 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition flex items-center gap-1.5';
      const nameSpan = document.createElement('span');
      nameSpan.dir = 'auto';
      nameSpan.textContent = p;
      btn.appendChild(nameSpan);

      const sum = state.model3dSummaries?.[p];
      if (sum?.metrics?.volumeLiters) {
        const badge = document.createElement('span');
        badge.className = active
          ? 'px-1.5 py-0.2 rounded-full bg-white/20 text-white text-[10px] font-bold tabular-nums'
          : 'px-1.5 py-0.2 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold tabular-nums';
        badge.textContent = `${Number(sum.metrics.volumeLiters).toFixed(2)}L`;
        btn.appendChild(badge);
      }
      btn.addEventListener('click', () => {
        loadProductInto3DStudio(p);
      });
      return btn;
    });
    pillsWrap.replaceChildren(...pillNodes);
  }
}

export async function loadProductInto3DStudio(productCode) {
  const prod = String(productCode || state.activeModel3dProduct || '').trim();
  if (!prod || !_mountedStudio) return;
  state.activeModel3dProduct = prod;
  saveUiSession();
  renderModel3DProductSelector();
  try {
    await _mountedStudio.loadProduct(prod);
  } catch (err) {
    _callbacks.showToast(err?.message || `Failed to load 3D model for ${prod}`);
  }
}

export function openProductIn3DStudio(productCode) {
  const prod = String(productCode || '').trim();
  if (prod) state.activeModel3dProduct = prod;
  _callbacks.switchTab('model3d');
}

// ==================== BATCH GENERATE 3D MODAL ====================

export async function openBatchModel3DModal() {
  const modal = document.getElementById('batch-model3d-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  window.lucide?.createIcons();
  await refreshBatchPreview();
}

function closeBatchModel3DModal() {
  if (_batchPollTimer) {
    clearTimeout(_batchPollTimer);
    _batchPollTimer = null;
  }
  document.getElementById('batch-model3d-modal')?.classList.add('hidden');
}

function getSelectedBatchCategories() {
  const boxes = document.querySelectorAll('[data-m3d-batch-cat]:checked');
  const cats = [...boxes].map((b) => b.dataset.m3dBatchCat).filter(Boolean);
  return cats.length > 0 ? cats : ['Seats', 'Pillows', 'Supports'];
}

function renderBatchItemsList(items) {
  const listEl = document.getElementById('m3d-batch-items-list');
  if (!listEl) return;

  if (!Array.isArray(items) || items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'text-xs text-slate-500 text-center py-6';
    empty.textContent =
      'No products assigned to the selected categories yet. Assign categories (Seats, Pillows, Supports) in Products & Digitizer first.';
    listEl.replaceChildren(empty);
    return;
  }

  const rows = items.map((it) => {
    const row = document.createElement('div');
    row.className =
      'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs';

    const left = document.createElement('div');
    left.className = 'flex items-center gap-2 min-w-0';

    const codeSpan = document.createElement('span');
    codeSpan.className = 'font-bold text-slate-900';
    codeSpan.dir = 'auto';
    codeSpan.textContent = it.product;
    left.appendChild(codeSpan);

    if (it.category) {
      const catSpan = document.createElement('span');
      catSpan.className =
        'px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold';
      catSpan.textContent = it.category;
      left.appendChild(catSpan);
    }

    if (it.geometryFamily) {
      const famSpan = document.createElement('span');
      famSpan.className = 'text-[11px] text-slate-500';
      famSpan.textContent = FAMILY_LABELS[it.geometryFamily] || it.geometryFamily;
      left.appendChild(famSpan);
    }

    if (it.hasCoverPhoto) {
      const covSpan = document.createElement('span');
      covSpan.className =
        'px-1.5 py-0.2 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-semibold';
      covSpan.textContent = 'Cover Photo';
      left.appendChild(covSpan);
    }

    const right = document.createElement('div');
    right.className = 'flex items-center gap-2';

    const statusBadge = document.createElement('span');
    if (it.status === 'ready') {
      statusBadge.className =
        'px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold tabular-nums';
      statusBadge.textContent = it.volumeLiters
        ? `✓ ${Number(it.volumeLiters).toFixed(2)} L · ${Math.round(it.estFoamWeightG || 0)} g`
        : '✓ Ready';
    } else if (it.status === 'skipped_existing') {
      statusBadge.className =
        'px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-semibold tabular-nums';
      statusBadge.textContent = it.volumeLiters
        ? `Protected (${Number(it.volumeLiters).toFixed(2)} L)`
        : 'Protected Existing';
    } else if (it.status === 'skipped_no_pattern') {
      statusBadge.className =
        'px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[11px] font-medium';
      statusBadge.textContent = 'Skipped (No Pattern)';
    } else if (it.status === 'failed') {
      statusBadge.className =
        'px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold';
      statusBadge.textContent = 'Failed';
    } else {
      statusBadge.className =
        'px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold';
      statusBadge.textContent = `${it.partCount || 0} parts · Ready to Build`;
    }
    right.appendChild(statusBadge);

    if (it.status === 'ready' || it.status === 'skipped_existing') {
      const inspectBtn = document.createElement('button');
      inspectBtn.type = 'button';
      inspectBtn.className =
        'px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold transition';
      inspectBtn.textContent = 'Inspect 3D →';
      inspectBtn.addEventListener('click', () => {
        closeBatchModel3DModal();
        openProductIn3DStudio(it.product);
      });
      right.appendChild(inspectBtn);
    }

    row.append(left, right);
    return row;
  });

  listEl.replaceChildren(...rows);
}

async function refreshBatchPreview() {
  const categories = getSelectedBatchCategories();
  const overwriteExisting = Boolean(document.getElementById('m3d-batch-overwrite')?.checked);

  const customWrap = document.getElementById('m3d-batch-extra-cats');
  if (customWrap && !customWrap.dataset.populated) {
    const standard = new Set(['seats', 'seat', 'pillows', 'pillow', 'supports', 'support']);
    const extras = getUniqueCategories().filter((c) => !standard.has(c.toLowerCase()));
    const nodes = extras.map((c) => {
      const lbl = document.createElement('label');
      lbl.className =
        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 cursor-pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.m3dBatchCat = c;
      cb.className = 'rounded border-slate-300 text-blue-600';
      cb.addEventListener('change', refreshBatchPreview);
      const sp = document.createElement('span');
      sp.dir = 'auto';
      sp.textContent = c;
      lbl.append(cb, sp);
      return lbl;
    });
    customWrap.replaceChildren(...nodes);
    customWrap.dataset.populated = '1';
  }

  try {
    const resp = await defaultApiFetch('/api/model3d/batch/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories, overwriteExisting }),
    });
    if (!resp.ok) return;
    const preview = await resp.json();
    setByIdText('m3d-batch-cnt-eligible', String(preview.eligibleCount ?? 0));
    setByIdText('m3d-batch-cnt-covers', String(preview.withCoverPhotoCount ?? 0));
    setByIdText('m3d-batch-cnt-existing', String(preview.skippedExistingCount ?? 0));
    setByIdText('m3d-batch-cnt-missing', String(preview.skippedNoPatternCount ?? 0));
    renderBatchItemsList(preview.items || []);

    const startBtn = document.getElementById('m3d-btn-start-batch');
    if (startBtn) {
      startBtn.disabled = (preview.eligibleCount ?? 0) === 0;
    }
  } catch (_) {}
}

async function runBatchGenerationFromModal() {
  const categories = getSelectedBatchCategories();
  const overwriteExisting = Boolean(document.getElementById('m3d-batch-overwrite')?.checked);
  const useAiPhoto = Boolean(document.getElementById('m3d-batch-ai-photo')?.checked);
  const startBtn = document.getElementById('m3d-btn-start-batch');
  const progBox = document.getElementById('m3d-batch-progress-box');
  const progFill = document.getElementById('m3d-batch-progress-fill');

  if (startBtn) startBtn.disabled = true;
  progBox?.classList.remove('hidden');
  if (progFill) progFill.style.width = '8%';
  setByIdText('m3d-batch-progress-label', 'Starting batch 3D reconstruction…');

  try {
    const resp = await defaultApiFetch('/api/model3d/batch/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categories,
        overwriteExisting,
        useAiPhoto,
        seamAllowanceCm: 0.0,
        foamDensityKgM3: _mountedStudio?.viewer?.state?.density || 50,
        foamCostPerKg: state.foamCostPerKg || 145,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || 'Failed to start batch 3D job');
    }
    const job = await resp.json();

    const poll = async () => {
      const stResp = await defaultApiFetch(
        `/api/model3d/batch/jobs/${encodeURIComponent(job.jobId)}`
      );
      if (!stResp.ok) return;
      const st = await stResp.json();
      const pct = Math.max(8, Number(st.progressPct) || 0);
      if (progFill) progFill.style.width = `${pct}%`;
      setByIdText(
        'm3d-batch-progress-label',
        st.status === 'completed'
          ? `Completed: ${st.generatedCount} built · ${st.skippedExistingCount} protected · ${st.failedCount} failed`
          : `Building 3D meshes… ${st.processedCount} / ${st.totalEligible} (${pct}%)`
      );
      renderBatchItemsList(st.items || []);

      if (st.status === 'completed' || st.status === 'failed' || st.status === 'cancelled') {
        const listResp = await defaultApiFetch('/api/model3d/products');
        if (listResp.ok) {
          const listData = await listResp.json();
          for (const item of listData.items || []) {
            upsertModel3dSummary(item);
          }
        }
        renderModel3DProductSelector();
        if (state.activeModel3dProduct) {
          loadProductInto3DStudio(state.activeModel3dProduct);
        }
        _callbacks.onSummariesChanged?.();
        if (startBtn) startBtn.disabled = false;
        _callbacks.showToast(`Batch 3D complete: ${st.generatedCount} model(s) ready`);
        return;
      }
      _batchPollTimer = setTimeout(poll, 320);
    };
    await poll();
  } catch (err) {
    const msg = err?.message || 'Batch 3D generation failed';
    setByIdText('m3d-batch-progress-label', `Error: ${msg}`);
    if (progFill) progFill.style.width = '0%';
    _callbacks.showToast(msg);
    if (startBtn) startBtn.disabled = false;
  }
}

// ==================== INITIALIZATION & EVENT WIRING ====================

export function initModel3DStudioUI(callbacks = {}) {
  _callbacks = { ..._callbacks, ...callbacks };
  if (_initialized) return;
  _initialized = true;

  const rootEl = document.getElementById('nestor-3d-root');
  if (rootEl && window.THREE) {
    _mountedStudio = mountNestor3DModule(rootEl, {
      apiFetch: defaultApiFetch,
      onToast: (msg) => _callbacks.showToast(msg),
      onRecordLoaded: (rec) => {
        upsertModel3dSummary(rec);
        renderModel3DProductSelector();
        _callbacks.onSummariesChanged?.();
      },
    });
  }

  document.getElementById('m3d-product-select')?.addEventListener('change', (e) => {
    loadProductInto3DStudio(e.target.value);
  });

  // Geometry family rebuild button
  document.getElementById('m3d-btn-rebuild')?.addEventListener('click', async () => {
    const prod = state.activeModel3dProduct;
    if (!prod || !_mountedStudio) return;
    const fam = document.getElementById('m3d-family-select')?.value || null;
    const btn = document.getElementById('m3d-btn-rebuild');
    if (btn) btn.disabled = true;
    try {
      const vState = _mountedStudio.viewer?.state;
      const resp = await defaultApiFetch(
        `/api/model3d/products/${encodeURIComponent(prod)}/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            geometryFamily: fam,
            seamAllowanceCm: vState?.sa ?? 0.0,
            bucketDepthCm: vState?.bucket ?? 0.0,
            foamDensityKgM3: vState?.density ?? 50.0,
            foamCostPerKg: vState?.foamCostPerKg ?? 145.0,
            useAiPhoto: true,
          }),
        }
      );
      const rec = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(rec.detail || 'Rebuild failed');
      }
      _mountedStudio.applyRecord(rec);
      _callbacks.showToast(
        `Rebuilt 3D mesh for ${prod} (${FAMILY_LABELS[rec.geometryFamily] || rec.geometryFamily})`
      );
    } catch (err) {
      _callbacks.showToast(err?.message || 'Failed to rebuild 3D mesh');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Push to Inspecto Bridge Action
  document.getElementById('m3d-btn-push-inspecto')?.addEventListener('click', async () => {
    const prod = state.activeModel3dProduct;
    if (!prod) return;
    const btn = document.getElementById('m3d-btn-push-inspecto');
    if (btn) btn.disabled = true;
    try {
      const resp = await defaultApiFetch('/api/model3d/push-inspecto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products: [prod] }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || 'Inspecto sync failed');
      }
      _callbacks.showToast(data.message || `Published ${prod} to Inspecto sync bridge`);
    } catch (err) {
      _callbacks.showToast(err?.message || 'Inspecto sync failed');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Batch Generate 3D Modal triggers
  document.getElementById('btn-open-batch-3d')?.addEventListener('click', openBatchModel3DModal);
  document.getElementById('m3d-btn-open-batch')?.addEventListener('click', openBatchModel3DModal);
  document.getElementById('btn-close-batch-3d')?.addEventListener('click', closeBatchModel3DModal);
  document.getElementById('btn-cancel-batch-3d')?.addEventListener('click', closeBatchModel3DModal);
  document.getElementById('batch-model3d-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'batch-model3d-modal') closeBatchModel3DModal();
  });
  document.querySelectorAll('[data-m3d-batch-cat]').forEach((cb) => {
    cb.addEventListener('change', refreshBatchPreview);
  });
  document.getElementById('m3d-batch-overwrite')?.addEventListener('change', refreshBatchPreview);
  document
    .getElementById('m3d-btn-start-batch')
    ?.addEventListener('click', runBatchGenerationFromModal);
}

export function onActivateModel3DTab() {
  renderModel3DProductSelector();
  if (_mountedStudio) {
    requestAnimationFrame(() => _mountedStudio.resize());
  }
  const target = state.activeModel3dProduct || getUniqueProducts()[0];
  const loadedProd = _mountedStudio?.state?.record?.product;
  if (target && loadedProd !== target) {
    loadProductInto3DStudio(target);
  }
}
