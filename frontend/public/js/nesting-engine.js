import { state, getOrderItem, calcItemLayers } from './state.js?v=20261219a';

export function polygonAreaNorm(poly) {
  const norm = normalizePolyUnit(poly);
  let a = 0;
  for (let i = 0; i < norm.length; i++) {
    const [x1, y1] = norm[i];
    const [x2, y2] = norm[(i + 1) % norm.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/**
 * Convert an array of 2D points [[x, y], ...] into an SVG path string using
 * corner-preserving interpolating Catmull-Rom cubic Bezier curves (C).
 * Passes EXACTLY through every vertex (0.00 mm shrinkage) while keeping sharp
 * corners (>= cornerDeg) crisp straight lines and curved segments silky-smooth.
 */
export function polyToSmoothSvgPath(pts, decimals = 2, cornerDeg = 40) {
  if (!Array.isArray(pts) || pts.length < 3) return '';
  const clean = [];
  for (const pt of pts) {
    if (!clean.length || Math.hypot(pt[0] - clean[clean.length - 1][0], pt[1] - clean[clean.length - 1][1]) > 1e-4) {
      clean.push(pt);
    }
  }
  if (clean.length > 1 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) <= 1e-4) {
    clean.pop();
  }
  const n = clean.length;
  if (n < 3) return '';
  const f = v => Number(v).toFixed(decimals);
  // Pure 3-4 vertex polygons (triangles / rectangles) stay crisp straight lines
  if (n <= 4) {
    return clean.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${f(x)} ${f(y)}`).join(' ') + ' Z';
  }

  const isCorner = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const prev = clean[(i - 1 + n) % n];
    const curr = clean[i];
    const next = clean[(i + 1) % n];
    const v1x = curr[0] - prev[0], v1y = curr[1] - prev[1];
    const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-5 || l2 < 1e-5) { isCorner[i] = true; continue; }
    const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
    if (Math.acos(dot) * (180 / Math.PI) >= cornerDeg) isCorner[i] = true;
  }

  const clampVec = (vx, vy, maxLen) => {
    const len = Math.hypot(vx, vy);
    if (len <= maxLen || len < 1e-9) return [vx, vy];
    const s = maxLen / len;
    return [vx * s, vy * s];
  };

  const cmds = [`M ${f(clean[0][0])} ${f(clean[0][1])}`];
  for (let i = 0; i < n; i++) {
    const p0 = clean[(i - 1 + n) % n];
    const p1 = clean[i];
    const p2 = clean[(i + 1) % n];
    const p3 = clean[(i + 2) % n];

    if (isCorner[i] && isCorner[(i + 1) % n]) {
      cmds.push(`L ${f(p2[0])} ${f(p2[1])}`);
      continue;
    }

    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const maxHandle = segLen * 0.35;

    const [t1x, t1y] = isCorner[i]
      ? [(p2[0] - p1[0]) / 3, (p2[1] - p1[1]) / 3]
      : clampVec((p2[0] - p0[0]) / 6, (p2[1] - p0[1]) / 6, maxHandle);

    const [t2x, t2y] = isCorner[(i + 1) % n]
      ? [(p2[0] - p1[0]) / 3, (p2[1] - p1[1]) / 3]
      : clampVec((p3[0] - p1[0]) / 6, (p3[1] - p1[1]) / 6, maxHandle);

    const c1x = p1[0] + t1x;
    const c1y = p1[1] + t1y;
    const c2x = p2[0] - t2x;
    const c2y = p2[1] - t2y;
    cmds.push(`C ${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(p2[0])} ${f(p2[1])}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

export function getRotatedDims(w, h, angleDeg) {
  const norm = ((Number(angleDeg) || 0) % 360 + 360) % 360;
  if (Math.abs(norm) < 1e-6 || Math.abs(norm - 180) < 1e-6 || Math.abs(norm - 360) < 1e-6) {
    return { w, h };
  }
  if (Math.abs(norm - 90) < 1e-6 || Math.abs(norm - 270) < 1e-6) {
    return { w: h, h: w };
  }
  const rad = (norm * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return { w: w * c + h * s, h: w * s + h * c };
}

export function normalizePolyUnit(poly) {
  if (!Array.isArray(poly) || poly.length < 3) {
    return [[0, 0], [1, 0], [1, 1], [0, 1]];
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const pt of poly) {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 1e-6 || sy <= 1e-6) {
    return [[0, 0], [1, 0], [1, 1], [0, 1]];
  }
  // Fast path if already tightly normalized to [0, 1] x [0, 1]
  if (Math.abs(minX) < 1e-5 && Math.abs(minY) < 1e-5 && Math.abs(sx - 1) < 1e-5 && Math.abs(sy - 1) < 1e-5) {
    return poly;
  }
  return poly.map(([nx, ny]) => [(nx - minX) / sx, (ny - minY) / sy]);
}

export function transformPoly(poly, w, h, angleDeg, mirror = false) {
  let unitPoly = normalizePolyUnit(poly);
  if (mirror) {
    unitPoly = unitPoly.map(([nx, ny]) => [1 - nx, ny]).reverse();
  }
  const norm = ((Number(angleDeg) || 0) % 360 + 360) % 360;
  if (Math.abs(norm) < 1e-6 || Math.abs(norm - 360) < 1e-6) {
    return unitPoly.map(([nx, ny]) => [nx * w, ny * h]);
  }
  if (Math.abs(norm - 90) < 1e-6) {
    return unitPoly.map(([nx, ny]) => [(1 - ny) * h, nx * w]);
  }
  if (Math.abs(norm - 180) < 1e-6) {
    return unitPoly.map(([nx, ny]) => [(1 - nx) * w, (1 - ny) * h]);
  }
  if (Math.abs(norm - 270) < 1e-6) {
    return unitPoly.map(([nx, ny]) => [ny * h, (1 - nx) * w]);
  }
  const rad = (norm * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rotated = unitPoly.map(([nx, ny]) => {
    const x = nx * w;
    const y = ny * h;
    return [x * c - y * s, x * s + y * c];
  });
  let minX = Infinity;
  let minY = Infinity;
  for (const [rx, ry] of rotated) {
    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;
  return rotated.map(([rx, ry]) => [rx - minX, ry - minY]);
}

/**
 * Transform a part's handle/direction mark ('up'|'down'|'left'|'right') through the exact
 * same mirror + rotation math as transformPoly(), returning local arrow coordinates inside
 * [0..rotW] x [0..rotH] so the cutting man always sees the true handle direction.
 */
export function getDirectionMarkArrow(directionMark, w, h, angleDeg = 0, mirror = false) {
  const dir = String(directionMark || '').toLowerCase();
  if (!['up', 'down', 'left', 'right'].includes(dir)) return null;

  // Local normalized arrow positioned cleanly near the marked edge (avoids covering center text)
  let pTail, pTip;
  if (dir === 'up') {
    pTail = [0.5, 0.30];
    pTip = [0.5, 0.06];
  } else if (dir === 'down') {
    pTail = [0.5, 0.70];
    pTip = [0.5, 0.94];
  } else if (dir === 'right') {
    pTail = [0.70, 0.5];
    pTip = [0.94, 0.5];
  } else {
    pTail = [0.30, 0.5];
    pTip = [0.06, 0.5];
  }

  const mapPt = ([nx, ny]) => {
    const mx = mirror ? (1 - nx) : nx;
    const my = ny;
    const norm = ((Number(angleDeg) || 0) % 360 + 360) % 360;
    if (Math.abs(norm) < 1e-6 || Math.abs(norm - 360) < 1e-6) return [mx * w, my * h];
    if (Math.abs(norm - 90) < 1e-6) return [(1 - my) * h, mx * w];
    if (Math.abs(norm - 180) < 1e-6) return [(1 - mx) * w, (1 - my) * h];
    if (Math.abs(norm - 270) < 1e-6) return [my * h, (1 - mx) * w];
    const rad = (norm * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([cx, cy]) => [cx * c - cy * s, cx * s + cy * c]);
    const minX = Math.min(...corners.map(pt => pt[0]));
    const minY = Math.min(...corners.map(pt => pt[1]));
    const x = mx * w;
    const y = my * h;
    return [x * c - y * s - minX, x * s + y * c - minY];
  };

  const [x1, y1] = mapPt(pTail);
  const [x2, y2] = mapPt(pTip);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-5) return null;

  const ux = dx / len;
  const uy = dy / len;
  // Perpendicular unit vector
  const px = -uy;
  const py = ux;
  const headLen = Math.min(len * 0.45, Math.max(len * 0.28, Math.min(w, h) * 0.14));
  const headHalfW = headLen * 0.65;
  const bx = x2 - ux * headLen;
  const by = y2 - uy * headLen;

  return {
    x1,
    y1,
    x2,
    y2,
    wing1: [bx + px * headHalfW, by + py * headHalfW],
    wing2: [bx - px * headHalfW, by - py * headHalfW],
    len,
  };
}

export function buildDirectionMarkSvg(directionMark, ox, oy, w, h, angleDeg = 0, mirror = false, opts = {}) {
  const arrow = getDirectionMarkArrow(directionMark, w, h, angleDeg, mirror);
  if (!arrow) return '';
  const color = opts.color || '#dc2626';
  const strokeW = opts.strokeWidth || Math.max(1.2, Math.min(2.6, arrow.len * 0.14));
  const x1 = (ox + arrow.x1).toFixed(2);
  const y1 = (oy + arrow.y1).toFixed(2);
  const x2 = (ox + arrow.x2).toFixed(2);
  const y2 = (oy + arrow.y2).toFixed(2);
  const w1x = (ox + arrow.wing1[0]).toFixed(2);
  const w1y = (oy + arrow.wing1[1]).toFixed(2);
  const w2x = (ox + arrow.wing2[0]).toFixed(2);
  const w2y = (oy + arrow.wing2[1]).toFixed(2);
  const dotR = (strokeW * 0.95).toFixed(2);

  return (
    `<g class="dir-mark" pointer-events="none">` +
    `<circle cx="${x1}" cy="${y1}" r="${dotR}" fill="${color}"/>` +
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${strokeW.toFixed(2)}" stroke-linecap="round"/>` +
    `<polygon points="${x2},${y2} ${w1x},${w1y} ${w2x},${w2y}" fill="${color}"/>` +
    `</g>`
  );
}

/**
 * Pure-JS exact scanline polygon rasterizer with exact Euclidean disk spacing dilation.
 * Eliminates HTML5 canvas anti-aliasing halo bloat so parts can nest down to exact spacingCm.
 */
function buildMaskSpans(poly, wCm, hCm, angleDeg, spacingCm, res, truePoly, mirror = false) {
  const { w: effW, h: effH } = getRotatedDims(wCm, hCm, angleDeg);
  const pad = Math.max(0, spacingCm);
  const halfPadPx = (pad * res) * 0.5;
  const padPx = halfPadPx > 0 ? Math.ceil(halfPadPx) : 0;

  const coreW = Math.max(1, Math.ceil(effW * res));
  const coreH = Math.max(1, Math.ceil(effH * res));
  const pw = coreW + padPx * 2;
  const ph = coreH + padPx * 2;

  if (!truePoly || !Array.isArray(poly) || poly.length < 3) {
    const spans = [];
    for (let y = 0; y < ph; y++) spans.push([y, 0, pw - 1]);
    return { pw, ph, padPx, spans };
  }

  // transformPoly() expects unrotated (w, h) and performs the 90°/270° axis swap itself
  const pts = transformPoly(poly, wCm * res, hCm * res, angleDeg, mirror);
  const n = pts.length;
  const core = new Uint8Array(pw * ph);

  // Exact sub-pixel scanline fill (y + 0.5 half-open rule)
  for (let y = 0; y < coreH; y++) {
    const py = y + 0.5;
    const xs = [];
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
        xs.push(x1 + ((py - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = (y + padPx) * pw;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x0 = Math.max(0, Math.floor(xs[i]));
      const x1 = Math.min(coreW - 1, Math.ceil(xs[i + 1]) - 1);
      if (x1 >= x0) {
        for (let x = x0; x <= x1; x++) core[rowOff + x + padPx] = 1;
      } else {
        const xm = Math.max(0, Math.min(coreW - 1, Math.floor((xs[i] + xs[i + 1]) * 0.5)));
        core[rowOff + xm + padPx] = 1;
      }
    }
  }

  // Ensure polygon perimeter edges are covered even for very thin spikes
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1))));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const gx = Math.max(0, Math.min(coreW - 1, Math.floor(x1 + (x2 - x1) * t)));
      const gy = Math.max(0, Math.min(coreH - 1, Math.floor(y1 + (y2 - y1) * t)));
      core[(gy + padPx) * pw + (gx + padPx)] = 1;
    }
  }

  let mask = core;
  if (padPx > 0) {
    // Exact Euclidean disk dilation of radius halfPadPx (each piece gets spacingCm / 2)
    mask = new Uint8Array(pw * ph);
    const r = Math.max(0.5, halfPadPx);
    const r2 = r * r + 0.15;
    const offsets = [];
    for (let dy = -padPx; dy <= padPx; dy++) {
      for (let dx = -padPx; dx <= padPx; dx++) {
        if (dx * dx + dy * dy <= r2) offsets.push([dx, dy]);
      }
    }

    // Dilate only boundary pixels of core (much faster than dilating interior pixels)
    for (let y = padPx; y < padPx + coreH; y++) {
      const rowOff = y * pw;
      for (let x = padPx; x < padPx + coreW; x++) {
        if (!core[rowOff + x]) continue;
        mask[rowOff + x] = 1;
        const isInterior =
          x > padPx && x < padPx + coreW - 1 &&
          y > padPx && y < padPx + coreH - 1 &&
          core[rowOff + x - 1] && core[rowOff + x + 1] &&
          core[rowOff - pw + x] && core[rowOff + pw + x];
        if (!isInterior) {
          for (let oi = 0; oi < offsets.length; oi++) {
            const nx = x + offsets[oi][0];
            const ny = y + offsets[oi][1];
            if (nx >= 0 && nx < pw && ny >= 0 && ny < ph) {
              mask[ny * pw + nx] = 1;
            }
          }
        }
      }
    }
  }

  const spans = [];
  for (let y = 0; y < ph; y++) {
    let inRun = false;
    let runStart = 0;
    const rowOff = y * pw;
    for (let x = 0; x < pw; x++) {
      const filled = mask[rowOff + x] === 1;
      if (filled && !inRun) {
        inRun = true;
        runStart = x;
      } else if (!filled && inRun) {
        spans.push([y, runStart, x - 1]);
        inRun = false;
      }
    }
    if (inRun) spans.push([y, runStart, pw - 1]);
  }
  return { pw, ph, padPx, spans };
}

/**
 * Compile horizontal spans into 32 pre-shifted Uint32 bitset masks (bit offsets 0..31).
 * Orders bit-words perimeter-first so collides() exits on the first few iterations.
 * Also precomputes lightweight boundary contact probes for tight Tetris-like packing.
 */
function compileBitMask(v) {
  const pw = v.pw;
  const ph = v.ph;
  const shifts = new Array(32);

  // Compute per-row left/right extents for boundary probes & row-frontier updates
  const rowLeft = new Int32Array(ph).fill(pw);
  const rowRight = new Int32Array(ph).fill(-1);
  for (let i = 0; i < v.spans.length; i++) {
    const [y, x0, x1] = v.spans[i];
    if (x0 < rowLeft[y]) rowLeft[y] = x0;
    if (x1 > rowRight[y]) rowRight[y] = x1;
  }

  // Build ~18 lightweight boundary probes just outside left, top, and bottom edges
  const probeDx = [];
  const probeDy = [];
  const yStepProbe = Math.max(1, Math.floor(ph / 7));
  for (let y = 0; y < ph; y += yStepProbe) {
    if (rowLeft[y] <= rowRight[y]) {
      probeDx.push(rowLeft[y] - 1);
      probeDy.push(y);
    }
  }
  const colTop = new Int32Array(pw).fill(ph);
  const colBot = new Int32Array(pw).fill(-1);
  for (let i = 0; i < v.spans.length; i++) {
    const [y, x0, x1] = v.spans[i];
    for (let x = x0; x <= x1; x++) {
      if (y < colTop[x]) colTop[x] = y;
      if (y > colBot[x]) colBot[x] = y;
    }
  }
  const xStepProbe = Math.max(1, Math.floor(pw / 6));
  for (let x = 0; x < pw; x += xStepProbe) {
    if (colTop[x] <= colBot[x]) {
      probeDx.push(x);
      probeDy.push(colTop[x] - 1);
      probeDx.push(x);
      probeDy.push(colBot[x] + 1);
    }
  }

  for (let s = 0; s < 32; s++) {
    const wordsPerRow = Math.ceil((pw + s) / 32);
    const words = new Uint32Array(ph * wordsPerRow);
    for (let i = 0; i < v.spans.length; i++) {
      const [y, x0, x1] = v.spans[i];
      const base = y * wordsPerRow;
      const sx0 = x0 + s;
      const sx1 = x1 + s;
      const w0 = sx0 >>> 5;
      const w1 = sx1 >>> 5;
      if (w0 === w1) {
        const len = sx1 - sx0 + 1;
        const bits = (len === 32 ? 0xffffffff : ((1 << len) - 1)) << (sx0 & 31);
        words[base + w0] |= (bits >>> 0);
      } else {
        words[base + w0] |= (0xffffffff << (sx0 & 31)) >>> 0;
        for (let w = w0 + 1; w < w1; w++) words[base + w] = 0xffffffff;
        const rem = (sx1 & 31) + 1;
        words[base + w1] |= (rem === 32 ? 0xffffffff : ((1 << rem) - 1)) >>> 0;
      }
    }

    const entries = [];
    const midY = ph * 0.5;
    const midW = (wordsPerRow - 1) * 0.5;
    for (let y = 0; y < ph; y++) {
      const base = y * wordsPerRow;
      for (let w = 0; w < wordsPerRow; w++) {
        const val = words[base + w];
        if (val !== 0) {
          // Prioritize perimeter / corner / center-anchor words for fast collision early-exit
          const isEdgeY = y === 0 || y === ph - 1 || y === (ph >> 1);
          const isEdgeW = w === 0 || w === wordsPerRow - 1;
          const prio = (isEdgeY && isEdgeW) ? 0 : (isEdgeY || isEdgeW) ? 1 : (2 + Math.abs(y - midY) * 0.001 + Math.abs(w - midW) * 0.01);
          entries.push({ y, w, val, prio });
        }
      }
    }
    entries.sort((a, b) => a.prio - b.prio);

    const cnt = entries.length;
    const dyArr = new Int32Array(cnt);
    const wArr = new Int32Array(cnt);
    const mArr = new Uint32Array(cnt);
    for (let i = 0; i < cnt; i++) {
      dyArr[i] = entries[i].y;
      wArr[i] = entries[i].w;
      mArr[i] = entries[i].val;
    }

    shifts[s] = {
      count: cnt,
      dy: dyArr,
      wOff: wArr,
      bits: mArr
    };
  }

  return {
    ...v,
    shifts,
    rowRight,
    probeDx: new Int32Array(probeDx),
    probeDy: new Int32Array(probeDy)
  };
}

function spansToGrid(v) {
  const g = new Uint8Array(v.pw * v.ph);
  for (let s = 0; s < v.spans.length; s++) {
    const [y, x0, x1] = v.spans[s];
    const row = y * v.pw;
    for (let x = x0; x <= x1; x++) g[row + x] = 1;
  }
  return g;
}

function pairCollides(g0, pw, ph, spansB, dx, dy) {
  for (let s = 0; s < spansB.length; s++) {
    const y = spansB[s][0] + dy;
    if (y < 0 || y >= ph) continue;
    const x0 = Math.max(0, spansB[s][1] + dx);
    const x1 = Math.min(pw - 1, spansB[s][2] + dx);
    if (x0 > x1) continue;
    const row = y * pw;
    for (let x = x0; x <= x1; x++) {
      if (g0[row + x]) return true;
    }
  }
  return false;
}

function buildMatedOppositePairs(vA, vB, gridH, angA = 0, angB = 180) {
  const pw = vA.pw;
  const ph = vA.ph;
  const g0 = spansToGrid(vA);
  const singleArea = pw * ph;

  const step = (pw * ph > 36000) ? 4 : ((pw * ph > 14000) ? 3 : 2);
  let bestOverall = null;
  let bestCompactW = null;

  for (let dy = -ph; dy <= ph; dy += step) {
    const minY = Math.min(0, dy);
    const maxY = Math.max(ph, dy + ph);
    const uh = maxY - minY;
    if (uh > gridH) continue;

    for (let dx = -pw; dx <= pw; dx += step) {
      const minX = Math.min(0, dx);
      const maxX = Math.max(pw, dx + pw);
      const uw = maxX - minX;
      const area = uw * uh;

      const betterOverall = !bestOverall || area < bestOverall.area;
      const betterCompactW = uw <= Math.ceil(pw * 1.18) && (!bestCompactW || area < bestCompactW.area);
      if (!betterOverall && !betterCompactW) continue;

      if (pairCollides(g0, pw, ph, vB.spans, dx, dy)) continue;

      const cand = { dx, dy, minX, minY, uw, uh, area };
      if (betterOverall) bestOverall = cand;
      if (betterCompactW) bestCompactW = cand;
    }
  }

  const refine = (cand) => {
    if (!cand) return null;
    let best = cand;
    for (let ddy = -step; ddy <= step; ddy++) {
      for (let ddx = -step; ddx <= step; ddx++) {
        const dx = cand.dx + ddx;
        const dy = cand.dy + ddy;
        const minX = Math.min(0, dx);
        const maxX = Math.max(pw, dx + pw);
        const minY = Math.min(0, dy);
        const maxY = Math.max(ph, dy + ph);
        const uw = maxX - minX;
        const uh = maxY - minY;
        const area = uw * uh;
        if (uh > gridH || area >= best.area) continue;
        if (!pairCollides(g0, pw, ph, vB.spans, dx, dy)) {
          best = { dx, dy, minX, minY, uw, uh, area };
        }
      }
    }
    return best;
  };

  const makePairVariant = (cand) => {
    if (!cand) return null;
    const ox0 = -cand.minX;
    const oy0 = -cand.minY;
    const ox1 = cand.dx - cand.minX;
    const oy1 = cand.dy - cand.minY;

    const union = new Uint8Array(cand.uw * cand.uh);
    for (let s = 0; s < vA.spans.length; s++) {
      const [y, x0, x1] = vA.spans[s];
      const row = (y + oy0) * cand.uw;
      for (let x = x0; x <= x1; x++) union[row + x + ox0] = 1;
    }
    for (let s = 0; s < vB.spans.length; s++) {
      const [y, x0, x1] = vB.spans[s];
      const row = (y + oy1) * cand.uw;
      for (let x = x0; x <= x1; x++) union[row + x + ox1] = 1;
    }

    const spans = [];
    for (let y = 0; y < cand.uh; y++) {
      let inRun = false;
      let runStart = 0;
      const rowOff = y * cand.uw;
      for (let x = 0; x < cand.uw; x++) {
        const filled = union[rowOff + x] === 1;
        if (filled && !inRun) {
          inRun = true;
          runStart = x;
        } else if (!filled && inRun) {
          spans.push([y, runStart, x - 1]);
          inRun = false;
        }
      }
      if (inRun) spans.push([y, runStart, cand.uw - 1]);
    }

    return compileBitMask({
      isPair: true,
      pw: cand.uw,
      ph: cand.uh,
      padPx: vA.padPx || 0,
      spans,
      ratio: cand.area / (2 * singleArea),
      children: [
        { ox: ox0, oy: oy0, angle: angA },
        { ox: ox1, oy: oy1, angle: angB }
      ]
    });
  };

  const results = [];
  const rOverall = makePairVariant(refine(bestOverall));
  if (rOverall) results.push(rOverall);
  const rCompact = makePairVariant(refine(bestCompactW));
  if (rCompact && (!rOverall || rCompact.pw !== rOverall.pw || rCompact.ph !== rOverall.ph)) {
    results.push(rCompact);
  }
  return results;
}

/**
 * Shared engine context builder used by both sync nestBatch() and async live nestBatchAsync()
 */
function createNestingContext(mode, groupKey, rollWidthCm, selvageCm, spacingCm, truePoly, allow180Global, options = {}) {
  const quality = options.quality || 'standard';
  const allow90Global = typeof options.allow90Global === 'boolean' ? options.allow90Global : Boolean(state.allow90Global);
  const allowMirrorGlobal = typeof options.allowMirrorGlobal === 'boolean' ? options.allowMirrorGlobal : Boolean(state.allowMirrorGlobal);
  const groupByProduct = typeof options.groupByProduct === 'boolean' ? options.groupByProduct : (state.groupByProduct !== false);
  const largePartsAtEdges = typeof options.largePartsAtEdges === 'boolean' ? options.largePartsAtEdges : Boolean(state.largePartsAtEdges);
  const usableW = Math.max(10, rollWidthCm - 2 * selvageCm);

  let matchingPatterns = [];
  let label = groupKey;
  let activeOrdersForBatch = [];

  if (mode === 'product') {
    if (groupKey === '__ALL__') {
      activeOrdersForBatch = state.orderItems.filter(o => calcItemLayers(o).layers > 0);
      const prodSet = new Set(activeOrdersForBatch.map(o => o.product));
      matchingPatterns = state.patterns.filter(p => prodSet.has(p.product));
      label = 'All Ordered Products (Merged)';
    } else {
      const ord = getOrderItem(groupKey);
      if (ord) activeOrdersForBatch = [ord];
      matchingPatterns = state.patterns.filter(p => p.product === groupKey);
      label = `${groupKey} (All Parts Merged)`;
    }
  } else {
    matchingPatterns = state.patterns.filter(p => p.fabric === groupKey && getOrderItem(p.product));
    const prodSet = new Set(matchingPatterns.map(p => p.product));
    activeOrdersForBatch = state.orderItems.filter(o => prodSet.has(o.product) && calcItemLayers(o).layers > 0);
  }

  let layers = 0;
  let totalUnitsCut = 0;
  const setsSummaryParts = [];
  for (const ord of activeOrdersForBatch) {
    const c = calcItemLayers(ord);
    if (c.layers > layers) layers = c.layers;
    totalUnitsCut += c.unitsCut;
    setsSummaryParts.push(`${ord.product}: ${c.setsPerLayer}/lay`);
  }
  const setsSummary = setsSummaryParts.length === 1
    ? `${calcItemLayers(activeOrdersForBatch[0]).setsPerLayer} sets/lay`
    : (setsSummaryParts.join(' · ') || '0 sets/lay');

  const fitsRoll = (p) => allow90Global ? Math.min(p.widthCm, p.heightCm) <= usableW : p.heightCm <= usableW;

  function splitBulkCounts(totalCount, requestedBlocks = 2) {
    if (totalCount < 2) return [totalCount];
    const maxBlocks = Math.max(1, Math.floor(totalCount / 2));
    const k = Math.max(1, Math.min(parseInt(requestedBlocks || 1, 10) || 1, maxBlocks));
    const base = Math.floor(totalCount / k);
    const rem = totalCount % k;
    const out = [];
    for (let i = 0; i < k; i++) out.push(base + (i < rem ? 1 : 0));
    return out;
  }

  function buildBulkBlockPattern(p, count, singleArea) {
    const w = p.widthCm;
    const h = p.heightCm;
    const gap = Math.max(0, spacingCm);
    const safeUsableW = Math.max(h, usableW - 0.05);

    // 1. Baseline rigid 0°-only rectangular grid
    const maxRows = Math.max(1, Math.floor((safeUsableW + gap + 1e-6) / Math.max(0.1, h + gap)));
    const cols = Math.max(1, Math.ceil(count / maxRows));
    const rows = Math.max(1, Math.ceil(count / cols));
    let bestBlockW = Number((cols * w + (cols - 1) * gap).toFixed(4));
    let bestBlockH = Number((rows * h + (rows - 1) * gap).toFixed(4));
    let bestOffsets = [];
    for (let idx = 0; idx < count; idx++) {
      const c = Math.floor(idx / rows);
      const r = idx % rows;
      bestOffsets.push([c * (w + gap), r * (h + gap), 0]);
    }
    let bestArea = bestBlockW * bestBlockH;

    const canFlip180 = Boolean(p.pairOpposite || (allow180Global && p.allow180));
    const isNonRect = truePoly && count >= 2 && singleArea < 0.96 * w * h;

    if (isNonRect) {
      const bRes = 2; // 0.5 cm precision for fast, exact bulk interlocking
      const m0 = buildMaskSpans(p.poly, w, h, 0, gap, bRes, true);
      const m180 = canFlip180 ? buildMaskSpans(p.poly, w, h, 180, gap, bRes, true) : null;

      const buildRowSpans = (mask) => {
        const byRow = Array.from({ length: mask.ph }, () => []);
        for (const [ry, x0, x1] of mask.spans) byRow[ry].push([x0, x1]);
        return byRow;
      };
      const r0 = { ...m0, byRow: buildRowSpans(m0) };
      const r180 = m180 ? { ...m180, byRow: buildRowSpans(m180) } : null;

      const masksCollide = (a, b, dxPx, dyPx) => {
        const yStart = Math.max(0, dyPx);
        const yEnd = Math.min(a.ph, dyPx + b.ph);
        for (let y = yStart; y < yEnd; y++) {
          const sa = a.byRow[y];
          const sb = b.byRow[y - dyPx];
          if (!sa.length || !sb.length) continue;
          for (let i = 0; i < sa.length; i++) {
            const [ax0, ax1] = sa[i];
            for (let j = 0; j < sb.length; j++) {
              const bx0 = sb[j][0] + dxPx;
              const bx1 = sb[j][1] + dxPx;
              if (ax0 <= bx1 && bx0 <= ax1) return true;
            }
          }
        }
        return false;
      };

      const minDyPx = (a, b, dxPx) => {
        let lo = 0;
        let hi = a.ph + 2;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (!masksCollide(a, b, dxPx, mid)) hi = mid;
          else lo = mid + 1;
        }
        return lo;
      };

      const minDxPx = (a, b, dyPx) => {
        let lo = 0;
        let hi = a.pw + 2;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (!masksCollide(a, b, mid, dyPx)) hi = mid;
          else lo = mid + 1;
        }
        return lo;
      };

      const considerCandidate = (rawOffs) => {
        if (rawOffs.length !== count) return;
        let minX = Infinity, minY = Infinity;
        for (const [lx, ly] of rawOffs) {
          if (lx < minX) minX = lx;
          if (ly < minY) minY = ly;
        }
        const norm = rawOffs.map(([lx, ly, ang]) => [
          Number((lx - minX).toFixed(4)),
          Number((ly - minY).toFixed(4)),
          ang
        ]);
        let bw = 0, bh = 0;
        for (const [lx, ly] of norm) {
          if (lx + w > bw) bw = lx + w;
          if (ly + h > bh) bh = ly + h;
        }
        bw = Number(bw.toFixed(4));
        bh = Number(bh.toFixed(4));
        if (bh > safeUsableW + 1e-4) return;
        const area = bw * bh;
        if (area < bestArea - 0.05 || (Math.abs(area - bestArea) <= 0.05 && bw < bestBlockW)) {
          bestArea = area;
          bestBlockW = bw;
          bestBlockH = bh;
          bestOffsets = norm;
        }
      };

      const anglePairs = r180
        ? [[180, r180, 0, r0], [0, r0, 180, r180], [0, r0, 0, r0]]
        : [[0, r0, 0, r0]];

      // Candidate A: Vertical Interlocked Pairs
      let bestVPair = null;
      for (const [angA, mA, angB, mB] of anglePairs) {
        for (let s = -8; s <= 8; s++) {
          const dxPx = Math.round(((s / 16) * w) * bRes);
          const dyPx = minDyPx(mA, mB, dxPx);
          const dxCm = dxPx / bRes;
          const dyCm = dyPx / bRes;
          const minX = Math.min(0, dxCm);
          const pw = Math.max(w, dxCm + w) - minX;
          const ph = Math.max(h, dyCm + h);
          if (ph > safeUsableW + 1e-4) continue;
          const eff = (2 * singleArea) / Math.max(1e-6, pw * ph);
          if (!bestVPair || eff > bestVPair.eff) {
            bestVPair = { eff, pw, ph, ax: -minX, bx: dxCm - minX, dy: dyCm, angA, angB };
          }
        }
      }
      if (bestVPair) {
        const stepY = bestVPair.ph + gap;
        const stepX = bestVPair.pw + gap;
        const nPairs = Math.ceil(count / 2);
        const maxPRows = Math.max(1, Math.floor((safeUsableW + gap + 1e-6) / Math.max(0.1, stepY)));
        const pCols = Math.max(1, Math.ceil(nPairs / maxPRows));
        const pRows = Math.max(1, Math.ceil(nPairs / pCols));
        const offs = [];
        for (let idx = 0; idx < nPairs; idx++) {
          const c = Math.floor(idx / pRows);
          const r = idx % pRows;
          const ox = c * stepX;
          const oy = r * stepY;
          offs.push([ox + bestVPair.ax, oy, bestVPair.angA]);
          if (offs.length < count) offs.push([ox + bestVPair.bx, oy + bestVPair.dy, bestVPair.angB]);
        }
        considerCandidate(offs);
      }

      // Candidate B: Horizontal Interlocked Pairs
      let bestHPair = null;
      for (const [angA, mA, angB, mB] of anglePairs) {
        for (let s = -8; s <= 8; s++) {
          const dyPx = Math.round(((s / 16) * h) * bRes);
          const dxPx = minDxPx(mA, mB, dyPx);
          const dxCm = dxPx / bRes;
          const dyCm = dyPx / bRes;
          const minY = Math.min(0, dyCm);
          const pw = Math.max(w, dxCm + w);
          const ph = Math.max(h, dyCm + h) - minY;
          if (ph > safeUsableW + 1e-4) continue;
          const eff = (2 * singleArea) / Math.max(1e-6, pw * ph);
          if (!bestHPair || eff > bestHPair.eff) {
            bestHPair = { eff, pw, ph, dx: dxCm, ay: -minY, by: dyCm - minY, angA, angB };
          }
        }
      }
      if (bestHPair) {
        const stepY = bestHPair.ph + gap;
        const stepX = bestHPair.pw + gap;
        const nPairs = Math.ceil(count / 2);
        const maxPRows = Math.max(1, Math.floor((safeUsableW + gap + 1e-6) / Math.max(0.1, stepY)));
        const pCols = Math.max(1, Math.ceil(nPairs / maxPRows));
        const pRows = Math.max(1, Math.ceil(nPairs / pCols));
        const offs = [];
        for (let idx = 0; idx < nPairs; idx++) {
          const c = Math.floor(idx / pRows);
          const r = idx % pRows;
          const ox = c * stepX;
          const oy = r * stepY;
          offs.push([ox, oy + bestHPair.ay, bestHPair.angA]);
          if (offs.length < count) offs.push([ox + bestHPair.dx, oy + bestHPair.by, bestHPair.angB]);
        }
        considerCandidate(offs);
      }
    }

    return {
      ...p,
      id: `__BULK__${p.id}__${count}`,
      widthCm: bestBlockW,
      heightCm: bestBlockH,
      poly: [[0, 0], [1, 0], [1, 1], [0, 1]],
      pairOpposite: false,
      _bulkMeta: { sourcePattern: p, count, singleArea, w, h, rows, cols, blockW: bestBlockW, blockH: bestBlockH, offsets: bestOffsets }
    };
  }

  const instances = [];
  const maskPatterns = [];
  const seenMaskIds = new Set();
  for (const p of matchingPatterns) {
    const ord = getOrderItem(p.product);
    if (!ord) continue;
    const c = calcItemLayers(ord);
    if (c.layers <= 0 || !fitsRoll(p)) continue;
    const pcsPerLayer = c.setsPerLayer * p.qtyPerUnit;
    const area = p.widthCm * p.heightCm * polygonAreaNorm(p.poly);
    if (ord.bulkTogether && pcsPerLayer >= 2 && p.heightCm <= usableW + 1e-6) {
      const reqBlocks = Math.max(1, parseInt(ord.bulkBlocks || 2, 10) || 2);
      const subCounts = splitBulkCounts(pcsPerLayer, reqBlocks);
      subCounts.forEach((subCnt, bIdx) => {
        const bulkPat = buildBulkBlockPattern(p, subCnt, area);
        if (!seenMaskIds.has(bulkPat.id)) {
          maskPatterns.push(bulkPat);
          seenMaskIds.add(bulkPat.id);
        }
        instances.push({ pattern: bulkPat, area: area * subCnt, idx: bIdx });
      });
    } else {
      if (!seenMaskIds.has(p.id)) {
        maskPatterns.push(p);
        seenMaskIds.add(p.id);
      }
      for (let i = 0; i < pcsPerLayer; i++) {
        instances.push({ pattern: p, area, idx: i });
      }
    }
  }

  const unfitCount = matchingPatterns.filter(p => !fitsRoll(p)).length;

  if (instances.length === 0 || layers <= 0) {
    return {
      emptyResult: {
        mode, groupKey, label, rollWidthCm, usableW, selvageCm,
        placed: [], markerLengthCm: 0, totalRollLengthCm: 0,
        layers: 0, setsSummary, unitsCut: 0, trueAreaCm2: 0, utilization: 0, waste: 0,
        unfitCount, strategyUsed: 'none'
      }
    };
  }

  const totalWidthEst = instances.reduce(
    (s, it) => s + (allow90Global ? Math.max(it.pattern.widthCm, it.pattern.heightCm) : it.pattern.widthCm) + spacingCm,
    0
  );

  // Adaptive precision: 0.33 cm (res=3) for fast high-density nesting, 0.5 cm (res=2) for fast preview or huge markers
  const res = quality === 'fast'
    ? 2
    : (totalWidthEst <= 2400 && instances.length <= 60 ? 3 : 2);
  const gridH = Math.floor(usableW * res);

  const maskCache = new Map();
  const pairCache = new Map();
  for (const p of maskPatterns) {
    const isBulk = Boolean(p._bulkMeta);
    const canFlip180 = Boolean(p.pairOpposite || (allow180Global && p.allow180));
    const angles = allow90Global
      ? (canFlip180 ? [0, 180, 90, 270] : [0, 90])
      : (canFlip180 ? [0, 180] : [0]);

    const mirrorModes = (!isBulk && truePoly && allowMirrorGlobal) ? [false, true] : [false];
    const rawVariants = [];
    for (const mirror of mirrorModes) {
      for (const ang of angles) {
        rawVariants.push({
          angle: ang,
          mirror,
          ...buildMaskSpans(p.poly, p.widthCm, p.heightCm, ang, spacingCm, res, isBulk ? false : truePoly, mirror)
        });
      }
    }
    maskCache.set(p.id, rawVariants.map(compileBitMask));

    if (!isBulk && truePoly && canFlip180 && rawVariants.length >= 2) {
      const pairs = [];
      const v0 = rawVariants.find(v => v.angle === 0);
      const v180 = rawVariants.find(v => v.angle === 180);
      if (v0 && v180) {
        pairs.push(...buildMatedOppositePairs(v0, v180, gridH, 0, 180).filter(pv => p.pairOpposite || pv.ratio < 0.96));
      }
      if (allow90Global) {
        const v90 = rawVariants.find(v => v.angle === 90);
        const v270 = rawVariants.find(v => v.angle === 270);
        if (v90 && v270) {
          pairs.push(...buildMatedOppositePairs(v90, v270, gridH, 90, 270).filter(pv => p.pairOpposite || pv.ratio < 0.96));
        }
      }
      if (pairs.length > 0) pairCache.set(p.id, pairs);
    }
  }

  const singleItems = instances.map(inst => {
    const bboxArea = inst.pattern.widthCm * inst.pattern.heightCm;
    const aspect = Math.max(inst.pattern.widthCm, inst.pattern.heightCm) / Math.max(0.5, Math.min(inst.pattern.widthCm, inst.pattern.heightCm));
    const concavity = Math.max(0, bboxArea - inst.area);
    return {
      isPair: false,
      pattern: inst.pattern,
      area: inst.area,
      variants: maskCache.get(inst.pattern.id),
      sortH: inst.pattern.heightCm,
      sortW: inst.pattern.widthCm,
      bboxArea,
      aspect,
      concavity
    };
  });

  function buildPairedItems() {
    const byId = new Map();
    for (const inst of instances) {
      if (!byId.has(inst.pattern.id)) byId.set(inst.pattern.id, []);
      byId.get(inst.pattern.id).push(inst);
    }
    const items = [];
    for (const [pid, list] of byId.entries()) {
      const pairs = pairCache.get(pid);
      if (pairs && pairs.length > 0 && list.length >= 2) {
        let i = 0;
        while (i + 1 < list.length) {
          const pwCm = pairs[0].pw / res;
          const phCm = pairs[0].ph / res;
          const bboxArea = pwCm * phCm;
          items.push({
            isPair: true,
            pattern: list[i].pattern,
            area: list[i].area * 2,
            singleArea: list[i].area,
            variants: pairs,
            sortH: phCm,
            sortW: pwCm,
            bboxArea,
            aspect: Math.max(pwCm, phCm) / Math.max(0.5, Math.min(pwCm, phCm)),
            concavity: Math.max(0, bboxArea - list[i].area * 2)
          });
          i += 2;
        }
        if (i < list.length) {
          const p = list[i].pattern;
          const bboxArea = p.widthCm * p.heightCm;
          items.push({
            isPair: false,
            pattern: p,
            area: list[i].area,
            variants: maskCache.get(pid),
            sortH: p.heightCm,
            sortW: p.widthCm,
            bboxArea,
            aspect: Math.max(p.widthCm, p.heightCm) / Math.max(0.5, Math.min(p.widthCm, p.heightCm)),
            concavity: Math.max(0, bboxArea - list[i].area)
          });
        }
      } else {
        for (const inst of list) {
          const p = inst.pattern;
          const bboxArea = p.widthCm * p.heightCm;
          items.push({
            isPair: false,
            pattern: p,
            area: inst.area,
            variants: maskCache.get(pid),
            sortH: p.heightCm,
            sortW: p.widthCm,
            bboxArea,
            aspect: Math.max(p.widthCm, p.heightCm) / Math.max(0.5, Math.min(p.widthCm, p.heightCm)),
            concavity: Math.max(0, bboxArea - inst.area)
          });
        }
      }
    }
    return items;
  }

  const pairedItems = pairCache.size > 0 ? buildPairedItems() : null;
  const distinctProducts = new Set(instances.map(it => it.pattern.product));
  const useProductGrouping = Boolean(groupByProduct && distinctProducts.size > 1);

  const sortedAreas = instances.map(it => it.area).sort((a, b) => a - b);
  const largeAreaThreshold = sortedAreas.length > 1
    ? sortedAreas[Math.floor(sortedAreas.length * 0.55)]
    : 0;

  const productMetrics = new Map();
  for (const inst of instances) {
    const prod = inst.pattern.product;
    if (!productMetrics.has(prod)) productMetrics.set(prod, { totalArea: 0, maxH: 0, maxW: 0, count: 0 });
    const m = productMetrics.get(prod);
    m.totalArea += inst.area;
    if (inst.pattern.heightCm > m.maxH) m.maxH = inst.pattern.heightCm;
    if (inst.pattern.widthCm > m.maxW) m.maxW = inst.pattern.widthCm;
    m.count += 1;
  }

  function computeProductSpread(placements) {
    if (!useProductGrouping || !placements || placements.length < 2) return 0;
    const bounds = new Map();
    for (let i = 0; i < placements.length; i++) {
      const pl = placements[i];
      const prod = pl.item.pattern.product;
      const cx = pl.fx + pl.variant.pw * 0.5;
      const cy = pl.fy + pl.variant.ph * 0.5;
      let b = bounds.get(prod);
      if (!b) {
        b = { minX: cx, maxX: cx, minY: cy, maxY: cy };
        bounds.set(prod, b);
      } else {
        if (cx < b.minX) b.minX = cx;
        if (cx > b.maxX) b.maxX = cx;
        if (cy < b.minY) b.minY = cy;
        if (cy > b.maxY) b.maxY = cy;
      }
    }
    let spread = 0;
    for (const b of bounds.values()) {
      spread += (b.maxX - b.minX) + 0.3 * (b.maxY - b.minY);
    }
    return spread;
  }

  function isBetterRun(cand, best) {
    if (!cand || !Number.isFinite(cand.maxUsedX)) return false;
    if (!best) return true;
    if (!useProductGrouping) return cand.maxUsedX < best.maxUsedX;
    // Prioritize shortest roll length, while preferring tight same-product clusters within 1 cm
    const tol = res;
    if (cand.maxUsedX < best.maxUsedX - tol) return true;
    if (cand.maxUsedX > best.maxUsedX + tol) return false;
    const candScore = cand.maxUsedX + 0.035 * (cand.productSpread || 0);
    const bestScore = best.maxUsedX + 0.035 * (best.productSpread || 0);
    if (Math.abs(candScore - bestScore) > 0.01) return candScore < bestScore;
    return cand.maxUsedX < best.maxUsedX;
  }

  function updateProdStats(prodStats, prod, fx, fy, v) {
    const cx = fx + v.pw * 0.5;
    const cy = fy + v.ph * 0.5;
    const s = prodStats.get(prod);
    if (!s) {
      prodStats.set(prod, { sumX: cx, sumY: cy, count: 1, avgX: cx, avgY: cy, minX: fx, maxX: fx + v.pw });
    } else {
      s.sumX += cx;
      s.sumY += cy;
      s.count += 1;
      s.avgX = s.sumX / s.count;
      s.avgY = s.sumY / s.count;
      if (fx < s.minX) s.minX = fx;
      if (fx + v.pw > s.maxX) s.maxX = fx + v.pw;
    }
  }

  function buildProductGroupedOrder(baseItems, sortFn, prodRankMode = 'areaDesc') {
    const byProd = new Map();
    for (const it of baseItems) {
      const prod = it.pattern.product;
      if (!byProd.has(prod)) byProd.set(prod, []);
      byProd.get(prod).push(it);
    }
    const prods = [...byProd.keys()];
    prods.sort((a, b) => {
      const ma = productMetrics.get(a);
      const mb = productMetrics.get(b);
      if (prodRankMode === 'heightDesc') return mb.maxH - ma.maxH || mb.totalArea - ma.totalArea;
      if (prodRankMode === 'areaAsc') return ma.totalArea - mb.totalArea;
      if (prodRankMode === 'widthDesc') return mb.maxW - ma.maxW || mb.totalArea - ma.totalArea;
      return mb.totalArea - ma.totalArea || mb.maxH - ma.maxH;
    });
    const out = [];
    for (const prod of prods) {
      const list = byProd.get(prod);
      list.sort(sortFn);
      for (const it of list) out.push(it);
    }
    return out;
  }

  /**
   * Interleaves largest anchor pieces with smallest filler pieces so interior cavities
   * get filled immediately before neighboring large parts seal them off.
   */
  function buildBigSmallOrder(baseItems) {
    const sorted = [...baseItems].sort((a, b) => b.area - a.area || b.sortH - a.sortH);
    const out = [];
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo <= hi) {
      out.push(sorted[lo++]);
      if (lo <= hi) out.push(sorted[lo++]);
      if (lo <= hi) out.push(sorted[hi--]);
    }
    return out;
  }

  const maxGridW = Math.max(400, Math.ceil(totalWidthEst * res) + 260 * (res / 2));
  const gridWordsPerRow = Math.ceil(maxGridW / 32) + 2;
  const grid = new Uint32Array(gridH * gridWordsPerRow);

  const collides = (bm, gx, gy) => {
    const sh = bm.shifts[gx & 31];
    const baseW = gx >>> 5;
    const cnt = sh.count;
    const dy = sh.dy;
    const wOff = sh.wOff;
    const bits = sh.bits;
    for (let i = 0; i < cnt; i++) {
      if ((grid[(gy + dy[i]) * gridWordsPerRow + baseW + wOff[i]] & bits[i]) !== 0) return true;
    }
    return false;
  };

  const stamp = (bm, gx, gy) => {
    const sh = bm.shifts[gx & 31];
    const baseW = gx >>> 5;
    const cnt = sh.count;
    const dy = sh.dy;
    const wOff = sh.wOff;
    const bits = sh.bits;
    for (let i = 0; i < cnt; i++) {
      grid[(gy + dy[i]) * gridWordsPerRow + baseW + wOff[i]] |= bits[i];
    }
  };

  const unstamp = (bm, gx, gy) => {
    const sh = bm.shifts[gx & 31];
    const baseW = gx >>> 5;
    const cnt = sh.count;
    const dy = sh.dy;
    const wOff = sh.wOff;
    const bits = sh.bits;
    for (let i = 0; i < cnt; i++) {
      grid[(gy + dy[i]) * gridWordsPerRow + baseW + wOff[i]] &= (~bits[i]) >>> 0;
    }
  };

  // Fast boundary contact score: counts how many perimeter probes hug existing pieces or roll walls
  const contactScore = (bm, gx, gy) => {
    const pdx = bm.probeDx;
    const pdy = bm.probeDy;
    let hits = 0;
    for (let i = 0; i < pdx.length; i++) {
      const px = gx + pdx[i];
      const py = gy + pdy[i];
      if (px < 0 || py < 0 || py >= gridH) {
        hits += 1.2; // Slight preference for hugging roll walls cleanly
      } else if ((grid[py * gridWordsPerRow + (px >>> 5)] & (1 << (px & 31))) !== 0) {
        hits += 1.0;
      }
    }
    return hits;
  };

  // Fast exponential-step slide-left: jumps across empty space in O(log d) instead of O(d)
  const slideLeft = (v, fx, fy, minX) => {
    let step = 16;
    while (step >= 1) {
      while (fx - step >= minX && !collides(v, fx - step, fy)) fx -= step;
      step >>= 1;
    }
    return fx;
  };

  const slideY = (v, fx, fy, maxGy, down) => {
    let step = 8;
    if (!down) {
      while (step >= 1) {
        while (fy - step >= 0 && !collides(v, fx, fy - step)) fy -= step;
        step >>= 1;
      }
    } else {
      while (step >= 1) {
        while (fy + step <= maxGy && !collides(v, fx, fy + step)) fy += step;
        step >>= 1;
      }
    }
    return fy;
  };

  // Full diagonal settle: slide left -> slide wall -> slide left -> optional second settle
  const settleSpot = (v, gx, gy, minX, maxGy, hugBottom) => {
    let fx = slideLeft(v, gx, gy, minX);
    let fy = slideY(v, fx, gy, maxGy, hugBottom);
    const fx2 = slideLeft(v, fx, fy, minX);
    if (fx2 < fx) {
      fx = fx2;
      fy = slideY(v, fx, fy, maxGy, hugBottom);
    }
    return { fx, fy };
  };

  function placeSingleItem(item, maxUsedX, yMode, bestKnownMaxX, xStep, yStep, idx, prodStats = null) {
    const variants = item.variants;
    let bestSpot = null;
    const topDown = yMode === 'top' || (yMode === 'alt' && (idx & 1) === 1);
    const isPocketMode = yMode === 'pocket' || yMode === 'bestY';
    const prodAnchor = (useProductGrouping && prodStats) ? prodStats.get(item.pattern.product) : null;
    const isLargeEdgePart = Boolean(largePartsAtEdges && largeAreaThreshold > 0 && item.area >= largeAreaThreshold);

    const considerSpot = (fx, fy, v, maxGy, tiePref, useContact = false) => {
      const rightX = fx + v.pw;
      const newMaxX = maxUsedX > rightX ? maxUsedX : rightX;
      const edgeDist = Math.min(fy, maxGy - fy);
      const centerDist = Math.abs(fy - maxGy * 0.5);

      if (prodAnchor || largePartsAtEdges) {
        let score = newMaxX * 2.4 + rightX * 0.25;
        if (useContact) score -= contactScore(v, fx, fy) * (0.28 * res);
        if (prodAnchor) {
          const cx = fx + v.pw * 0.5;
          const cy = fy + v.ph * 0.5;
          const dist = Math.abs(cx - prodAnchor.avgX) + 0.45 * Math.abs(cy - prodAnchor.avgY);
          score += dist * 0.38;
        }
        if (largePartsAtEdges) {
          score += isLargeEdgePart ? (edgeDist * 1.9) : (centerDist * 0.18);
        }
        if (!bestSpot || score < bestSpot.score) {
          bestSpot = { fx, fy, rightX, newMaxX, score, variant: v };
        }
        return;
      }

      if (useContact) {
        // Primary: never extend roll length; Secondary: deepest left pocket; Tertiary: highest neighbor/wall contact
        const cScore = contactScore(v, fx, fy);
        const score = newMaxX * 10000 + rightX * 12 - cScore * (2.5 * res) + edgeDist * 0.05;
        if (!bestSpot || score < bestSpot.score) {
          bestSpot = { fx, fy, rightX, newMaxX, score, variant: v };
        }
        return;
      }

      const bestMaxX = bestSpot ? bestSpot.newMaxX : Infinity;
      if (
        !bestSpot ||
        newMaxX < bestMaxX ||
        (newMaxX === bestMaxX && rightX < bestSpot.rightX) ||
        (newMaxX === bestMaxX && rightX === bestSpot.rightX && tiePref < bestSpot.tiePref)
      ) {
        bestSpot = { fx, fy, rightX, newMaxX, tiePref, variant: v };
      }
    };

    const scanWindow = (v, startX, endX, maxGy) => {
      const minSlideX = prodAnchor ? Math.max(0, startX) : 0;

      // Multi-Y Pocket-Filling scan: tests ONLY the top & bottom boundaries of each free vertical
      // channel at each X column (20x faster than settling every interior Y, zero quality loss!)
      if (isPocketMode || prodAnchor || isLargeEdgePart) {
        let foundAny = false;
        let firstFoundX = Infinity;
        for (let gx = startX; gx <= endX; gx += xStep) {
          if (bestSpot && !prodAnchor && !isLargeEdgePart && gx + v.pw > bestSpot.rightX + xStep) break;
          if (foundAny && gx > firstFoundX + Math.min(v.pw * 0.4, 24 * res)) break;
          let foundAtCol = false;
          let inFree = false;
          let freeStart = 0;

          for (let gy = 0; gy <= maxGy; gy += yStep) {
            const free = !collides(v, gx, gy);
            if (free && !inFree) {
              inFree = true;
              freeStart = gy;
              // Top of free vertical channel -> settle upward
              const { fx, fy } = settleSpot(v, gx, gy, minSlideX, maxGy, false);
              considerSpot(fx, fy, v, maxGy, Math.min(fy, maxGy - fy), isPocketMode);
              foundAtCol = true;
              if (!foundAny) firstFoundX = gx;
              foundAny = true;
            } else if (!free && inFree) {
              inFree = false;
              const freeEnd = gy - yStep;
              if (freeEnd > freeStart) {
                // Bottom of free vertical channel -> settle downward
                const { fx, fy } = settleSpot(v, gx, freeEnd, minSlideX, maxGy, true);
                considerSpot(fx, fy, v, maxGy, Math.min(fy, maxGy - fy), isPocketMode);
              }
            }
          }
          if (inFree) {
            // Channel reaches bottom roll edge -> test exact maxGy settling downward
            const endY = !collides(v, gx, maxGy) ? maxGy : (Math.floor(maxGy / yStep) * yStep);
            const { fx, fy } = settleSpot(v, gx, endY, minSlideX, maxGy, true);
            considerSpot(fx, fy, v, maxGy, Math.min(fy, maxGy - fy), isPocketMode);
          } else if (maxGy > 0 && (maxGy % yStep) !== 0 && !collides(v, gx, maxGy)) {
            const { fx, fy } = settleSpot(v, gx, maxGy, minSlideX, maxGy, true);
            considerSpot(fx, fy, v, maxGy, maxGy - fy, isPocketMode);
            foundAtCol = true;
            if (!foundAny) firstFoundX = gx;
            foundAny = true;
          }
          if (foundAtCol && !prodAnchor && !isLargeEdgePart) break;
          if (foundAtCol && prodAnchor && bestSpot && bestSpot.newMaxX <= maxUsedX) break;
        }
        return foundAny;
      }

      // Fast directional scan (bottom / top / alt) — tests free-channel boundaries at first fitting X
      for (let gx = startX; gx <= endX; gx += xStep) {
        if (bestSpot && gx + v.pw > bestSpot.rightX + xStep) break;
        let foundAtCol = false;
        if (!topDown) {
          let prevFree = false;
          for (let gy = 0; gy <= maxGy; gy += yStep) {
            const free = !collides(v, gx, gy);
            if (free && !prevFree) {
              const { fx, fy } = settleSpot(v, gx, gy, minSlideX, maxGy, false);
              considerSpot(fx, fy, v, maxGy, fy, false);
              foundAtCol = true;
            }
            prevFree = free;
          }
        } else {
          let prevFree = false;
          for (let gy = maxGy; gy >= 0; gy -= yStep) {
            const free = !collides(v, gx, gy);
            if (free && !prevFree) {
              const { fx, fy } = settleSpot(v, gx, gy, minSlideX, maxGy, true);
              considerSpot(fx, fy, v, maxGy, maxGy - fy, false);
              foundAtCol = true;
            }
            prevFree = free;
          }
        }
        if (foundAtCol) return true;
      }
      return false;
    };

    for (let vi = 0; vi < variants.length; vi++) {
      const v = variants[vi];
      if (v.ph > gridH) continue;
      const maxGy = gridH - v.ph;
      const limitX = Math.min(maxGridW - v.pw - 1, Math.min(maxUsedX + v.pw + 4 * res, bestKnownMaxX + xStep));

      if (prodAnchor) {
        const localStart = Math.max(0, Math.floor(prodAnchor.minX - 12 * res));
        scanWindow(v, localStart, limitX, maxGy);
        if (localStart > 0 && (!bestSpot || bestSpot.rightX > maxUsedX)) {
          scanWindow(v, 0, Math.min(localStart - 1, limitX), maxGy);
        }
      } else {
        scanWindow(v, 0, limitX, maxGy);
      }
    }
    return bestSpot;
  }

  function evaluateOrdering(ordered, yMode, xStep = Math.max(2, res), yStep = Math.max(2, res), bestKnownMaxX = Infinity) {
    grid.fill(0);
    const placements = [];
    const prodStats = useProductGrouping ? new Map() : null;
    let maxUsedX = 0;

    for (let idx = 0; idx < ordered.length; idx++) {
      const item = ordered[idx];
      const spot = placeSingleItem(item, maxUsedX, yMode, bestKnownMaxX, xStep, yStep, idx, prodStats);
      if (spot) {
        stamp(spot.variant, spot.fx, spot.fy);
        if (spot.rightX > maxUsedX) maxUsedX = spot.rightX;
        if (prodStats) updateProdStats(prodStats, item.pattern.product, spot.fx, spot.fy, spot.variant);
        placements.push({ item, fx: spot.fx, fy: spot.fy, rightX: spot.rightX, variant: spot.variant });
        if (maxUsedX > bestKnownMaxX + (useProductGrouping ? 2 * res : res)) {
          return { maxUsedX: Infinity, productSpread: Infinity, placements, ordered, yMode };
        }
      }
    }
    return { maxUsedX, productSpread: computeProductSpread(placements), placements, ordered, yMode };
  }

  /**
   * Ruin-and-Recreate Large Neighborhood Search (LNS) step:
   * Keep dense left section stamped, unstamp rightmost tail + 1-2 interior pieces,
   * and re-insert them using pocket-fill / directional placement.
   */
  function ruinAndRecreate(baseRun, rng, ruinFrac, yMode, bestKnownMaxX) {
    if (!baseRun || !baseRun.placements || baseRun.placements.length < 3) return null;
    grid.fill(0);
    const sorted = [...baseRun.placements].sort((a, b) => a.rightX - b.rightX);
    const n = sorted.length;
    const ruinK = Math.max(2, Math.min(n - 1, Math.round(n * ruinFrac)));
    const keepCount = n - ruinK;

    const kept = [];
    const ruined = [];
    for (let i = 0; i < n; i++) {
      if (i < keepCount) kept.push(sorted[i]);
      else ruined.push(sorted[i].item);
    }

    // Pull 1-2 random pieces from the kept block to open fresh interlocking pockets
    if (kept.length > 2 && rng() < 0.6) {
      const ri = Math.floor(rng() * kept.length);
      ruined.push(kept.splice(ri, 1)[0].item);
    }

    let maxUsedX = 0;
    const placements = [];
    const prodStats = useProductGrouping ? new Map() : null;
    for (const pl of kept) {
      stamp(pl.variant, pl.fx, pl.fy);
      if (pl.rightX > maxUsedX) maxUsedX = pl.rightX;
      if (prodStats) updateProdStats(prodStats, pl.item.pattern.product, pl.fx, pl.fy, pl.variant);
      placements.push(pl);
    }

    const modeRoll = rng();
    if (useProductGrouping && modeRoll < 0.78) {
      const prodOrderRank = new Map();
      for (const it of ruined) {
        const prod = it.pattern.product;
        if (!prodOrderRank.has(prod)) {
          const anchor = prodStats?.get(prod);
          prodOrderRank.set(prod, anchor ? anchor.avgX : (100000 + rng() * 1000));
        }
      }
      ruined.sort((a, b) => {
        const pa = prodOrderRank.get(a.pattern.product);
        const pb = prodOrderRank.get(b.pattern.product);
        if (pa !== pb) return pa - pb;
        return modeRoll < 0.4 ? (b.area - a.area) : (b.sortH - a.sortH);
      });
    } else if (modeRoll < 0.35) {
      ruined.reverse();
    } else if (modeRoll < 0.6) {
      ruined.sort((a, b) => b.area - a.area);
    } else if (modeRoll < 0.8) {
      ruined.sort((a, b) => b.sortH - a.sortH);
    } else {
      for (let i = ruined.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = ruined[i]; ruined[i] = ruined[j]; ruined[j] = tmp;
      }
    }

    const step = Math.max(2, res);
    for (let i = 0; i < ruined.length; i++) {
      const spot = placeSingleItem(ruined[i], maxUsedX, yMode, bestKnownMaxX, step, step, i, prodStats);
      if (!spot) return null;
      stamp(spot.variant, spot.fx, spot.fy);
      if (spot.rightX > maxUsedX) maxUsedX = spot.rightX;
      if (prodStats) updateProdStats(prodStats, ruined[i].pattern.product, spot.fx, spot.fy, spot.variant);
      placements.push({ item: ruined[i], fx: spot.fx, fy: spot.fy, rightX: spot.rightX, variant: spot.variant });
      if (maxUsedX > bestKnownMaxX + (useProductGrouping ? 2 * res : res)) return null;
    }

    return { maxUsedX, productSpread: computeProductSpread(placements), placements, ordered: placements.map(p => p.item), yMode };
  }

  /**
   * Unbundle any mated pairs into individual pieces so each piece can independently
   * wiggle deeper into concave cavities and neighboring gaps during compaction.
   */
  function unbundlePlacements(placements) {
    const out = [];
    for (const pl of placements) {
      if (pl.item.isPair && pl.variant.isPair) {
        const singleVariants = maskCache.get(pl.item.pattern.id) || [];
        for (const ch of pl.variant.children) {
          const sv = singleVariants.find(v => v.angle === ch.angle) || singleVariants[0];
          if (!sv) continue;
          const fx = pl.fx + ch.ox;
          const fy = pl.fy + ch.oy;
          const p = pl.item.pattern;
          const bboxArea = p.widthCm * p.heightCm;
          out.push({
            item: {
              isPair: false,
              pattern: p,
              area: pl.item.singleArea,
              variants: singleVariants,
              sortH: p.heightCm,
              sortW: p.widthCm,
              bboxArea
            },
            fx,
            fy,
            rightX: fx + sv.pw,
            variant: sv
          });
        }
      } else {
        out.push({ ...pl });
      }
    }
    return out;
  }

  /**
   * Multi-Pass "Unbundle, Shake & Squeeze" + Frontier Tail-Attack Compaction at full 1px precision.
   */
  function compactWinningRun(run, budgetMs = 180) {
    if (!run || !run.placements || run.placements.length < 2) return run;
    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const startMs = nowMs();

    grid.fill(0);
    const list = unbundlePlacements(run.placements);
    for (const pl of list) stamp(pl.variant, pl.fx, pl.fy);

    const fineYStep = Math.max(1, res - 1);
    const xStride = Math.max(1, res - 1);
    const maxPasses = 3;

    for (let pass = 0; pass < maxPasses; pass++) {
      if (nowMs() - startMs > budgetMs) break;
      let improved = false;
      const indices = list.map((_, i) => i).sort((a, b) => list[b].rightX - list[a].rightX);

      for (let k = 0; k < indices.length; k++) {
        if (nowMs() - startMs > budgetMs) break;
        const idx = indices[k];
        const pl = list[idx];
        unstamp(pl.variant, pl.fx, pl.fy);

        let minAllowedX = 0;
        if (useProductGrouping) {
          let pMinX = Infinity;
          for (let j = 0; j < list.length; j++) {
            if (j !== idx && list[j].item.pattern.product === pl.item.pattern.product) {
              if (list[j].fx < pMinX) pMinX = list[j].fx;
            }
          }
          if (Number.isFinite(pMinX)) minAllowedX = Math.max(0, Math.floor(pMinX - 12 * res));
        }

        let best = { fx: pl.fx, fy: pl.fy, rightX: pl.rightX, variant: pl.variant };
        const variants = pl.item.variants;

        for (let vi = 0; vi < variants.length; vi++) {
          const v = variants[vi];
          if (v.ph > gridH) continue;
          const maxGy = gridH - v.ph;
          const searchX = Math.min(maxGridW - v.pw - 1, best.rightX - v.pw - 1);
          if (searchX < minAllowedX) continue;

          for (let gx = minAllowedX; gx <= searchX; gx += xStride) {
            if (gx + v.pw >= best.rightX) break;
            let foundAtCol = false;
            let inFree = false;
            let freeStart = 0;
            for (let gy = 0; gy <= maxGy; gy += fineYStep) {
              const free = !collides(v, gx, gy);
              if (free && !inFree) {
                inFree = true;
                freeStart = gy;
                const sTop = settleSpot(v, gx, gy, minAllowedX, maxGy, false);
                if (sTop.fx + v.pw < best.rightX) {
                  best = { fx: sTop.fx, fy: sTop.fy, rightX: sTop.fx + v.pw, variant: v };
                  improved = true;
                }
                foundAtCol = true;
              } else if (!free && inFree) {
                inFree = false;
                const freeEnd = gy - fineYStep;
                if (freeEnd > freeStart) {
                  const sBot = settleSpot(v, gx, freeEnd, minAllowedX, maxGy, true);
                  if (sBot.fx + v.pw < best.rightX) {
                    best = { fx: sBot.fx, fy: sBot.fy, rightX: sBot.fx + v.pw, variant: v };
                    improved = true;
                  }
                }
              }
            }
            if (inFree) {
              const endY = !collides(v, gx, maxGy) ? maxGy : (Math.floor(maxGy / fineYStep) * fineYStep);
              const sBot = settleSpot(v, gx, endY, minAllowedX, maxGy, true);
              if (sBot.fx + v.pw < best.rightX) {
                best = { fx: sBot.fx, fy: sBot.fy, rightX: sBot.fx + v.pw, variant: v };
                improved = true;
              }
            }
            if (foundAtCol) break;
          }
        }

        // In-place diagonal wiggle if no earlier column opened
        if (best.fx === pl.fx && best.fy === pl.fy) {
          const maxGy = gridH - pl.variant.ph;
          const s = settleSpot(pl.variant, pl.fx, pl.fy, minAllowedX, maxGy, (pass & 1) === 1);
          if (s.fx + pl.variant.pw < best.rightX) {
            best = { fx: s.fx, fy: s.fy, rightX: s.fx + pl.variant.pw, variant: pl.variant };
            improved = true;
          }
        }

        list[idx] = { ...pl, fx: best.fx, fy: best.fy, rightX: best.rightX, variant: best.variant };
        stamp(best.variant, best.fx, best.fy);
      }

      if (!improved) break;
    }

    // Frontier Tail-Attack: unstamp the rightmost 3-5 pieces and try re-inserting in multiple orders
    let curMaxX = 0;
    for (const pl of list) if (pl.rightX > curMaxX) curMaxX = pl.rightX;

    if (list.length >= 4 && (nowMs() - startMs < budgetMs * 1.4)) {
      const tailK = Math.min(5, Math.max(3, Math.ceil(list.length * 0.2)));
      const byRight = list.map((_, i) => i).sort((a, b) => list[b].rightX - list[a].rightX);
      const tailIdx = byRight.slice(0, tailK);
      const tailSet = new Set(tailIdx);
      const baseList = list.filter((_, i) => !tailSet.has(i));
      const tailItems = tailIdx.map(i => list[i].item);

      const tailOrders = [
        [...tailItems].sort((a, b) => b.sortW - a.sortW || b.area - a.area),
        [...tailItems].sort((a, b) => b.sortH - a.sortH || b.area - a.area),
        [...tailItems].sort((a, b) => a.area - b.area),
        [...tailItems].reverse()
      ];

      let bestTailPlacements = null;
      let bestTailMaxX = curMaxX;

      for (const tOrd of tailOrders) {
        if (nowMs() - startMs > budgetMs * 1.8) break;
        grid.fill(0);
        let maxX = 0;
        const prodStats = useProductGrouping ? new Map() : null;
        for (const pl of baseList) {
          stamp(pl.variant, pl.fx, pl.fy);
          if (pl.rightX > maxX) maxX = pl.rightX;
          if (prodStats) updateProdStats(prodStats, pl.item.pattern.product, pl.fx, pl.fy, pl.variant);
        }
        const candTail = [];
        let ok = true;
        for (let i = 0; i < tOrd.length; i++) {
          const spot = placeSingleItem(tOrd[i], maxX, 'pocket', bestTailMaxX, Math.max(1, res - 1), Math.max(1, res - 1), i, prodStats);
          if (!spot || spot.rightX >= bestTailMaxX) { ok = false; break; }
          stamp(spot.variant, spot.fx, spot.fy);
          if (spot.rightX > maxX) maxX = spot.rightX;
          if (prodStats) updateProdStats(prodStats, tOrd[i].pattern.product, spot.fx, spot.fy, spot.variant);
          candTail.push({ item: tOrd[i], fx: spot.fx, fy: spot.fy, rightX: spot.rightX, variant: spot.variant });
        }
        if (ok && maxX < bestTailMaxX) {
          bestTailMaxX = maxX;
          bestTailPlacements = [...baseList, ...candTail];
        }
      }

      if (bestTailPlacements) {
        return {
          ...run,
          maxUsedX: bestTailMaxX,
          productSpread: computeProductSpread(bestTailPlacements),
          placements: bestTailPlacements
        };
      }
    }

    return { ...run, maxUsedX: curMaxX, productSpread: computeProductSpread(list), placements: list };
  }

  function finalizeResult(bestRun) {
    const placed = [];
    let trueMaxRightCm = 0;
    for (const pl of (bestRun ? bestRun.placements : [])) {
      const padCm = (pl.variant.padPx || 0) / res;
      if (pl.item.isPair && pl.variant.isPair) {
        for (const ch of pl.variant.children) {
          const xCm = Math.max(0, (pl.fx + ch.ox) / res + padCm);
          const yCm = Math.max(0, (pl.fy + ch.oy) / res + padCm);
          const dims = getRotatedDims(pl.item.pattern.widthCm, pl.item.pattern.heightCm, ch.angle);
          if (xCm + dims.w > trueMaxRightCm) trueMaxRightCm = xCm + dims.w;
          placed.push({
            pattern: pl.item.pattern,
            xCm,
            yCm,
            angle: ch.angle,
            areaCm2: pl.item.singleArea
          });
        }
      } else if (pl.item.pattern._bulkMeta) {
        const meta = pl.item.pattern._bulkMeta;
        const bx = Math.max(0, pl.fx / res + padCm);
        const by = Math.max(0, pl.fy / res + padCm);
        const bang = pl.variant.angle;
        const blockDims = getRotatedDims(meta.blockW, meta.blockH, bang);
        if (bx + blockDims.w > trueMaxRightCm) trueMaxRightCm = bx + blockDims.w;
        for (const entry of meta.offsets) {
          const lx = entry[0];
          const ly = entry[1];
          const localAng = entry[2] || 0;
          let px, py, pAng;
          if (bang === 180) {
            px = bx + (meta.blockW - lx - meta.w);
            py = by + (meta.blockH - ly - meta.h);
            pAng = (localAng + 180) % 360;
          } else if (bang === 90) {
            px = bx + (meta.blockH - ly - meta.h);
            py = by + lx;
            pAng = (localAng + 90) % 360;
          } else if (bang === 270) {
            px = bx + ly;
            py = by + (meta.blockW - lx - meta.w);
            pAng = (localAng + 270) % 360;
          } else {
            px = bx + lx;
            py = by + ly;
            pAng = localAng % 360;
          }
          placed.push({
            pattern: meta.sourcePattern,
            xCm: Math.max(0, px),
            yCm: Math.max(0, py),
            angle: pAng,
            areaCm2: meta.singleArea
          });
        }
      } else {
        const xCm = Math.max(0, pl.fx / res + padCm);
        const yCm = Math.max(0, pl.fy / res + padCm);
        const dims = getRotatedDims(pl.item.pattern.widthCm, pl.item.pattern.heightCm, pl.variant.angle);
        if (xCm + dims.w > trueMaxRightCm) trueMaxRightCm = xCm + dims.w;
        placed.push({
          pattern: pl.item.pattern,
          xCm,
          yCm,
          angle: pl.variant.angle,
          mirror: Boolean(pl.variant.mirror),
          areaCm2: pl.item.area
        });
      }
    }

    const markerLengthCm = placed.length > 0 ? Math.max(0, trueMaxRightCm) : 0;
    const trueAreaCm2 = placed.reduce((s, p) => s + p.areaCm2, 0);
    const totalRollAreaCm2 = Math.max(1, markerLengthCm * rollWidthCm);
    const utilization = Math.min(99, (trueAreaCm2 / totalRollAreaCm2) * 100);
    const waste = Math.max(0, 100 - utilization);

    return {
      mode, groupKey, label, rollWidthCm, usableW, selvageCm,
      placed,
      markerLengthCm,
      totalRollLengthCm: markerLengthCm * layers,
      layers, setsSummary, unitsCut: totalUnitsCut,
      trueAreaCm2, utilization, waste,
      unfitCount,
      strategyUsed: bestRun ? bestRun.strategyLabel : 'standard'
    };
  }

  function buildOrderFromPatternPriority(baseItems, priorityIds) {
    const rank = new Map();
    priorityIds.forEach((pid, i) => rank.set(String(pid), i));
    return [...baseItems].sort((a, b) => {
      const ra = rank.has(a.pattern.id) ? rank.get(a.pattern.id) : 999;
      const rb = rank.has(b.pattern.id) ? rank.get(b.pattern.id) : 999;
      return ra - rb || b.area - a.area;
    });
  }

  function isPatternRectangular(p) {
    if (!truePoly || p._bulkMeta) return true;
    const poly = p.poly;
    if (!Array.isArray(poly) || poly.length < 3) return true;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [nx, ny] of poly) {
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
    }
    const bw = maxX - minX;
    const bh = maxY - minY;
    if (bw <= 1e-6 || bh <= 1e-6) return true;
    return polygonAreaNorm(poly) / (bw * bh) >= 0.98;
  }

  function tryRectangularSnapPack() {
    if (instances.length === 0 || !instances.every(it => isPatternRectangular(it.pattern))) {
      return null;
    }
    const gap = Math.max(0, spacingCm);
    const items = instances.map(it => ({
      pattern: it.pattern,
      w: it.pattern.widthCm,
      h: it.pattern.heightCm,
      area: it.area
    }));

    const maxRectsRun = (ordered, heur) => {
      let free = [[0, 0, 1e6, usableW]];
      const placed = [];
      let maxX = 0;
      for (const item of ordered) {
        const cands = [];
        if (item.h <= usableW + 1e-6) cands.push([item.w, item.h, 0]);
        if (allow90Global && Math.abs(item.w - item.h) > 1e-6 && item.w <= usableW + 1e-6) {
          cands.push([item.h, item.w, 90]);
        }
        if (cands.length === 0) continue;
        let bestPick = null;
        let bestS0 = Infinity, bestS1 = Infinity, bestS2 = Infinity, bestS3 = Infinity;
        for (const [rw, rh, ang] of cands) {
          for (let fi = 0; fi < free.length; fi++) {
            const [fx, fy, fw, fh] = free[fi];
            if (rw <= fw + 1e-6 && rh <= fh + 1e-6) {
              const remW = fw - rw;
              const remH = fh - rh;
              const newMax = fx + rw > maxX ? fx + rw : maxX;
              let s0, s1, s2, s3;
              if (heur === 'bl') {
                s0 = newMax; s1 = fx; s2 = fy; s3 = 0;
              } else if (heur === 'bssf') {
                s0 = newMax; s1 = Math.min(remW, remH); s2 = Math.max(remW, remH); s3 = fx;
              } else if (heur === 'blsf') {
                s0 = newMax; s1 = Math.max(remW, remH); s2 = Math.min(remW, remH); s3 = fx;
              } else if (heur === 'baf') {
                s0 = newMax; s1 = fw * fh - rw * rh; s2 = Math.min(remW, remH); s3 = fx;
              } else {
                s0 = fx; s1 = remH; s2 = fy; s3 = 0;
              }
              if (
                s0 < bestS0 - 1e-6 ||
                (Math.abs(s0 - bestS0) <= 1e-6 && (
                  s1 < bestS1 - 1e-6 ||
                  (Math.abs(s1 - bestS1) <= 1e-6 && (
                    s2 < bestS2 - 1e-6 ||
                    (Math.abs(s2 - bestS2) <= 1e-6 && s3 < bestS3 - 1e-6)
                  ))
                ))
              ) {
                bestS0 = s0; bestS1 = s1; bestS2 = s2; bestS3 = s3;
                bestPick = [fx, fy, rw, rh, ang];
              }
            }
          }
        }
        if (!bestPick) return null;
        const [px, py, rw, rh, ang] = bestPick;
        placed.push([px, py, rw, rh, ang, item]);
        if (px + rw > maxX) maxX = px + rw;
        const ux0 = px - gap, uy0 = py - gap, ux1 = px + rw + gap, uy1 = py + rh + gap;
        const nextFree = [];
        for (let fi = 0; fi < free.length; fi++) {
          const [fx, fy, fw, fh] = free[fi];
          const fx1 = fx + fw, fy1 = fy + fh;
          if (ux0 >= fx1 - 1e-6 || ux1 <= fx + 1e-6 || uy0 >= fy1 - 1e-6 || uy1 <= fy + 1e-6) {
            nextFree.push(free[fi]);
            continue;
          }
          if (ux0 > fx + 1e-6) nextFree.push([fx, fy, ux0 - fx, fh]);
          if (ux1 < fx1 - 1e-6) nextFree.push([ux1, fy, fx1 - ux1, fh]);
          if (uy0 > fy + 1e-6) nextFree.push([fx, fy, fw, uy0 - fy]);
          if (uy1 < fy1 - 1e-6) nextFree.push([fx, uy1, fw, fy1 - uy1]);
        }
        const pruned = [];
        for (let i = 0; i < nextFree.length; i++) {
          const [ax0, ay0, aw, ah] = nextFree[i];
          if (aw <= 0.1 || ah <= 0.1) continue;
          const ax1 = ax0 + aw, ay1 = ay0 + ah;
          let contained = false;
          for (let j = 0; j < nextFree.length; j++) {
            if (i === j) continue;
            const [bx0, by0, bw, bh] = nextFree[j];
            if (ax0 >= bx0 - 1e-6 && ay0 >= by0 - 1e-6 && ax1 <= bx0 + bw + 1e-6 && ay1 <= by0 + bh + 1e-6) {
              contained = true;
              break;
            }
          }
          if (!contained) pruned.push(nextFree[i]);
        }
        free = pruned;
      }
      return { maxX, placed };
    };

    const gravityCompact = (rects) => {
      const r = rects.map(x => [...x]);
      const n = r.length;
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        const ordX = Array.from({ length: n }, (_, i) => i).sort((a, b) => (r[a][0] - r[b][0]) || (r[a][1] - r[b][1]));
        for (const i of ordX) {
          const [px, py, rw, rh] = r[i];
          let nx = 0;
          for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const [ox, oy, ow, oh] = r[j];
            if (oy < py + rh + gap - 1e-6 && oy + oh + gap > py + 1e-6 && ox + ow <= px + 1e-5) {
              if (ox + ow + gap > nx) nx = ox + ow + gap;
            }
          }
          if (nx < px - 1e-4) { r[i][0] = nx; moved = true; }
        }
        const ordY = Array.from({ length: n }, (_, i) => i).sort((a, b) => (r[a][1] - r[b][1]) || (r[a][0] - r[b][0]));
        for (const i of ordY) {
          const [px, py, rw, rh] = r[i];
          let ny = 0;
          for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const [ox, oy, ow, oh] = r[j];
            if (ox < px + rw + gap - 1e-6 && ox + ow + gap > px + 1e-6 && oy + oh <= py + 1e-5) {
              if (oy + oh + gap > ny) ny = oy + oh + gap;
            }
          }
          if (ny < py - 1e-4) { r[i][1] = ny; moved = true; }
        }
        if (!moved) break;
      }
      let maxX = 0;
      for (const x of r) if (x[0] + x[2] > maxX) maxX = x[0] + x[2];
      return { maxX, placed: r };
    };

    const sorts = [
      [...items].sort((a, b) => (b.w - a.w) || (b.h - a.h)),
      [...items].sort((a, b) => (b.h - a.h) || (b.w - a.w)),
      [...items].sort((a, b) => (b.w * b.h - a.w * a.h) || (b.w - a.w)),
      [...items].sort((a, b) => (Math.max(b.w, b.h) - Math.max(a.w, a.h)) || (Math.min(b.w, b.h) - Math.min(a.w, a.h))),
      [...items].sort((a, b) => ((b.w + b.h) - (a.w + a.h)) || (b.h - a.h)),
    ];
    let best = null;
    for (const ord of sorts) {
      for (const h of ['bl', 'bssf', 'blsf', 'baf', 'col']) {
        const res = maxRectsRun(ord, h);
        if (res) {
          const comp = gravityCompact(res.placed);
          if (!best || comp.maxX < best.maxX) best = comp;
        }
      }
    }
    if (!best) return null;

    const placed = [];
    for (const [px, py, rw, rh, ang, item] of best.placed) {
      if (item.pattern._bulkMeta) {
        const meta = item.pattern._bulkMeta;
        for (const entry of meta.offsets) {
          const lx = entry[0];
          const ly = entry[1];
          const localAng = entry[2] || 0;
          let sx, sy, sAng;
          if (ang === 90) {
            sx = px + (meta.blockH - ly - meta.h);
            sy = py + lx;
            sAng = (localAng + 90) % 360;
          } else {
            sx = px + lx;
            sy = py + ly;
            sAng = localAng % 360;
          }
          placed.push({
            pattern: meta.sourcePattern,
            xCm: Math.max(0, sx),
            yCm: Math.max(0, sy),
            angle: sAng,
            areaCm2: meta.singleArea
          });
        }
      } else {
        placed.push({
          pattern: item.pattern,
          xCm: Math.max(0, px),
          yCm: Math.max(0, py),
          angle: ang,
          areaCm2: item.area
        });
      }
    }

    const markerLengthCm = placed.length > 0 ? Math.max(0, best.maxX) : 0;
    const trueAreaCm2 = placed.reduce((s, p) => s + p.areaCm2, 0);
    const totalRollAreaCm2 = Math.max(1, markerLengthCm * rollWidthCm);
    const utilization = Math.min(99, (trueAreaCm2 / totalRollAreaCm2) * 100);
    const waste = Math.max(0, 100 - utilization);

    return {
      mode, groupKey, label, rollWidthCm, usableW, selvageCm,
      placed,
      markerLengthCm,
      totalRollLengthCm: markerLengthCm * layers,
      layers, setsSummary, unitsCut: totalUnitsCut,
      trueAreaCm2, utilization, waste,
      unfitCount,
      engine: 'RectPack Guillotine · Snap',
      strategyUsed: 'RectPack Guillotine · Snap'
    };
  }

  return {
    res,
    singleItems,
    pairedItems,
    useProductGrouping,
    isBetterRun,
    buildProductGroupedOrder,
    buildBigSmallOrder,
    evaluateOrdering,
    ruinAndRecreate,
    compactWinningRun,
    finalizeResult,
    tryRectangularSnapPack,
    buildOrderFromPatternPriority
  };
}

const SORT_HEURISTICS = [
  { name: 'height', fn: (a, b) => b.sortH - a.sortH || b.area - a.area },
  { name: 'area', fn: (a, b) => b.area - a.area || b.sortH - a.sortH },
  { name: 'width', fn: (a, b) => b.sortW - a.sortW || b.sortH - a.sortH },
  { name: 'concavity', fn: (a, b) => (b.concavity || 0) - (a.concavity || 0) || b.area - a.area },
  { name: 'strip', fn: (a, b) => (b.aspect || 1) - (a.aspect || 1) || b.sortW - a.sortW },
  { name: 'bbox', fn: (a, b) => b.bboxArea - a.bboxArea || b.sortH - a.sortH },
  { name: 'perim', fn: (a, b) => (b.sortW + b.sortH) - (a.sortW + a.sortH) || b.area - a.area },
  { name: 'maxdim', fn: (a, b) => Math.max(b.sortW, b.sortH) - Math.max(a.sortW, a.sortH) || b.area - a.area }
];

export function nestBatch(
  mode,
  groupKey,
  rollWidthCm,
  selvageCm,
  spacingCm,
  truePoly,
  allow180Global,
  options = {}
) {
  const ctx = createNestingContext(mode, groupKey, rollWidthCm, selvageCm, spacingCm, truePoly, allow180Global, options);
  if (ctx.emptyResult) return ctx.emptyResult;

  const quality = options.quality || 'standard';
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const startMs = nowMs();
  const budgetMs = quality === 'deep' ? 950 : (quality === 'fast' ? 60 : 280);

  let bestRun = null;
  const record = (cand, label) => {
    if (ctx.isBetterRun(cand, bestRun)) {
      bestRun = { ...cand, strategyLabel: label };
      return true;
    }
    return false;
  };

  const xStep = quality === 'fast' ? 4 : Math.max(2, ctx.res);
  const yStep = quality === 'fast' ? 4 : Math.max(2, ctx.res);
  const activeSorts = quality === 'fast' ? SORT_HEURISTICS.slice(0, 3) : SORT_HEURISTICS;
  const yModes = quality === 'fast' ? ['bottom', 'alt'] : ['pocket', 'bottom', 'top', 'alt'];
  const prodRankModes = quality === 'fast' ? ['areaDesc'] : ['areaDesc', 'heightDesc', 'areaAsc'];

  if (ctx.useProductGrouping) {
    for (let pi = 0; pi < prodRankModes.length; pi++) {
      const prm = prodRankModes[pi];
      for (let si = 0; si < Math.min(activeSorts.length, 4); si++) {
        const sf = activeSorts[si];
        const ordSingle = ctx.buildProductGroupedOrder(ctx.singleItems, sf.fn, prm);
        for (const ym of yModes) {
          if (bestRun && nowMs() - startMs > budgetMs * 0.55) break;
          record(ctx.evaluateOrdering(ordSingle, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity), `grouped-${prm}-${sf.name}-${ym}`);
        }
        if (ctx.pairedItems && si < 2) {
          const ordPaired = ctx.buildProductGroupedOrder(ctx.pairedItems, sf.fn, prm);
          for (const ym of (quality === 'fast' ? ['bottom'] : ['pocket', 'bottom', 'alt'])) {
            if (bestRun && nowMs() - startMs > budgetMs * 0.65) break;
            record(ctx.evaluateOrdering(ordPaired, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity), `grouped-paired-${prm}-${sf.name}-${ym}`);
          }
        }
      }
    }
  } else {
    // Also evaluate big-small interleaved anchor+filler ordering
    if (quality !== 'fast') {
      const ordBS = ctx.buildBigSmallOrder(ctx.singleItems);
      record(ctx.evaluateOrdering(ordBS, 'pocket', xStep, yStep, Infinity), 'bigSmall-pocket');
      if (ctx.pairedItems) {
        const ordBSP = ctx.buildBigSmallOrder(ctx.pairedItems);
        record(ctx.evaluateOrdering(ordBSP, 'pocket', xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity), 'paired-bigSmall-pocket');
      }
    }

    for (let si = 0; si < activeSorts.length; si++) {
      const sf = activeSorts[si];
      const ordSingle = [...ctx.singleItems].sort(sf.fn);
      for (const ym of yModes) {
        if (bestRun && nowMs() - startMs > budgetMs * 0.58) break;
        record(ctx.evaluateOrdering(ordSingle, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity), `${sf.name}-${ym}`);
      }
      if (ctx.pairedItems && si < 4) {
        const ordPaired = [...ctx.pairedItems].sort(sf.fn);
        for (const ym of (quality === 'fast' ? ['bottom'] : ['pocket', 'bottom', 'alt'])) {
          if (bestRun && nowMs() - startMs > budgetMs * 0.68) break;
          record(ctx.evaluateOrdering(ordPaired, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity), `paired-${sf.name}-${ym}`);
        }
      }
    }
  }

  // Ruin-and-Recreate LNS + Simulated Annealing
  if (quality !== 'fast' && bestRun && bestRun.placements.length > 2) {
    let cur = bestRun;
    let seed = 2026;
    const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const maxLns = quality === 'deep' ? 56 : 16;
    const searchModes = ['pocket', 'bottom', 'top', 'alt'];
    for (let it = 0; it < maxLns; it++) {
      if (nowMs() - startMs > budgetMs) break;
      const frac = 0.22 + (it % 4) * 0.14;
      const ym = searchModes[it % 4];
      const cand = ctx.ruinAndRecreate(cur, rng, frac, ym, bestRun.maxUsedX);
      if (cand) {
        if (record(cand, `lns-${ym}`)) {
          cur = bestRun;
        } else if (cand.maxUsedX <= cur.maxUsedX + ctx.res && rng() < 0.35) {
          cur = cand;
        }
      }
    }
  }

  if (quality !== 'fast' && bestRun) {
    const compacted = ctx.compactWinningRun(bestRun, quality === 'deep' ? 280 : 120);
    if (ctx.isBetterRun(compacted, bestRun)) {
      bestRun = { ...compacted, strategyLabel: `${bestRun.strategyLabel}+compact` };
    }
  }

  const lnsRes = ctx.finalizeResult(bestRun);
  if (options.rectSnap !== false) {
    const rectRes = ctx.tryRectangularSnapPack();
    if (
      rectRes &&
      rectRes.placed.length >= lnsRes.placed.length &&
      rectRes.markerLengthCm <= lnsRes.markerLengthCm * 1.005
    ) {
      return rectRes;
    }
  }
  return lnsRes;
}

/**
 * Non-blocking High-Density Live Metaheuristic Optimizer.
 * Executes deterministic + concavity/strip/big-small heuristics + AI-guided priority orderings +
 * Ruin-and-Recreate (LNS) + Simulated Annealing + Unbundle Shake-and-Squeeze + Frontier Tail-Attack
 * with live progressive UI updates and Stop/Cancel support.
 */
export async function nestBatchAsync(
  mode,
  groupKey,
  rollWidthCm,
  selvageCm,
  spacingCm,
  truePoly,
  allow180Global,
  options = {}
) {
  const ctx = createNestingContext(mode, groupKey, rollWidthCm, selvageCm, spacingCm, truePoly, allow180Global, { ...options, quality: 'deep' });
  if (ctx.emptyResult) return ctx.emptyResult;

  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false;
  const customOrderings = Array.isArray(options.customOrderings) ? options.customOrderings : [];
  const lnsIterations = Math.max(40, Math.min(200, Number(options.lnsIterations) || 110));

  const yieldFrame = () => new Promise(resolve => setTimeout(resolve, 0));
  const step = Math.max(2, ctx.res);

  // Build Phase 1 deterministic + AI-guided task queue
  const tasks = [];
  for (const prio of customOrderings) {
    if (Array.isArray(prio) && prio.length > 0) {
      const ordS = ctx.buildOrderFromPatternPriority(ctx.singleItems, prio);
      tasks.push({ ord: ordS, ym: 'pocket', label: 'ai-order-pocket' });
      tasks.push({ ord: ordS, ym: 'bottom', label: 'ai-order-bottom' });
      tasks.push({ ord: ordS, ym: 'alt', label: 'ai-order-alt' });
      if (ctx.pairedItems) {
        const ordP = ctx.buildOrderFromPatternPriority(ctx.pairedItems, prio);
        tasks.push({ ord: ordP, ym: 'pocket', label: 'ai-paired-pocket' });
        tasks.push({ ord: ordP, ym: 'bottom', label: 'ai-paired-bottom' });
      }
    }
  }
  if (ctx.useProductGrouping) {
    for (const prm of ['areaDesc', 'heightDesc', 'areaAsc', 'widthDesc']) {
      for (const sf of SORT_HEURISTICS.slice(0, 5)) {
        const ordS = ctx.buildProductGroupedOrder(ctx.singleItems, sf.fn, prm);
        for (const ym of ['pocket', 'bottom', 'alt']) {
          tasks.push({ ord: ordS, ym, label: `grouped-${prm}-${sf.name}-${ym}` });
        }
        if (ctx.pairedItems) {
          const ordP = ctx.buildProductGroupedOrder(ctx.pairedItems, sf.fn, prm);
          tasks.push({ ord: ordP, ym: 'pocket', label: `grouped-paired-${prm}-${sf.name}-pocket` });
          tasks.push({ ord: ordP, ym: 'bottom', label: `grouped-paired-${prm}-${sf.name}-bottom` });
        }
      }
    }
  } else {
    const ordBS = ctx.buildBigSmallOrder(ctx.singleItems);
    tasks.push({ ord: ordBS, ym: 'pocket', label: 'bigSmall-pocket' });
    tasks.push({ ord: ordBS, ym: 'alt', label: 'bigSmall-alt' });
    if (ctx.pairedItems) {
      const ordBSP = ctx.buildBigSmallOrder(ctx.pairedItems);
      tasks.push({ ord: ordBSP, ym: 'pocket', label: 'paired-bigSmall-pocket' });
    }
    for (const sf of SORT_HEURISTICS) {
      const ordS = [...ctx.singleItems].sort(sf.fn);
      for (const ym of ['pocket', 'bottom', 'top', 'alt']) {
        tasks.push({ ord: ordS, ym, label: `${sf.name}-${ym}` });
      }
      if (ctx.pairedItems) {
        const ordP = [...ctx.pairedItems].sort(sf.fn);
        for (const ym of ['pocket', 'bottom', 'alt']) {
          tasks.push({ ord: ordP, ym, label: `paired-${sf.name}-${ym}` });
        }
      }
    }
  }

  const totalSteps = tasks.length + lnsIterations;
  let stepDone = 0;
  let bestRun = null;

  const notifyIfNeeded = (improved) => {
    if (!onProgress || !bestRun) return;
    if (improved || stepDone % 5 === 0 || stepDone >= totalSteps) {
      onProgress(ctx.finalizeResult(bestRun), stepDone, totalSteps, improved);
    }
  };

  // Phase 1: Deterministic + AI-Guided Heuristics
  for (let i = 0; i < tasks.length; i++) {
    if (shouldStop()) break;
    const t = tasks[i];
    const cand = ctx.evaluateOrdering(t.ord, t.ym, step, step, bestRun ? bestRun.maxUsedX : Infinity);
    let improved = false;
    if (ctx.isBetterRun(cand, bestRun)) {
      bestRun = { ...cand, strategyLabel: t.label };
      improved = true;
    }
    stepDone++;
    notifyIfNeeded(improved);
    if (i % 2 === 1) await yieldFrame();
  }

  // Phase 2: Ruin-and-Recreate LNS + Simulated Annealing
  if (bestRun && bestRun.placements.length > 2 && !shouldStop()) {
    let cur = bestRun;
    let seed = 20261214;
    const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const searchModes = ['pocket', 'bottom', 'top', 'alt'];

    for (let it = 0; it < lnsIterations; it++) {
      if (shouldStop()) break;
      const frac = 0.2 + (it % 5) * 0.13;
      const ym = searchModes[it % 4];
      const cand = ctx.ruinAndRecreate(cur, rng, frac, ym, bestRun.maxUsedX);
      let improved = false;

      if (cand && Number.isFinite(cand.maxUsedX)) {
        if (ctx.isBetterRun(cand, bestRun)) {
          bestRun = { ...cand, strategyLabel: `lns-sa-${ym}` };
          cur = bestRun;
          improved = true;
        } else if (cand.maxUsedX <= cur.maxUsedX + Math.round(1.5 * ctx.res) && rng() < 0.35) {
          cur = cand;
        }
      }

      if (it % 16 === 15) cur = bestRun;

      stepDone++;
      notifyIfNeeded(improved);
      if (it % 3 === 2) await yieldFrame();
    }
  }

  // Phase 3: Final Full-Precision Unbundle + Shake & Squeeze + Frontier Tail-Attack Compaction
  if (bestRun) {
    const compacted = ctx.compactWinningRun(bestRun, 350);
    if (ctx.isBetterRun(compacted, bestRun)) {
      bestRun = { ...compacted, strategyLabel: `${bestRun.strategyLabel}+compact` };
    }
  }

  let finalRes = ctx.finalizeResult(bestRun);
  if (options.rectSnap !== false) {
    const rectRes = ctx.tryRectangularSnapPack();
    if (
      rectRes &&
      rectRes.placed.length >= finalRes.placed.length &&
      rectRes.markerLengthCm <= finalRes.markerLengthCm * 1.005
    ) {
      finalRes = rectRes;
    }
  }
  if (onProgress) onProgress(finalRes, totalSteps, totalSteps, true);
  return finalRes;
}
