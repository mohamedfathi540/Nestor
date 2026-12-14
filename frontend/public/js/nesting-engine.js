import { state, getOrderItem, calcItemLayers } from './state.js?v=20261214';

export function polygonAreaNorm(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function transformPoly(poly, w, h, angleDeg) {
  if (angleDeg === 180) {
    return poly.map(([nx, ny]) => [(1 - nx) * w, (1 - ny) * h]);
  }
  return poly.map(([nx, ny]) => [nx * w, ny * h]);
}

function buildMaskSpans(poly, wCm, hCm, angleDeg, spacingCm, res, truePoly) {
  const pad = Math.max(0, spacingCm);
  const pw = Math.max(1, Math.ceil((wCm + pad) * res));
  const ph = Math.max(1, Math.ceil((hCm + pad) * res));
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
 * Each collision test compares 32 horizontal pixels per single bitwise AND.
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

/**
 * Precompute the tightest mated opposite pairs (0° + 180°) for interlocking parts.
 */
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
 * High-performance 32-bit Bitset 2D Irregular Polygon Nesting Engine
 * Supports quality: 'fast' (optimizer/AI sim), 'standard' (interactive live), 'deep' (Run Optimal Nesting)
 */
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
  const quality = options.quality || 'standard';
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

  const instances = [];
  for (const p of matchingPatterns) {
    const ord = getOrderItem(p.product);
    if (!ord) continue;
    const c = calcItemLayers(ord);
    if (c.layers <= 0 || p.heightCm > usableW) continue;
    const pcsPerLayer = c.setsPerLayer * p.qtyPerUnit;
    const area = p.widthCm * p.heightCm * polygonAreaNorm(p.poly);
    for (let i = 0; i < pcsPerLayer; i++) {
      instances.push({ pattern: p, area, idx: i });
    }
  }

  if (instances.length === 0 || layers <= 0) {
    return {
      mode, groupKey, label, rollWidthCm, usableW, selvageCm,
      placed: [], markerLengthCm: 0, totalRollLengthCm: 0,
      layers: 0, setsSummary, unitsCut: 0, trueAreaCm2: 0, utilization: 0, waste: 0,
      unfitCount: matchingPatterns.filter(p => p.heightCm > usableW).length,
      strategyUsed: 'none'
    };
  }

  const maskCache = new Map();
  const pairCache = new Map();
  for (const p of matchingPatterns) {
    const canFlip180 = Boolean(p.pairOpposite || (allow180Global && p.allow180));
    const angles = canFlip180 ? [0, 180] : [0];
    const rawVariants = angles.map(ang => ({
      angle: ang,
      ...buildMaskSpans(p.poly, p.widthCm, p.heightCm, ang, spacingCm, res, truePoly)
    }));
    maskCache.set(p.id, rawVariants.map(compileBitMask));

    if (truePoly && canFlip180 && rawVariants.length === 2) {
      const pairs = buildMatedOppositePairs(rawVariants[0], rawVariants[1], gridH)
        .filter(pv => p.pairOpposite || pv.ratio < 0.94);
      if (pairs.length > 0) {
        pairCache.set(p.id, pairs);
      }
    }
  }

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

  const singleItems = instances.map(inst => ({
    isPair: false,
    pattern: inst.pattern,
    area: inst.area,
    variants: maskCache.get(inst.pattern.id),
    sortH: inst.pattern.heightCm,
    sortW: inst.pattern.widthCm,
    bboxArea: inst.pattern.widthCm * inst.pattern.heightCm
  }));

  const pairedItems = pairCache.size > 0 ? buildPairedItems() : null;

  const totalWidthEst = instances.reduce((s, it) => s + it.pattern.widthCm + spacingCm, 0);
  const maxGridW = Math.max(400, Math.ceil(totalWidthEst * res) + 240);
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

  function evaluateOrdering(ordered, yMode, xStep = 2, yStep = 2, bestKnownMaxX = Infinity) {
    grid.fill(0);
    const placements = [];
    let maxUsedX = 0;

    for (let idx = 0; idx < ordered.length; idx++) {
      const item = ordered[idx];
      const variants = item.variants;
      let bestSpot = null;
      const topDown = yMode === 'top' || (yMode === 'alt' && (idx & 1) === 1);

      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        if (v.ph > gridH) continue;
        const maxGy = gridH - v.ph;
        const limitX = Math.min(maxGridW - v.pw - 1, Math.min(maxUsedX + v.pw + 4, bestKnownMaxX + xStep));

        if (yMode === 'bestY') {
          let foundAtX = false;
          for (let gx = 0; gx <= limitX && !foundAtX; gx += xStep) {
            if (bestSpot && gx + v.pw > bestSpot.rightX + xStep) break;
            for (let gy = 0; gy <= maxGy; gy += yStep) {
              if (!collides(v, gx, gy)) {
                let fx = gx;
                while (fx > 0 && !collides(v, fx - 1, gy)) fx--;
                let fyDown = gy;
                while (fyDown > 0 && !collides(v, fx, fyDown - 1)) fyDown--;
                const rightX = fx + v.pw;
                const newMaxX = maxUsedX > rightX ? maxUsedX : rightX;
                const bestMaxX = bestSpot ? (maxUsedX > bestSpot.rightX ? maxUsedX : bestSpot.rightX) : Infinity;
                const edgeDist = Math.min(fyDown, maxGy - fyDown);
                if (
                  !bestSpot ||
                  newMaxX < bestMaxX ||
                  (newMaxX === bestMaxX && rightX < bestSpot.rightX) ||
                  (newMaxX === bestMaxX && rightX === bestSpot.rightX && edgeDist < bestSpot.edgeDist)
                ) {
                  bestSpot = { fx, fy: fyDown, rightX, edgeDist, variant: v };
                }
                foundAtX = true;
              }
            }
          }
        } else {
          let found = false;
          for (let gx = 0; gx <= limitX && !found; gx += xStep) {
            if (bestSpot && gx + v.pw > bestSpot.rightX + xStep) break;
            if (!topDown) {
              for (let gy = 0; gy <= maxGy; gy += yStep) {
                if (!collides(v, gx, gy)) {
                  let fx = gx;
                  let fy = gy;
                  while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
                  while (fy > 0 && !collides(v, fx, fy - 1)) fy--;
                  while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
                  const rightX = fx + v.pw;
                  const newMaxX = maxUsedX > rightX ? maxUsedX : rightX;
                  const bestMaxX = bestSpot ? (maxUsedX > bestSpot.rightX ? maxUsedX : bestSpot.rightX) : Infinity;
                  if (
                    !bestSpot ||
                    newMaxX < bestMaxX ||
                    (newMaxX === bestMaxX && rightX < bestSpot.rightX) ||
                    (newMaxX === bestMaxX && rightX === bestSpot.rightX && fy < bestSpot.fy)
                  ) {
                    bestSpot = { fx, fy, rightX, variant: v };
                  }
                  found = true;
                  break;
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
                  const rightX = fx + v.pw;
                  const newMaxX = maxUsedX > rightX ? maxUsedX : rightX;
                  const bestMaxX = bestSpot ? (maxUsedX > bestSpot.rightX ? maxUsedX : bestSpot.rightX) : Infinity;
                  if (
                    !bestSpot ||
                    newMaxX < bestMaxX ||
                    (newMaxX === bestMaxX && rightX < bestSpot.rightX) ||
                    (newMaxX === bestMaxX && rightX === bestSpot.rightX && fy > bestSpot.fy)
                  ) {
                    bestSpot = { fx, fy, rightX, variant: v };
                  }
                  found = true;
                  break;
                }
              }
            }
          }
        }
      }

      if (bestSpot) {
        stamp(bestSpot.variant, bestSpot.fx, bestSpot.fy);
        if (bestSpot.rightX > maxUsedX) maxUsedX = bestSpot.rightX;
        placements.push({
          item,
          fx: bestSpot.fx,
          fy: bestSpot.fy,
          rightX: bestSpot.rightX,
          variant: bestSpot.variant
        });
        // Early prune if already worse than best known solution
        if (maxUsedX > bestKnownMaxX + 2) {
          return { maxUsedX: Infinity, placements, ordered, yMode };
        }
      }
    }

    return { maxUsedX, placements, ordered, yMode };
  }

  /**
   * Post-placement "Shake & Squeeze" Compaction:
   * Un-stamps rightmost tail pieces and re-inserts them at exact 1-pixel (0.5cm) precision
   * checking both 0° and 180° to squeeze out any residual right-edge overhang.
   */
  function compactWinningRun(run) {
    if (!run || !run.placements || run.placements.length < 2) return run;
    grid.fill(0);
    const list = run.placements.map(pl => ({ ...pl }));
    for (const pl of list) stamp(pl.variant, pl.fx, pl.fy);

    // Re-try relocating the rightmost pieces up to 2 passes
    for (let pass = 0; pass < 2; pass++) {
      let improved = false;
      const indices = list.map((_, i) => i).sort((a, b) => list[b].rightX - list[a].rightX);
      const checkCount = Math.min(indices.length, 10);

      for (let k = 0; k < checkCount; k++) {
        const idx = indices[k];
        const pl = list[idx];
        unstamp(pl.variant, pl.fx, pl.fy);

        let best = { fx: pl.fx, fy: pl.fy, rightX: pl.rightX, variant: pl.variant };
        const variants = pl.item.variants;
        for (let vi = 0; vi < variants.length; vi++) {
          const v = variants[vi];
          if (v.ph > gridH) continue;
          const maxGy = gridH - v.ph;
          const searchX = Math.min(maxGridW - v.pw - 1, best.rightX - v.pw);
          let found = false;
          for (let gx = 0; gx <= searchX && !found; gx += 1) {
            for (let gy = 0; gy <= maxGy; gy += 1) {
              if (!collides(v, gx, gy)) {
                let fx = gx;
                let fy = gy;
                while (fx > 0 && !collides(v, fx - 1, fy)) fx--;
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
    return { ...run, maxUsedX, placements: list };
  }

  // Diverse deterministic ordering heuristics
  const sortFns = [
    { name: 'height', fn: (a, b) => b.sortH - a.sortH || b.area - a.area },
    { name: 'area', fn: (a, b) => b.area - a.area || b.sortH - a.sortH },
    { name: 'width', fn: (a, b) => b.sortW - a.sortW || b.sortH - a.sortH },
    { name: 'bbox', fn: (a, b) => b.bboxArea - a.bboxArea || b.sortH - a.sortH },
    { name: 'perim', fn: (a, b) => (b.sortW + b.sortH) - (a.sortW + a.sortH) || b.area - a.area },
    { name: 'maxdim', fn: (a, b) => Math.max(b.sortW, b.sortH) - Math.max(a.sortW, a.sortH) || b.area - a.area }
  ];

  const startMs = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const budgetMs = quality === 'deep' ? 750 : (quality === 'fast' ? 60 : 220);
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let bestRun = null;
  const recordIfBetter = (cand, strategyLabel) => {
    if (!cand || !Number.isFinite(cand.maxUsedX)) return;
    if (!bestRun || cand.maxUsedX < bestRun.maxUsedX) {
      bestRun = { ...cand, strategyLabel };
    }
  };

  const xStep = quality === 'fast' ? 4 : 2;
  const yStep = 2;

  // Phase 1: Deterministic multi-heuristic & wall-hugging sweep
  const activeSorts = quality === 'fast' ? sortFns.slice(0, 3) : sortFns;
  const yModes = quality === 'fast'
    ? ['bottom', 'alt']
    : (quality === 'deep' ? ['bottom', 'top', 'alt', 'bestY'] : ['bottom', 'top', 'alt']);

  for (let si = 0; si < activeSorts.length; si++) {
    const sf = activeSorts[si];
    const ordSingle = [...singleItems].sort(sf.fn);
    for (let mi = 0; mi < yModes.length; mi++) {
      if (bestRun && nowMs() - startMs > budgetMs * 0.65) break;
      const ym = yModes[mi];
      recordIfBetter(
        evaluateOrdering(ordSingle, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity),
        `${sf.name}-${ym}`
      );
    }
    if (pairedItems && si < 4) {
      const ordPaired = [...pairedItems].sort(sf.fn);
      for (const ym of (quality === 'fast' ? ['bottom'] : ['bottom', 'top', 'alt'])) {
        if (bestRun && nowMs() - startMs > budgetMs * 0.72) break;
        recordIfBetter(
          evaluateOrdering(ordPaired, ym, xStep, yStep, bestRun ? bestRun.maxUsedX : Infinity),
          `paired-${sf.name}-${ym}`
        );
      }
    }
  }

  // Phase 2: Tail-Piece Promotion + Seeded Local Swap Metaheuristic
  if (quality !== 'fast' && bestRun && bestRun.ordered.length > 2) {
    const maxIters = quality === 'deep' ? 32 : 10;
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const searchModes = ['bottom', 'top', 'alt'];

    for (let it = 0; it < maxIters; it++) {
      if (nowMs() - startMs > budgetMs) break;
      const candOrd = [...bestRun.ordered];

      if (it < 8 && bestRun.placements.length > 2) {
        // Promote rightmost (tail) piece earlier in the queue so it claims space before pockets close
        let tailIdx = 0;
        for (let i = 1; i < bestRun.placements.length; i++) {
          if (bestRun.placements[i].rightX > bestRun.placements[tailIdx].rightX) tailIdx = i;
        }
        const tailItem = bestRun.placements[tailIdx].item;
        const curPos = candOrd.indexOf(tailItem);
        if (curPos > 0) {
          candOrd.splice(curPos, 1);
          const targetPos = Math.min(candOrd.length, Math.floor((it / 8) * Math.min(candOrd.length, 6)));
          candOrd.splice(targetPos, 0, tailItem);
        }
      } else {
        // Perturb with 1 or 2 deterministic swaps
        const swaps = (it % 3 === 0) ? 2 : 1;
        for (let s = 0; s < swaps; s++) {
          const i = Math.floor(rand() * candOrd.length);
          const j = Math.floor(rand() * candOrd.length);
          const tmp = candOrd[i];
          candOrd[i] = candOrd[j];
          candOrd[j] = tmp;
        }
      }

      const ym = searchModes[it % searchModes.length];
      recordIfBetter(
        evaluateOrdering(candOrd, ym, 2, 2, bestRun.maxUsedX),
        `search-${ym}`
      );
    }
  }

  // Phase 3: Post-Placement Fine 1-Pixel (0.5cm) Compaction ("Shake & Squeeze")
  if (quality !== 'fast' && bestRun) {
    const compacted = compactWinningRun(bestRun);
    if (compacted.maxUsedX < bestRun.maxUsedX) {
      bestRun = { ...compacted, strategyLabel: `${bestRun.strategyLabel}+compact` };
    }
  }

  // Unpack final placements into individual real pattern pieces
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
    unfitCount: matchingPatterns.filter(p => p.heightCm > usableW).length,
    strategyUsed: bestRun ? bestRun.strategyLabel : 'standard'
  };
}
