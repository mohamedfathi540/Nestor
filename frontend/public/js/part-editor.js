import { state, saveState } from './state.js?v=20261219a';
import { showToast, renderPatternLibrary, runAndRenderNesting } from './renderer.js?v=20261219e';
import { makePartSourceKey, loadPartSource, savePartSource } from './part-sources.js?v=20261214c';

const SVG_NS = 'http://www.w3.org/2000/svg';

const editor = {
  patternId: null,
  originalPoly: null,
  originalWidthCm: 30,
  originalHeightCm: 30,
  originalOrientation: 'horizontal',
  workingWidthCm: 30,
  workingHeightCm: 30,
  workingOrientation: 'horizontal',
  workingPoly: null,
  color: '#2563eb',

  // Working image/mask buffers
  hasPhoto: false,
  photoImg: null,
  photoDataUrl: null,
  procW: 0,
  procH: 0,
  rgba: null,       // Uint8ClampedArray for photo mode
  baseMask: null,   // Uint8Array for polygon cleanup mode
  eraseMask: null,  // Uint8Array (1 = erased by user)
  keepMask: null,   // Uint8Array (1 = restored by user)
  currentMask: null,
  blobs: [],
  selectedBlobIdx: 0,

  // Tool / slider state
  brushMode: null,  // null | 'erase' | 'restore'
  isDrawing: false,
  showMask: false,
  invert: false,
  shadowFix: true,
  brushSize: 18,
  settings: {
    brightness: 172,
    saturation: 26,
    morphPasses: 3,
    smoothPasses: 3,
    minAreaPct: 0.8
  }
};

function el(id) {
  return document.getElementById(id);
}

// ---------- Morphology & Contour Geometry ----------
function morphStep(src, w, h, dilate) {
  const dst = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (dilate) {
        if (
          src[i] || src[i - 1] || src[i + 1] ||
          src[i - w] || src[i + w] ||
          src[i - w - 1] || src[i - w + 1] ||
          src[i + w - 1] || src[i + w + 1]
        ) {
          dst[i] = 1;
        }
      } else {
        if (
          src[i] && src[i - 1] && src[i + 1] &&
          src[i - w] && src[i + w] &&
          src[i - w - 1] && src[i - w + 1] &&
          src[i + w - 1] && src[i + w + 1]
        ) {
          dst[i] = 1;
        }
      }
    }
  }
  return dst;
}

function fillInteriorHoles(mask, w, h, eraseMask) {
  const total = w * h;
  const outside = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;

  const pushIfBg = (idx) => {
    if (mask[idx] === 0 && !outside[idx]) {
      outside[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) {
    pushIfBg(x);
    pushIfBg((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    pushIfBg(y * w);
    pushIfBg(y * w + (w - 1));
  }
  while (head < tail) {
    const idx = queue[head++];
    const py = Math.floor(idx / w);
    const px = idx - py * w;
    if (px > 0) pushIfBg(idx - 1);
    if (px < w - 1) pushIfBg(idx + 1);
    if (py > 0) pushIfBg(idx - w);
    if (py < h - 1) pushIfBg(idx + w);
  }
  for (let i = 0; i < total; i++) {
    if (mask[i] === 0 && !outside[i] && !(eraseMask && eraseMask[i])) {
      mask[i] = 1;
    }
  }
}

function applyMorphCleanup(mask, w, h, passes) {
  let m = mask;
  if (passes <= 0) return m;
  // Close tiny interior holes first, then open to remove thin edge spikes/background bridges
  const closePasses = Math.max(1, Math.min(2, passes));
  for (let i = 0; i < closePasses; i++) m = morphStep(m, w, h, true);
  for (let i = 0; i < closePasses; i++) m = morphStep(m, w, h, false);
  for (let i = 0; i < passes; i++) m = morphStep(m, w, h, false);
  for (let i = 0; i < passes; i++) m = morphStep(m, w, h, true);
  return m;
}

function findConnectedBlobs(mask, w, h, minPixels) {
  const visited = new Uint8Array(w * h);
  const blobs = [];
  const queue = new Int32Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const startIdx = row + x;
      if (!mask[startIdx] || visited[startIdx]) continue;

      let head = 0, tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = x, maxX = x, minY = y, maxY = y;
      const pixels = [];

      while (head < tail) {
        const idx = queue[head++];
        pixels.push(idx);
        const py = Math.floor(idx / w);
        const px = idx - py * w;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        if (px > 0) {
          const n = idx - 1;
          if (mask[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (px < w - 1) {
          const n = idx + 1;
          if (mask[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (py > 0) {
          const n = idx - w;
          if (mask[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (py < h - 1) {
          const n = idx + w;
          if (mask[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
      }

      if (pixels.length >= minPixels) {
        blobs.push({
          area: pixels.length,
          minX, maxX, minY, maxY,
          bw: maxX - minX + 1,
          bh: maxY - minY + 1,
          pixels
        });
      }
    }
  }

  blobs.sort((a, b) => b.area - a.area);
  return blobs;
}

function traceContourMoore(blob, w, h) {
  const pad = 2;
  const lw = blob.bw + pad * 2;
  const lh = blob.bh + pad * 2;
  const local = new Uint8Array(lw * lh);
  for (let i = 0; i < blob.pixels.length; i++) {
    const idx = blob.pixels[i];
    const py = Math.floor(idx / w);
    const px = idx - py * w;
    local[(py - blob.minY + pad) * lw + (px - blob.minX + pad)] = 1;
  }

  let sx = -1, sy = -1;
  outer: for (let y = 1; y < lh - 1; y++) {
    for (let x = 1; x < lw - 1; x++) {
      if (local[y * lw + x]) {
        sx = x; sy = y;
        break outer;
      }
    }
  }
  if (sx < 0) return [];

  // 8-neighbor clockwise offsets
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  let cx = sx, cy = sy;
  let backDir = 4; // came from left
  const contour = [[cx - pad + blob.minX, cy - pad + blob.minY]];
  const maxSteps = lw * lh * 4;

  for (let step = 0; step < maxSteps; step++) {
    let found = false;
    const startSearch = (backDir + 1) % 8;
    for (let k = 0; k < 8; k++) {
      const d = (startSearch + k) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx >= 0 && nx < lw && ny >= 0 && ny < lh && local[ny * lw + nx]) {
        cx = nx;
        cy = ny;
        backDir = (d + 4) % 8;
        if (cx === sx && cy === sy && contour.length > 2) return contour;
        contour.push([cx - pad + blob.minX, cy - pad + blob.minY]);
        found = true;
        break;
      }
    }
    if (!found) break;
  }
  return contour;
}

function smoothClosedContour(pts, passes) {
  if (pts.length < 6 || passes <= 0) return pts;
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const n = cur.length;
    const next = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n];
      const b = cur[i];
      const c = cur[(i + 1) % n];
      next[i] = [
        (a[0] + 2 * b[0] + c[0]) * 0.25,
        (a[1] + 2 * b[1] + c[1]) * 0.25
      ];
    }
    cur = next;
  }
  return cur;
}

function simplifyDP(pts, eps) {
  if (pts.length <= 4) return pts;
  const perpDist = (pt, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
    return Math.abs(dy * pt[0] - dx * pt[1] + b[0] * a[1] - b[1] * a[0]) / Math.sqrt(len2);
  };

  let maxD = 0, idx = 0;
  const end = pts.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpDist(pts[i], pts[0], pts[end]);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = simplifyDP(pts.slice(0, idx + 1), eps);
    const right = simplifyDP(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[end]];
}

function chaikinSmoothCurves(pts, passes = 2, cornerDeg = 42, maxVerts = 160) {
  if (!Array.isArray(pts) || pts.length < 4 || passes <= 0) return pts;
  let cur = pts.map(p => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const n = cur.length;
    if (n * 2 > maxVerts) break;
    const isCorner = new Array(n).fill(false);
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const curr = cur[i];
      const next = cur[(i + 1) % n];
      const v1x = curr[0] - prev[0], v1y = curr[1] - prev[1];
      const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-4 || l2 < 1e-4) continue;
      const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      if (Math.acos(dot) * (180 / Math.PI) >= cornerDeg) isCorner[i] = true;
    }
    const nextPts = [];
    for (let i = 0; i < n; i++) {
      const p0 = cur[i];
      const p1 = cur[(i + 1) % n];
      if (isCorner[i]) {
        nextPts.push([p0[0], p0[1]]);
        if (!isCorner[(i + 1) % n]) {
          nextPts.push([0.3 * p0[0] + 0.7 * p1[0], 0.3 * p0[1] + 0.7 * p1[1]]);
        }
      } else if (isCorner[(i + 1) % n]) {
        nextPts.push([0.7 * p0[0] + 0.3 * p1[0], 0.7 * p0[1] + 0.3 * p1[1]]);
      } else {
        nextPts.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
        nextPts.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
    }
    if (nextPts.length >= 3) cur = nextPts;
  }
  return cur;
}

function extractNormalizedPolyFromBlob(blob, w, h, smoothPasses) {
  const raw = traceContourMoore(blob, w, h);
  if (raw.length < 4) return [[0, 0], [1, 0], [1, 1], [0, 1]];

  const smoothed = smoothClosedContour(raw, Math.max(1, smoothPasses * 2));
  const perim = smoothed.reduce((acc, pt, i) => {
    const nxt = smoothed[(i + 1) % smoothed.length];
    return acc + Math.hypot(nxt[0] - pt[0], nxt[1] - pt[1]);
  }, 0);

  const eps = Math.max(0.45, 0.0008 * perim);
  const closed = smoothed.concat([smoothed[0]]);
  let simplified = simplifyDP(closed, eps);
  if (simplified.length > 3) simplified = simplified.slice(0, -1);
  if (simplified.length >= 4 && smoothPasses > 0) {
    const subdivPasses = smoothPasses >= 3 ? 2 : 1;
    simplified = chaikinSmoothCurves(simplified, subdivPasses, 42, 160);
  }
  if (simplified.length < 3) return [[0, 0], [1, 0], [1, 1], [0, 1]];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [px, py] of simplified) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  return simplified.map(([px, py]) => [
    Math.max(0, Math.min(1, Number(((px - minX) / bw).toFixed(4)))),
    Math.max(0, Math.min(1, Number(((py - minY) / bh).toFixed(4))))
  ]);
}

// ---------- Rasterize Existing Polygon into Working Mask ----------
function buildPolygonWorkingMask(poly, wCm, hCm) {
  const maxDim = 360;
  const pad = 28;
  const aspect = Math.max(0.15, Math.min(6.5, (wCm || 30) / Math.max(1, hCm || 30)));
  let drawW, drawH;
  if (aspect >= 1) {
    drawW = maxDim - pad * 2;
    drawH = Math.max(48, Math.round(drawW / aspect));
  } else {
    drawH = maxDim - pad * 2;
    drawW = Math.max(48, Math.round(drawH * aspect));
  }
  const cw = drawW + pad * 2;
  const ch = drawH + pad * 2;

  const off = document.createElement('canvas');
  off.width = cw;
  off.height = ch;
  const ctx = off.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  poly.forEach(([nx, ny], idx) => {
    const px = pad + nx * drawW;
    const py = pad + ny * drawH;
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fill();

  const imgData = ctx.getImageData(0, 0, cw, ch).data;
  const mask = new Uint8Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) {
    mask[i] = imgData[i * 4] > 127 ? 1 : 0;
  }

  editor.hasPhoto = false;
  editor.photoImg = null;
  editor.rgba = null;
  editor.procW = cw;
  editor.procH = ch;
  editor.baseMask = mask;
  editor.eraseMask = new Uint8Array(cw * ch);
  editor.keepMask = new Uint8Array(cw * ch);
}

function loadPhotoIntoEditor(img, dataUrl) {
  const maxDim = 560;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const pw = Math.max(40, Math.round(img.width * scale));
  const ph = Math.max(40, Math.round(img.height * scale));

  const off = document.createElement('canvas');
  off.width = pw;
  off.height = ph;
  const ctx = off.getContext('2d');
  ctx.drawImage(img, 0, 0, pw, ph);

  editor.hasPhoto = true;
  editor.photoImg = img;
  editor.photoDataUrl = dataUrl;
  editor.procW = pw;
  editor.procH = ph;
  editor.rgba = ctx.getImageData(0, 0, pw, ph).data;
  editor.baseMask = null;
  editor.eraseMask = new Uint8Array(pw * ph);
  editor.keepMask = new Uint8Array(pw * ph);
  editor.selectedBlobIdx = 0;
  syncModeUI();
  recomputeAndDraw();
}

function syncModeUI() {
  const badge = el('pe-mode-badge');
  const hint = el('pe-photo-hint');
  if (editor.hasPhoto) {
    badge.textContent = 'Photo Extraction Mode (All 5 Sliders Active)';
    hint.classList.add('hidden');
  } else {
    badge.textContent = 'Polygon Cleanup Mode (Spike Removal · Curve Smooth · Erase Brush)';
    hint.classList.remove('hidden');
  }
}

function syncSliderUI() {
  el('pe-brightness').value = String(editor.settings.brightness);
  el('pe-brightness-val').textContent = String(editor.settings.brightness);
  el('pe-saturation').value = String(editor.settings.saturation);
  el('pe-saturation-val').textContent = String(editor.settings.saturation);
  el('pe-morph').value = String(editor.settings.morphPasses);
  el('pe-morph-val').textContent = String(editor.settings.morphPasses);
  el('pe-smooth').value = String(editor.settings.smoothPasses);
  el('pe-smooth-val').textContent = String(editor.settings.smoothPasses);
  const minSliderVal = Math.max(1, Math.min(100, Math.round(editor.settings.minAreaPct * 10)));
  el('pe-min-area').value = String(minSliderVal);
  el('pe-min-area-val').textContent = `${(minSliderVal / 10).toFixed(1)}%`;
  el('pe-invert').checked = editor.invert;
  if (el('pe-shadow-fix')) el('pe-shadow-fix').checked = editor.shadowFix;
}

function recomputeAndDraw() {
  const w = editor.procW;
  const h = editor.procH;
  if (!w || !h) return;

  const totalPx = w * h;
  const rawMask = new Uint8Array(totalPx);

  if (editor.hasPhoto && editor.rgba) {
    const d = editor.rgba;
    const minVal = editor.settings.brightness;
    const maxSat = editor.settings.saturation;

    const lumaArr = new Float32Array(totalPx);
    const satArr = new Float32Array(totalPx);
    for (let i = 0; i < totalPx; i++) {
      const o = i * 4;
      if (d[o + 3] < 20) {
        lumaArr[i] = -1;
        satArr[i] = 100;
        continue;
      }
      const r = d[o], g = d[o + 1], b = d[o + 2];
      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      satArr[i] = maxC === 0 ? 0 : ((maxC - minC) / maxC) * 100;
      lumaArr[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const isPart = editor.invert
        ? (lumaArr[i] <= (255 - minVal + 80) && satArr[i] <= maxSat + 25)
        : (lumaArr[i] >= minVal && satArr[i] <= maxSat);
      if (isPart) rawMask[i] = 1;
    }

    if (editor.shadowFix && !editor.invert) {
      const weakFloor = Math.max(40, minVal - 14);
      const weakSatMax = Math.min(maxSat, 15);
      const queue = new Int32Array(totalPx);
      let head = 0, tail = 0;
      for (let i = 0; i < totalPx; i++) {
        if (rawMask[i]) queue[tail++] = i;
      }
      while (head < tail) {
        const idx = queue[head++];
        const curL = lumaArr[idx];
        const py = Math.floor(idx / w);
        const px = idx - py * w;
        if (px > 0) {
          const n = idx - 1;
          if (!rawMask[n] && lumaArr[n] >= weakFloor && satArr[n] <= weakSatMax && Math.abs(lumaArr[n] - curL) <= 8) {
            rawMask[n] = 1; queue[tail++] = n;
          }
        }
        if (px < w - 1) {
          const n = idx + 1;
          if (!rawMask[n] && lumaArr[n] >= weakFloor && satArr[n] <= weakSatMax && Math.abs(lumaArr[n] - curL) <= 8) {
            rawMask[n] = 1; queue[tail++] = n;
          }
        }
        if (py > 0) {
          const n = idx - w;
          if (!rawMask[n] && lumaArr[n] >= weakFloor && satArr[n] <= weakSatMax && Math.abs(lumaArr[n] - curL) <= 8) {
            rawMask[n] = 1; queue[tail++] = n;
          }
        }
        if (py < h - 1) {
          const n = idx + w;
          if (!rawMask[n] && lumaArr[n] >= weakFloor && satArr[n] <= weakSatMax && Math.abs(lumaArr[n] - curL) <= 8) {
            rawMask[n] = 1; queue[tail++] = n;
          }
        }
      }
    }
  } else if (editor.baseMask) {
    for (let i = 0; i < totalPx; i++) {
      if (editor.baseMask[i]) rawMask[i] = 1;
    }
  }

  for (let i = 0; i < totalPx; i++) {
    if (editor.keepMask && editor.keepMask[i]) rawMask[i] = 1;
    if (editor.eraseMask && editor.eraseMask[i]) rawMask[i] = 0;
  }

  fillInteriorHoles(rawMask, w, h, editor.eraseMask);

  const cleaned = applyMorphCleanup(rawMask, w, h, editor.settings.morphPasses);
  for (let i = 0; i < totalPx; i++) {
    if (editor.keepMask && editor.keepMask[i]) cleaned[i] = 1;
    if (editor.eraseMask && editor.eraseMask[i]) cleaned[i] = 0;
  }
  editor.currentMask = cleaned;

  const minPixels = Math.max(25, Math.round(totalPx * (editor.settings.minAreaPct / 100)));
  const blobs = findConnectedBlobs(cleaned, w, h, minPixels);
  editor.blobs = blobs;
  if (editor.selectedBlobIdx >= blobs.length) editor.selectedBlobIdx = 0;

  if (blobs.length > 0) {
    const activeBlob = blobs[editor.selectedBlobIdx];
    editor.workingPoly = extractNormalizedPolyFromBlob(activeBlob, w, h, editor.settings.smoothPasses);
  } else {
    editor.workingPoly = editor.originalPoly ? structuredClone(editor.originalPoly) : [[0, 0], [1, 0], [1, 1], [0, 1]];
  }

  drawEditorCanvas();
  renderCleanPreviewSvg();
}

function drawEditorCanvas() {
  const canvas = el('pe-canvas');
  const w = editor.procW;
  const h = editor.procH;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, w, h);

  if (editor.hasPhoto && editor.photoImg) {
    ctx.drawImage(editor.photoImg, 0, 0, w, h);
  } else {
    const isDark = document.documentElement.classList.contains('dark');
    ctx.fillStyle = isDark ? '#0f172a' : '#f8fafc';
    ctx.fillRect(0, 0, w, h);
  }

  if (editor.showMask || !editor.hasPhoto || editor.brushMode) {
    const overlay = ctx.createImageData(w, h);
    const od = overlay.data;
    const m = editor.currentMask;
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (editor.eraseMask && editor.eraseMask[i]) {
        od[o] = 244; od[o + 1] = 63; od[o + 2] = 94;
        od[o + 3] = 115;
      } else if (editor.keepMask && editor.keepMask[i]) {
        od[o] = 16; od[o + 1] = 185; od[o + 2] = 129;
        od[o + 3] = 115;
      } else if (m && m[i]) {
        od[o] = 37; od[o + 1] = 99; od[o + 2] = 235;
        od[o + 3] = editor.showMask ? 165 : 70;
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(overlay, 0, 0);
    ctx.drawImage(tmp, 0, 0);
  }

  // Draw detected blobs bounding boxes + selected smooth contour
  editor.blobs.forEach((b, idx) => {
    const isSel = idx === editor.selectedBlobIdx;
    ctx.strokeStyle = isSel ? '#2563eb' : '#94a3b8';
    ctx.lineWidth = isSel ? 2.2 : 1.2;
    ctx.setLineDash(isSel ? [] : [4, 4]);
    ctx.strokeRect(b.minX, b.minY, b.bw, b.bh);
    ctx.setLineDash([]);

    if (isSel && editor.workingPoly && editor.workingPoly.length >= 3) {
      ctx.beginPath();
      editor.workingPoly.forEach(([nx, ny], i) => {
        const px = b.minX + nx * b.bw;
        const py = b.minY + ny * b.bh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.22)';
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }
  });

  el('pe-stats').textContent = `${editor.blobs.length} piece${editor.blobs.length === 1 ? '' : 's'} · ${editor.workingPoly ? editor.workingPoly.length : 0} pts`;
}

function renderCleanPreviewSvg() {
  const svg = el('pe-preview-svg');
  const svgW = 180, svgH = 140, pad = 12;
  const maxW = svgW - pad * 2, maxH = svgH - pad * 2;
  const wCm = Math.max(0.5, Number(editor.workingWidthCm) || 1);
  const hCm = Math.max(0.5, Number(editor.workingHeightCm) || 1);
  const poly = editor.workingPoly && editor.workingPoly.length >= 3 ? editor.workingPoly : [[0, 0], [1, 0], [1, 1], [0, 1]];

  const scale = Math.min(maxW / wCm, maxH / hCm);
  const boxW = Math.max(12, wCm * scale);
  const boxH = Math.max(12, hCm * scale);
  const ox = (svgW - boxW) / 2;
  const oy = (svgH - boxH) / 2;

  const d = poly.map(([nx, ny], i) =>
    `${i === 0 ? 'M' : 'L'} ${(ox + nx * boxW).toFixed(1)} ${(oy + ny * boxH).toFixed(1)}`
  ).join(' ') + ' Z';

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', editor.color);
  path.setAttribute('fill-opacity', '0.25');
  path.setAttribute('stroke', editor.color);
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linejoin', 'round');
  svg.replaceChildren(path);

  el('pe-dims-label').textContent = `${editor.workingWidthCm} × ${editor.workingHeightCm} cm · ${editor.workingOrientation}`;
}

function applyBrushAt(clientX, clientY) {
  const canvas = el('pe-canvas');
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height || !editor.brushMode) return;
  const cx = ((clientX - rect.left) / rect.width) * editor.procW;
  const cy = ((clientY - rect.top) / rect.height) * editor.procH;
  const r = Math.max(3, Math.round((editor.brushSize / rect.width) * editor.procW * 0.6));
  const r2 = r * r;
  const w = editor.procW;
  const h = editor.procH;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const isRestore = editor.brushMode === 'restore';

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const idx = row + x;
        if (isRestore) {
          editor.keepMask[idx] = 1;
          editor.eraseMask[idx] = 0;
        } else {
          editor.eraseMask[idx] = 1;
          editor.keepMask[idx] = 0;
        }
      }
    }
  }
  recomputeAndDraw();
}

function setEditorBrushMode(mode) {
  editor.brushMode = editor.brushMode === mode ? null : mode;
  const isErase = editor.brushMode === 'erase';
  const isRestore = editor.brushMode === 'restore';
  el('pe-erase-bar').classList.toggle('hidden', !editor.brushMode);
  el('pe-btn-erase').classList.toggle('bg-rose-600', isErase);
  el('pe-btn-erase').classList.toggle('text-white', isErase);
  el('pe-btn-restore')?.classList.toggle('bg-emerald-600', isRestore);
  el('pe-btn-restore')?.classList.toggle('text-white', isRestore);
  const hint = el('pe-brush-hint');
  if (hint) {
    hint.textContent = isRestore
      ? 'Drag over shadowed or cut-off areas to paint them back into the part'
      : 'Drag on the preview canvas to erase background artifacts or protruding spikes';
  }
  drawEditorCanvas();
}

function closePartEditor() {
  editor.patternId = null;
  editor.isDrawing = false;
  el('part-editor-modal').classList.add('hidden');
}

export async function openPartEditor(patternId) {
  const p = state.patterns.find(x => x.id === patternId);
  if (!p) return;

  editor.patternId = p.id;
  editor.originalPoly = structuredClone(p.poly || [[0, 0], [1, 0], [1, 1], [0, 1]]);
  editor.workingPoly = structuredClone(editor.originalPoly);
  editor.originalWidthCm = p.widthCm;
  editor.originalHeightCm = p.heightCm;
  editor.originalOrientation = p.orientation || 'horizontal';
  editor.workingWidthCm = p.widthCm;
  editor.workingHeightCm = p.heightCm;
  editor.workingOrientation = p.orientation || 'horizontal';
  editor.color = p.color || '#2563eb';
  editor.brushMode = null;
  editor.showMask = false;
  editor.invert = false;
  editor.shadowFix = true;
  editor.selectedBlobIdx = 0;
  editor.settings = {
    brightness: 172,
    saturation: 26,
    morphPasses: 0,
    smoothPasses: 0,
    minAreaPct: 0.8
  };

  el('pe-title').textContent = `Edit Shape: ${p.name} (${p.product})`;
  el('pe-erase-bar').classList.add('hidden');
  el('pe-btn-erase').classList.remove('bg-rose-600', 'text-white');
  el('pe-btn-restore')?.classList.remove('bg-emerald-600', 'text-white');
  el('pe-btn-mask').classList.remove('bg-blue-600', 'text-white');

  // Check if a saved original source crop exists in IndexedDB (from PatternCut Studio or Digitizer)
  const savedSrc = await loadPartSource(makePartSourceKey(p.product, p.id));
  if (savedSrc && savedSrc.dataUrl) {
    if (savedSrc.settings) {
      editor.settings = {
        brightness: Number(savedSrc.settings.brightness ?? 172),
        saturation: Number(savedSrc.settings.saturation ?? 26),
        morphPasses: Number(savedSrc.settings.morphPasses ?? 3),
        smoothPasses: Number(savedSrc.settings.smoothPasses ?? 3),
        minAreaPct: Number(savedSrc.settings.minAreaPct ?? 0.8)
      };
    }
    syncSliderUI();
    el('part-editor-modal').classList.remove('hidden');
    window.lucide?.createIcons();

    const img = new Image();
    img.onload = () => loadPhotoIntoEditor(img, savedSrc.dataUrl);
    img.onerror = () => {
      buildPolygonWorkingMask(editor.originalPoly, editor.workingWidthCm, editor.workingHeightCm);
      syncModeUI();
      recomputeAndDraw();
    };
    img.src = savedSrc.dataUrl;
  } else {
    syncSliderUI();
    buildPolygonWorkingMask(editor.originalPoly, editor.workingWidthCm, editor.workingHeightCm);
    syncModeUI();
    recomputeAndDraw();
    el('part-editor-modal').classList.remove('hidden');
    window.lucide?.createIcons();
  }
}

export function bindPartEditorEvents() {
  el('btn-close-part-editor')?.addEventListener('click', closePartEditor);
  el('btn-cancel-part-editor')?.addEventListener('click', closePartEditor);

  el('pe-photo-input')?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const dataUrl = ev.target.result;
      const img = new Image();
      img.onload = () => {
        editor.settings.morphPasses = Math.max(editor.settings.morphPasses, 2);
        editor.settings.smoothPasses = Math.max(editor.settings.smoothPasses, 2);
        syncSliderUI();
        loadPhotoIntoEditor(img, dataUrl);
        showToast('Photo loaded — adjust any of the 5 sliders or erase noise');
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  el('pe-brightness')?.addEventListener('input', e => {
    editor.settings.brightness = parseInt(e.target.value, 10);
    el('pe-brightness-val').textContent = String(editor.settings.brightness);
    recomputeAndDraw();
  });
  el('pe-saturation')?.addEventListener('input', e => {
    editor.settings.saturation = parseInt(e.target.value, 10);
    el('pe-saturation-val').textContent = String(editor.settings.saturation);
    recomputeAndDraw();
  });
  el('pe-morph')?.addEventListener('input', e => {
    editor.settings.morphPasses = parseInt(e.target.value, 10);
    el('pe-morph-val').textContent = String(editor.settings.morphPasses);
    recomputeAndDraw();
  });
  el('pe-smooth')?.addEventListener('input', e => {
    editor.settings.smoothPasses = parseInt(e.target.value, 10);
    el('pe-smooth-val').textContent = String(editor.settings.smoothPasses);
    recomputeAndDraw();
  });
  el('pe-min-area')?.addEventListener('input', e => {
    const v = parseInt(e.target.value, 10);
    editor.settings.minAreaPct = v / 10;
    el('pe-min-area-val').textContent = `${editor.settings.minAreaPct.toFixed(1)}%`;
    recomputeAndDraw();
  });
  el('pe-invert')?.addEventListener('change', e => {
    editor.invert = e.target.checked;
    recomputeAndDraw();
  });
  el('pe-shadow-fix')?.addEventListener('change', e => {
    editor.shadowFix = e.target.checked;
    recomputeAndDraw();
  });

  el('pe-btn-erase')?.addEventListener('click', () => setEditorBrushMode('erase'));
  el('pe-btn-restore')?.addEventListener('click', () => setEditorBrushMode('restore'));

  el('pe-brush-size')?.addEventListener('input', e => {
    editor.brushSize = parseInt(e.target.value, 10);
    el('pe-brush-val').textContent = `${editor.brushSize}px`;
  });

  el('pe-btn-undo-erase')?.addEventListener('click', () => {
    if (editor.eraseMask) editor.eraseMask.fill(0);
    if (editor.keepMask) editor.keepMask.fill(0);
    recomputeAndDraw();
    showToast('Cleared brush strokes');
  });

  el('pe-btn-mask')?.addEventListener('click', () => {
    editor.showMask = !editor.showMask;
    el('pe-btn-mask').classList.toggle('bg-blue-600', editor.showMask);
    el('pe-btn-mask').classList.toggle('text-white', editor.showMask);
    drawEditorCanvas();
  });

  el('pe-btn-rotate')?.addEventListener('click', () => {
    // Rotate working polygon & swap dimensions
    const rotated = (editor.workingPoly || editor.originalPoly).map(([nx, ny]) => [
      Math.max(0, Math.min(1, Number((1 - ny).toFixed(4)))),
      Math.max(0, Math.min(1, Number(nx.toFixed(4))))
    ]);
    const tmp = editor.workingWidthCm;
    editor.workingWidthCm = editor.workingHeightCm;
    editor.workingHeightCm = tmp;
    editor.workingOrientation = editor.workingOrientation === 'vertical' ? 'horizontal' : 'vertical';
    editor.workingPoly = rotated;

    if (editor.hasPhoto && editor.photoImg) {
      // Rotate source photo canvas 90° clockwise too
      const rc = document.createElement('canvas');
      rc.width = editor.photoImg.height;
      rc.height = editor.photoImg.width;
      const rctx = rc.getContext('2d');
      rctx.translate(rc.width / 2, rc.height / 2);
      rctx.rotate(Math.PI / 2);
      rctx.drawImage(editor.photoImg, -editor.photoImg.width / 2, -editor.photoImg.height / 2);
      const dataUrl = rc.toDataURL('image/jpeg', 0.9);
      const nextImg = new Image();
      nextImg.onload = () => loadPhotoIntoEditor(nextImg, dataUrl);
      nextImg.src = dataUrl;
    } else {
      buildPolygonWorkingMask(rotated, editor.workingWidthCm, editor.workingHeightCm);
      editor.settings.morphPasses = 0;
      editor.settings.smoothPasses = 0;
      syncSliderUI();
      recomputeAndDraw();
    }
  });

  el('pe-btn-reset')?.addEventListener('click', () => {
    editor.workingWidthCm = editor.originalWidthCm;
    editor.workingHeightCm = editor.originalHeightCm;
    editor.workingOrientation = editor.originalOrientation;
    editor.workingPoly = structuredClone(editor.originalPoly);
    editor.invert = false;
    editor.shadowFix = true;
    if (editor.eraseMask) editor.eraseMask.fill(0);
    if (editor.keepMask) editor.keepMask.fill(0);
    if (editor.hasPhoto) {
      editor.settings = { brightness: 172, saturation: 26, morphPasses: 3, smoothPasses: 3, minAreaPct: 0.8 };
    } else {
      editor.settings = { brightness: 172, saturation: 26, morphPasses: 0, smoothPasses: 0, minAreaPct: 0.8 };
      buildPolygonWorkingMask(editor.originalPoly, editor.workingWidthCm, editor.workingHeightCm);
    }
    syncSliderUI();
    recomputeAndDraw();
    showToast('Reset part shape to saved state');
  });

  // Canvas pointer events (erase/restore brush OR click blob to select)
  const canvas = el('pe-canvas');
  canvas?.addEventListener('pointerdown', ev => {
    if (editor.brushMode) {
      editor.isDrawing = true;
      canvas.setPointerCapture?.(ev.pointerId);
      applyBrushAt(ev.clientX, ev.clientY);
      return;
    }
    // Click to select among detected pieces
    if (editor.blobs.length > 1) {
      const rect = canvas.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / rect.width) * editor.procW;
      const py = ((ev.clientY - rect.top) / rect.height) * editor.procH;
      const hitIdx = editor.blobs.findIndex(b => px >= b.minX && px <= b.maxX && py >= b.minY && py <= b.maxY);
      if (hitIdx >= 0 && hitIdx !== editor.selectedBlobIdx) {
        editor.selectedBlobIdx = hitIdx;
        editor.workingPoly = extractNormalizedPolyFromBlob(
          editor.blobs[hitIdx], editor.procW, editor.procH, editor.settings.smoothPasses
        );
        drawEditorCanvas();
        renderCleanPreviewSvg();
      }
    }
  });
  canvas?.addEventListener('pointermove', ev => {
    if (editor.brushMode && editor.isDrawing) {
      applyBrushAt(ev.clientX, ev.clientY);
    }
  });
  window.addEventListener('pointerup', () => {
    editor.isDrawing = false;
  });

  el('btn-save-part-editor')?.addEventListener('click', async () => {
    const p = state.patterns.find(x => x.id === editor.patternId);
    if (!p) return closePartEditor();

    if (Array.isArray(editor.workingPoly) && editor.workingPoly.length >= 3) {
      p.poly = structuredClone(editor.workingPoly);
    }
    p.widthCm = editor.workingWidthCm;
    p.heightCm = editor.workingHeightCm;
    p.orientation = editor.workingOrientation;

    if (editor.hasPhoto && editor.photoDataUrl) {
      await savePartSource(makePartSourceKey(p.product, p.id), {
        dataUrl: editor.photoDataUrl,
        settings: { ...editor.settings }
      });
    }

    saveState();
    renderPatternLibrary();
    runAndRenderNesting();
    closePartEditor();
    showToast(`Updated shape for "${p.name}"`);
  });
}
