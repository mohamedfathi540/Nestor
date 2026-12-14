import { state, getOrderItem, calcItemLayers } from './state.js?v=20261214d';

export function polygonAreaNorm(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function getRotatedDims(w, h, angleDeg) {
  const swap = angleDeg === 90 || angleDeg === 270;
  return { w: swap ? h : w, h: swap ? w : h };
}

export function transformPoly(poly, w, h, angleDeg) {
  const { w: effW, h: effH } = getRotatedDims(w, h, angleDeg);
  if (angleDeg === 90) {
    return poly.map(([nx, ny]) => [(1 - ny) * effW, nx * effH]);
  }
  if (angleDeg === 180) {
    return poly.map(([nx, ny]) => [(1 - nx) * effW, (1 - ny) * effH]);
  }
  if (angleDeg === 270) {
    return poly.map(([nx, ny]) => [ny * effW, (1 - nx) * effH]);
  }
  return poly.map(([nx, ny]) => [nx * effW, ny * effH]);
}

function buildMaskSpans(poly, wCm, hCm, angleDeg, spacingCm, res, truePoly) {
  const { w: effW, h: effH } = getRotatedDims(wCm, hCm, angleDeg);
  const pad = Math.max(0, spacingCm);
  const pw = Math.max(1, Math.ceil((effW + pad) * res));
  const ph = Math.max(1, Math.ceil((effH + pad) * res));
  if (!truePoly) {
    const spans = [];
    for (let y = 0; y < ph; y++) spans.push([y, 0, pw - 1]);
    return { pw, ph, spans };
  }
  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const ctx = c.getContext('2d');
  const offset = (pad * res) / 2;
  const pts = transformPoly(poly, wCm * res, hCm * res, angleDeg);
  ctx.fillStyle = '#000';
  ctx.strokeStyle = '#000';
  ctx.lineWidth = Math.max(1, pad * res);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + offset, y + offset) : ctx.lineTo(x + offset, y + offset)));
  ctx.closePath();
  ctx.fill();
  if (pad > 0) ctx.stroke();

  const imgData = ctx.getImageData(0, 0, pw, ph).data;
  const spans = [];
  for (let y = 0; y < ph; y++) {
    let inRun = false;
    let runStart = 0;
    const rowOff = y * pw;
    for (let x = 0; x < pw; x++) {
      const filled = imgData[(rowOff + x) * 4 + 3] > 20;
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
  return { pw, ph, spans };
}

/**
 * Compile horizontal spans into 32 pre-shifted Uint32 bitset masks (bit offsets 0..31).
 */
function compileBitMask(v) {
  const pw = v.pw;
  const ph = v.ph;
  const shifts = new Array(32);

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

    const dyArr = [];
    const wArr = [];
    const mArr = [];
    for (let y = 0; y < ph; y++) {
      const base = y * wordsPerRow;
      for (let w = 0; w < wordsPerRow; w++) {
        const val = words[base + w];
        if (val !== 0) {
          dyArr.push(y);
          wArr.push(w);
          mArr.push(val);
        }
      }
    }
    shifts[s] = {
      count: dyArr.length,
      dy: new Int32Array(dyArr),
      wOff: new Int32Array(wArr),
      bits: new Uint32Array(mArr)
    };
  }
  return { ...v, shifts };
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

function pairCollides(g0, pw, ph, spans180, dx, dy) {
  for (let s = 0; s < spans180.length; s++) {
    const y = spans180[s][0] + dy;
    if (y < 0 || y >= ph) continue;
    const x0 = Math.max(0, spans180[s][1] + dx);
    const x1 = Math.min(pw - 1, spans180[s][2] + dx);
    if (x0 > x1) continue;
    const row = y * pw;
    for (let x = x0; x <= x1; x++) {
      if (g0[row + x]) return true;
    }
  }
  return false;
}

function buildMatedOppositePairs(v0, v180, gridH) {
  const pw = v0.pw;
  const ph = v0.ph;
  const g0 = spansToGrid(v0);
  const singleArea = pw * ph;

  const step = (pw * ph > 18000) ? 3 : 2;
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
      const betterCompactW = uw <= Math.ceil(pw * 1.15) && (!bestCompactW || area < bestCompactW.area);
      if (!betterOverall && !betterCompactW) continue;

      if (pairCollides(g0, pw, ph, v180.spans, dx, dy)) continue;

      const cand = { dx, dy, minX, minY, uw, uh, area };
      if (betterOverall) bestOverall = cand;
      if (betterCompactW) bestCompactW = cand;
    }
  }

  const refine = (cand) => {
    if (!cand) return null;
    let best = cand;
    for (let ddy = -step + 1; ddy <= step - 1; ddy++) {
      for (let ddx = -step + 1; ddx <= step - 1; ddx++) {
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
        if (!pairCollides(g0, pw, ph, v180.spans, dx, dy)) {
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
    for (let s = 0; s < v0.spans.length; s++) {
      const [y, x0, x1] = v0.spans[s];
      const row = (y + oy0) * cand.uw;
      for (let x = x0; x <= x1; x++) union[row + x + ox0] = 1;
    }
    for (let s = 0; s < v180.spans.length; s++) {
      const [y, x0, x1] = v180.spans[s];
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
      spans,
      ratio: cand.area / (2 * singleArea),
      children: [
        { ox: ox0, oy: oy0, angle: 0 },
        { ox: ox1, oy: oy1, angle: 180 }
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
  const allow90Global = typeof options.allow90Global === 'boolean' ? options.allow90Global : Boolean(state.allow90Global);
  const groupByProduct = typeof options.groupByProduct === 'boolean' ? options.groupByProduct : (state.groupByProduct !== false);
  const largePartsAtEdges = typeof options.largePartsAtEdges === 'boolean' ? options.largePartsAtEdges : Boolean(state.largePartsAtEdges);
  const usableW = Math.max(10, rollWidthCm - 2 * selvageCm);
  const res = 2; // 0.5 cm grid precision
  const gridH = Math.floor(usableW * res);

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

  const instances = [];
  for (const p of matchingPatterns) {
    const ord = getOrderItem(p.product);
    if (!ord) continue;
    const c = calcItemLayers(ord);
    if (c.layers <= 0 || !fitsRoll(p)) continue;
    const pcsPerLayer = c.setsPerLayer * p.qtyPerUnit;
    const area = p.widthCm * p.heightCm * polygonAreaNorm(p.poly);
    for (let i = 0; i < pcsPerLayer; i++) {
      instances.push({ pattern: p, area, idx: i });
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

  const maskCache = new Map();
  const pairCache = new Map();
  for (const p of matchingPatterns) {
    const canFlip180 = Boolean(p.pairOpposite || (allow180Global && p.allow180));
    const angles = allow90Global
      ? (canFlip180 ? [0, 180, 90, 270] : [0, 90])
      : (canFlip180 ? [0, 180] : [0]);

    const rawVariants = angles.map(ang => ({
      angle: ang,
      ...buildMaskSpans(p.poly, p.widthCm, p.heightCm, ang, spacingCm, res, truePoly)
    }));
    maskCache.set(p.id, rawVariants.map(compileBitMask));

    if (truePoly && canFlip180 && rawVariants.length >= 2) {
      const v0 = rawVariants.find(v => v.angle === 0);
      const v180 = rawVariants.find(v => v.angle === 180);
      if (v0 && v180) {
        const pairs = buildMatedOppositePairs(v0, v180, gridH)
          .filter(pv => p.pairOpposite || pv.ratio < 0.94);
        if (pairs.length > 0) pairCache.set(p.id, pairs);
      }
    }
  }

  const singleItems = instances.map(inst => ({
    isPair: false,
    pattern: inst.pattern,
    area: inst.area,
    variants: maskCache.get(inst.pattern.id),
    sortH: inst.pattern.heightCm,
    sortW: inst.pattern.widthCm,
    bboxArea: inst.pattern.widthCm * inst.pattern.heightCm
  }));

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
          items.push({
            isPair: true,
            pattern: list[i].pattern,
            area: list[i].area * 2,
            singleArea: list[i].area,
            variants: pairs,
            sortH: pairs[0].ph / res,
            sortW: pairs[0].pw / res,
            bboxArea: (pairs[0].pw * pairs[0].ph) / (res * res)
          });
          i += 2;
        }
        if (i < list.length) {
          items.push({
            isPair: false,
            pattern: list[i].pattern,
            area: list[i].area,
            variants: maskCache.get(pid),
            sortH: list[i].pattern.heightCm,
            sortW: list[i].pattern.widthCm,
            bboxArea: list[i].pattern.widthCm * list[i].pattern.heightCm
          });
        }
      } else {
        for (const inst of list) {
          items.push({
            isPair: false,
            pattern: inst.pattern,
            area: inst.area,
            variants: maskCache.get(pid),
            sortH: inst.pattern.heightCm,
            sortW: inst.pattern.widthCm,
            bboxArea: inst.pattern.widthCm * inst.pattern.heightCm
          });
        }
      }
    }
    return items;
  }

  const pairedItems = pairCache.size > 0 ? buildPairedItems() : null;
  const distinctProducts = new Set(instances.map(it => it.pattern.product));
  const useProductGrouping = Boolean(groupByProduct && distinctProducts.size > 1);

  // Compute area threshold separating large main panels (placed along top/bottom roll edges) from smaller interior parts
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
    // Prioritize shortest roll length, while strongly preferring tight same-product clusters within 1 cm (2 grid units)
    if (cand.maxUsedX < best.maxUsedX - 2) return true;
    if (cand.maxUsedX > best.maxUsedX + 2) return false;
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

  const totalWidthEst = instances.reduce(
    (s, it) => s + (allow90Global ? Math.max(it.pattern.widthCm, it.pattern.heightCm) : it.pattern.widthCm) + spacingCm,
    0
  );
  const maxGridW = Math.max(400, Math.ceil(totalWidthEst * res) + 260);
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

  function placeSingleItem(item, maxUsedX, yMode, bestKnownMaxX, xStep, yStep, idx, prodStats = null) {
    const variants = item.variants;
    let bestSpot = null;
    const topDown = yMode === 'top' || (yMode === 'alt' && (idx & 1) === 1);
    const prodAnchor = (useProductGrouping && prodStats) ? prodStats.get(item.pattern.product) : null;
    const isLargeEdgePart = Boolean(largePartsAtEdges && largeAreaThreshold > 0 && item.area >= largeAreaThreshold);

    const considerSpot = (fx, fy, v, maxGy, tiePref) => {
      const rightX = fx + v.pw;
      const newMaxX = maxUsedX > rightX ? maxUsedX : rightX;
      const edgeDist = Math.min(fy, maxGy - fy);
      const centerDist = Math.abs(fy - maxGy * 0.5);
      if (prodAnchor || largePartsAtEdges) {
        let score = newMaxX * 2.2 + rightX * 0.15;
        if (prodAnchor) {
          const cx = fx + v.pw * 0.5;
          const cy = fy + v.ph * 0.5;
          const dist = Math.abs(cx - prodAnchor.avgX) + 0.45 * Math.abs(cy - prodAnchor.avgY);
          score += dist * 0.42;
        }
        if (largePartsAtEdges) {
          // Large parts strongly hug top/bottom roll edges; smaller parts gently prefer the center channel
          score += isLargeEdgePart ? (edgeDist * 1.9) : (centerDist * 0.18);
        }
        if (!bestSpot || score < bestSpot.score) {
          bestSpot = { fx, fy, rightX, score, variant: v };
        }
        return;
      }
      const bestMaxX = bestSpot ? (maxUsedX > bestSpot.rightX ? maxUsedX : bestSpot.rightX) : Infinity;
      if (
        !bestSpot ||
        newMaxX < bestMaxX ||
        (newMaxX === bestMaxX && rightX < bestSpot.rightX) ||
        (newMaxX === bestMaxX && rightX === bestSpot.rightX && tiePref < bestSpot.tiePref)
      ) {
        bestSpot = { fx, fy, rightX, tiePref, variant: v };
      }
    };

    const scanWindow = (v, startX, endX, maxGy) => {
      if (yMode === 'bestY' || prodAnchor || isLargeEdgePart) {
        let foundAtX = false;
        for (let gx = startX; gx <= endX && !foundAtX; gx += xStep) {
          if (!prodAnchor && !isLargeEdgePart && bestSpot && gx + v.pw > bestSpot.rightX + xStep) break;
          for (let gy = 0; gy <= maxGy; gy += yStep) {
            if (!collides(v, gx, gy)) {
              let fx = gx;
              const minSlideX = prodAnchor ? Math.max(0, startX) : 0;
              while (fx > minSlideX && !collides(v, fx - 1, gy)) fx--;
              let fy = gy;
              if (isLargeEdgePart) {
                // Slide large parts flush against whichever roll edge (top or bottom) is closer
                if (fy <= maxGy - fy) {
                  while (fy > 0 && !collides(v, fx, fy - 1)) fy--;
                } else {
                  while (fy < maxGy && !collides(v, fx, fy + 1)) fy++;
                }
              } else if (!topDown) {
                while (fy > 0 && !collides(v, fx, fy - 1)) fy--;
              } else {
                while (fy < maxGy && !collides(v, fx, fy + 1)) fy++;
              }
              const edgeDist = Math.min(fy, maxGy - fy);
              considerSpot(fx, fy, v, maxGy, edgeDist);
              foundAtX = true;
            }
          }
        }
        return foundAtX;
      }

      for (let gx = startX; gx <= endX; gx += xStep) {
        if (bestSpot && gx + v.pw > bestSpot.rightX + xStep) break;
        if (!topDown) {
          for (let gy = 0; gy <= maxGy; gy += yStep) {
            if (!collides(v, gx, gy)) {
              let fx = gx;
              let fy = gy;
              while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
              while (fy > 0 && !collides(v, fx, fy - 1)) fy--;
              while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
              considerSpot(fx, fy, v, maxGy, fy);
              return true;
            }
          }
        } else {
          for (let gy = maxGy; gy >= 0; gy -= yStep) {
            if (!collides(v, gx, gy)) {
              let fx = gx;
              let fy = gy;
              while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
              while (fy < maxGy && !collides(v, fx, fy + 1)) fy++;
              while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
              considerSpot(fx, fy, v, maxGy, maxGy - fy);
              return true;
            }
          }
        }
      }
      return false;
    };

    for (let vi = 0; vi < variants.length; vi++) {
      const v = variants[vi];
      if (v.ph > gridH) continue;
      const maxGy = gridH - v.ph;
      const limitX = Math.min(maxGridW - v.pw - 1, Math.min(maxUsedX + v.pw + 4, bestKnownMaxX + xStep));

      if (prodAnchor) {
        // First search in and immediately adjacent to this product's active X-zone (allowing 12 cm boundary interlock)
        const localStart = Math.max(0, Math.floor(prodAnchor.minX - 24));
        scanWindow(v, localStart, limitX, maxGy);
        // Only check earlier columns if local placement would extend maxUsedX or failed to fit
        if (localStart > 0 && (!bestSpot || bestSpot.rightX > maxUsedX)) {
          scanWindow(v, 0, Math.min(localStart - 1, limitX), maxGy);
        }
      } else {
        scanWindow(v, 0, limitX, maxGy);
      }
    }
    return bestSpot;
  }

  function evaluateOrdering(ordered, yMode, xStep = 2, yStep = 2, bestKnownMaxX = Infinity) {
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
        if (maxUsedX > bestKnownMaxX + (useProductGrouping ? 4 : 2)) {
          return { maxUsedX: Infinity, productSpread: Infinity, placements, ordered, yMode };
        }
      }
    }
    return { maxUsedX, productSpread: computeProductSpread(placements), placements, ordered, yMode };
  }

  /**
   * Ruin-and-Recreate Large Neighborhood Search (LNS) step — the core industrial technique
   * used by AccuMark AccuNest & NestFab: keep dense left section stamped, unstamp rightmost
   * tail + 1-2 middle pieces, and re-insert them in a new order/direction.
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
    if (kept.length > 2 && rng() < 0.55) {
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
      // Keep ruined pieces grouped by product cluster so same-product parts stay close together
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
    } else if (modeRoll < 0.4) {
      ruined.reverse(); // Rightmost tail pieces first
    } else if (modeRoll < 0.65) {
      ruined.sort((a, b) => b.area - a.area);
    } else {
      for (let i = ruined.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = ruined[i]; ruined[i] = ruined[j]; ruined[j] = tmp;
      }
    }

    for (let i = 0; i < ruined.length; i++) {
      const spot = placeSingleItem(ruined[i], maxUsedX, yMode, bestKnownMaxX, 2, 2, i, prodStats);
      if (!spot) return null;
      stamp(spot.variant, spot.fx, spot.fy);
      if (spot.rightX > maxUsedX) maxUsedX = spot.rightX;
      if (prodStats) updateProdStats(prodStats, ruined[i].pattern.product, spot.fx, spot.fy, spot.variant);
      placements.push({ item: ruined[i], fx: spot.fx, fy: spot.fy, rightX: spot.rightX, variant: spot.variant });
      if (maxUsedX > bestKnownMaxX + (useProductGrouping ? 4 : 2)) return null;
    }

    return { maxUsedX, productSpread: computeProductSpread(placements), placements, ordered: placements.map(p => p.item), yMode };
  }

  function compactWinningRun(run) {
    if (!run || !run.placements || run.placements.length < 2) return run;
    grid.fill(0);
    const list = run.placements.map(pl => ({ ...pl }));
    for (const pl of list) stamp(pl.variant, pl.fx, pl.fy);

    for (let pass = 0; pass < 2; pass++) {
      let improved = false;
      const indices = list.map((_, i) => i).sort((a, b) => list[b].rightX - list[a].rightX);
      const checkCount = Math.min(indices.length, 12);

      for (let k = 0; k < checkCount; k++) {
        const idx = indices[k];
        const pl = list[idx];
        unstamp(pl.variant, pl.fx, pl.fy);

        // If product grouping is active, keep compaction near this product's existing X range
        let minAllowedX = 0;
        if (useProductGrouping) {
          let pMinX = Infinity;
          for (let j = 0; j < list.length; j++) {
            if (j !== idx && list[j].item.pattern.product === pl.item.pattern.product) {
              if (list[j].fx < pMinX) pMinX = list[j].fx;
            }
          }
          if (Number.isFinite(pMinX)) minAllowedX = Math.max(0, Math.floor(pMinX - 24));
        }

        let best = { fx: pl.fx, fy: pl.fy, rightX: pl.rightX, variant: pl.variant };
        const variants = pl.item.variants;
        for (let vi = 0; vi < variants.length; vi++) {
          const v = variants[vi];
          if (v.ph > gridH) continue;
          const maxGy = gridH - v.ph;
          const searchX = Math.min(maxGridW - v.pw - 1, best.rightX - v.pw);
          let found = false;
          for (let gx = minAllowedX; gx <= searchX && !found; gx += 1) {
            for (let gy = 0; gy <= maxGy; gy += 1) {
              if (!collides(v, gx, gy)) {
                let fx = gx;
                let fy = gy;
                while (fx > minAllowedX && !collides(v, fx - 1, fy)) fx--;
                while (fy > 0 && !collides(v, fx, fy - 1)) fy--;
                const rightX = fx + v.pw;
                if (rightX < best.rightX) {
                  best = { fx, fy, rightX, variant: v };
                  improved = true;
                }
                found = true;
                break;
              }
            }
          }
        }

        list[idx] = { ...pl, fx: best.fx, fy: best.fy, rightX: best.rightX, variant: best.variant };
        stamp(best.variant, best.fx, best.fy);
      }

      if (!improved) break;
    }

    let maxUsedX = 0;
    for (const pl of list) if (pl.rightX > maxUsedX) maxUsedX = pl.rightX;
    return { ...run, maxUsedX, productSpread: computeProductSpread(list), placements: list };
  }

  function finalizeResult(bestRun) {
    const placed = [];
    for (const pl of (bestRun ? bestRun.placements : [])) {
      if (pl.item.isPair && pl.variant.isPair) {
        for (const ch of pl.variant.children) {
          placed.push({
            pattern: pl.item.pattern,
            xCm: (pl.fx + ch.ox) / res,
            yCm: (pl.fy + ch.oy) / res,
            angle: ch.angle,
            areaCm2: pl.item.singleArea
          });
        }
      } else {
        placed.push({
          pattern: pl.item.pattern,
          xCm: pl.fx / res,
          yCm: pl.fy / res,
          angle: pl.variant.angle,
          areaCm2: pl.item.area
        });
      }
    }

    const markerLengthCm = Math.max(0, ((bestRun ? bestRun.maxUsedX : 0) / res) - spacingCm / 2);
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

  return {
    singleItems,
    pairedItems,
    useProductGrouping,
    isBetterRun,
    buildProductGroupedOrder,
    evaluateOrdering,
    ruinAndRecreate,
    compactWinningRun,
    finalizeResult,
    buildOrderFromPatternPriority
  };
}

const SORT_HEURISTICS = [
  { name: 'height', fn: (a, b) => b.sortH - a.sortH || b.area - a.area },
  { name: 'area', fn: (a, b) => b.area - a.area || b.sortH - a.sortH },
  { name: 'width', fn: (a, b) => b.sortW - a.sortW || b.sortH - a.sortH },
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
  const budgetMs = quality === 'deep' ? 900 : (quality === 'fast' ? 60 : 240);

  let bestRun = null;
  const record = (cand, label) => {
    if (ctx.isBetterRun(cand, bestRun)) {
      bestRun = { ...cand, strategyLabel: label };
      return true;
    }
    return false;
  };

  const xStep = quality === 'fast' ? 4 : 2;
  const activeSorts = quality === 'fast' ? SORT_HEURISTICS.slice(0, 3) : SORT_HEURISTICS;
  const yModes = quality === 'fast' ? ['bottom', 'alt'] : ['bottom', 'top', 'alt'];
  const prodRankModes = quality === 'fast' ? ['areaDesc'] : ['areaDesc', 'heightDesc', 'areaAsc'];

  if (ctx.useProductGrouping) {
    for (let pi = 0; pi < prodRankModes.length; pi++) {
      const prm = prodRankModes[pi];
      for (let si = 0; si < Math.min(activeSorts.length, 3); si++) {
        const sf = activeSorts[si];
        const ordSingle = ctx.buildProductGroupedOrder(ctx.singleItems, sf.fn, prm);
        for (const ym of yModes) {
          if (bestRun && nowMs() - startMs > budgetMs * 0.5) break;
          record(ctx.evaluateOrdering(ordSingle, ym, xStep, 2, bestRun ? bestRun.maxUsedX : Infinity), `grouped-${prm}-${sf.name}-${ym}`);
        }
        if (ctx.pairedItems && si < 2) {
          const ordPaired = ctx.buildProductGroupedOrder(ctx.pairedItems, sf.fn, prm);
          for (const ym of (quality === 'fast' ? ['bottom'] : ['bottom', 'alt'])) {
            if (bestRun && nowMs() - startMs > budgetMs * 0.6) break;
            record(ctx.evaluateOrdering(ordPaired, ym, xStep, 2, bestRun ? bestRun.maxUsedX : Infinity), `grouped-paired-${prm}-${sf.name}-${ym}`);
          }
        }
      }
    }
  } else {
    for (let si = 0; si < activeSorts.length; si++) {
      const sf = activeSorts[si];
      const ordSingle = [...ctx.singleItems].sort(sf.fn);
      for (const ym of yModes) {
        if (bestRun && nowMs() - startMs > budgetMs * 0.55) break;
        record(ctx.evaluateOrdering(ordSingle, ym, xStep, 2, bestRun ? bestRun.maxUsedX : Infinity), `${sf.name}-${ym}`);
      }
      if (ctx.pairedItems && si < 3) {
        const ordPaired = [...ctx.pairedItems].sort(sf.fn);
        for (const ym of (quality === 'fast' ? ['bottom'] : ['bottom', 'top', 'alt'])) {
          if (bestRun && nowMs() - startMs > budgetMs * 0.65) break;
          record(ctx.evaluateOrdering(ordPaired, ym, xStep, 2, bestRun ? bestRun.maxUsedX : Infinity), `paired-${sf.name}-${ym}`);
        }
      }
    }
  }

  // Ruin-and-Recreate LNS + Simulated Annealing (fast in standard, deeper in deep)
  if (quality !== 'fast' && bestRun && bestRun.placements.length > 2) {
    let cur = bestRun;
    let seed = 2026;
    const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const maxLns = quality === 'deep' ? 50 : 14;
    const searchModes = ['bottom', 'top', 'alt'];
    for (let it = 0; it < maxLns; it++) {
      if (nowMs() - startMs > budgetMs) break;
      const frac = 0.25 + (it % 4) * 0.15;
      const cand = ctx.ruinAndRecreate(cur, rng, frac, searchModes[it % 3], bestRun.maxUsedX);
      if (cand) {
        if (record(cand, `lns-${searchModes[it % 3]}`)) {
          cur = bestRun;
        } else if (cand.maxUsedX <= cur.maxUsedX + 2 && rng() < 0.35) {
          cur = cand;
        }
      }
    }
  }

  if (quality !== 'fast' && bestRun) {
    const compacted = ctx.compactWinningRun(bestRun);
    if (ctx.isBetterRun(compacted, bestRun)) {
      bestRun = { ...compacted, strategyLabel: `${bestRun.strategyLabel}+compact` };
    }
  }

  return ctx.finalizeResult(bestRun);
}

/**
 * Non-blocking AccuNest / NestFab-class Live Metaheuristic Optimizer.
 * Executes deterministic heuristics + AI-guided custom priority orderings +
 * 120-iteration Ruin-and-Recreate (LNS) + Simulated Annealing + 0.5cm Compaction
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
  const ctx = createNestingContext(mode, groupKey, rollWidthCm, selvageCm, spacingCm, truePoly, allow180Global, options);
  if (ctx.emptyResult) return ctx.emptyResult;

  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false;
  const customOrderings = Array.isArray(options.customOrderings) ? options.customOrderings : [];
  const lnsIterations = Math.max(40, Math.min(200, Number(options.lnsIterations) || 110));

  const yieldFrame = () => new Promise(resolve => setTimeout(resolve, 0));

  // Build Phase 1 deterministic + AI-guided task queue
  const tasks = [];
  for (const prio of customOrderings) {
    if (Array.isArray(prio) && prio.length > 0) {
      const ordS = ctx.buildOrderFromPatternPriority(ctx.singleItems, prio);
      tasks.push({ ord: ordS, ym: 'bottom', label: 'ai-order-bottom' });
      tasks.push({ ord: ordS, ym: 'top', label: 'ai-order-top' });
      tasks.push({ ord: ordS, ym: 'alt', label: 'ai-order-alt' });
      if (ctx.pairedItems) {
        const ordP = ctx.buildOrderFromPatternPriority(ctx.pairedItems, prio);
        tasks.push({ ord: ordP, ym: 'bottom', label: 'ai-paired-bottom' });
        tasks.push({ ord: ordP, ym: 'alt', label: 'ai-paired-alt' });
      }
    }
  }
  if (ctx.useProductGrouping) {
    for (const prm of ['areaDesc', 'heightDesc', 'areaAsc', 'widthDesc']) {
      for (const sf of SORT_HEURISTICS.slice(0, 4)) {
        const ordS = ctx.buildProductGroupedOrder(ctx.singleItems, sf.fn, prm);
        for (const ym of ['bottom', 'top', 'alt']) {
          tasks.push({ ord: ordS, ym, label: `grouped-${prm}-${sf.name}-${ym}` });
        }
        if (ctx.pairedItems) {
          const ordP = ctx.buildProductGroupedOrder(ctx.pairedItems, sf.fn, prm);
          tasks.push({ ord: ordP, ym: 'bottom', label: `grouped-paired-${prm}-${sf.name}-bottom` });
          tasks.push({ ord: ordP, ym: 'alt', label: `grouped-paired-${prm}-${sf.name}-alt` });
        }
      }
    }
  } else {
    for (const sf of SORT_HEURISTICS) {
      const ordS = [...ctx.singleItems].sort(sf.fn);
      for (const ym of ['bottom', 'top', 'alt', 'bestY']) {
        tasks.push({ ord: ordS, ym, label: `${sf.name}-${ym}` });
      }
      if (ctx.pairedItems) {
        const ordP = [...ctx.pairedItems].sort(sf.fn);
        for (const ym of ['bottom', 'top', 'alt']) {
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
    const cand = ctx.evaluateOrdering(t.ord, t.ym, 2, 2, bestRun ? bestRun.maxUsedX : Infinity);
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
    const searchModes = ['bottom', 'top', 'alt'];

    for (let it = 0; it < lnsIterations; it++) {
      if (shouldStop()) break;
      // Vary ruin fraction across 20%..75% to escape local minima
      const frac = 0.22 + (it % 5) * 0.13;
      const ym = searchModes[it % 3];
      const cand = ctx.ruinAndRecreate(cur, rng, frac, ym, bestRun.maxUsedX);
      let improved = false;

      if (cand && Number.isFinite(cand.maxUsedX)) {
        if (ctx.isBetterRun(cand, bestRun)) {
          bestRun = { ...cand, strategyLabel: `lns-sa-${ym}` };
          cur = bestRun;
          improved = true;
        } else if (cand.maxUsedX <= cur.maxUsedX + 3 && rng() < 0.35) {
          cur = cand; // Lateral annealing exploration
        }
      }

      // Periodically restart annealing walker from global best
      if (it % 18 === 17) cur = bestRun;

      stepDone++;
      notifyIfNeeded(improved);
      if (it % 3 === 2) await yieldFrame();
    }
  }

  // Phase 3: Final 0.5 cm Fine Compaction ("Shake & Squeeze")
  if (bestRun) {
    const compacted = ctx.compactWinningRun(bestRun);
    if (ctx.isBetterRun(compacted, bestRun)) {
      bestRun = { ...compacted, strategyLabel: `${bestRun.strategyLabel}+compact` };
    }
  }

  const finalRes = ctx.finalizeResult(bestRun);
  if (onProgress) onProgress(finalRes, totalSteps, totalSteps, true);
  return finalRes;
}
