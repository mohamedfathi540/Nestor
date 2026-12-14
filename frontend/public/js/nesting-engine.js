import { state, getOrderItem, calcItemLayers } from './state.js?v=20261213';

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
 * Find the tightest non-overlapping mated opposite pair (0° + 180°) for a pattern.
 * Searches both tightest-area overall and tightest-compact vertical/horizontal nesting.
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

    return {
      isPair: true,
      pw: cand.uw,
      ph: cand.uh,
      spans,
      ratio: cand.area / (2 * singleArea),
      children: [
        { ox: ox0, oy: oy0, angle: 0 },
        { ox: ox1, oy: oy1, angle: 180 }
      ]
    };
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

export function nestBatch(mode, groupKey, rollWidthCm, selvageCm, spacingCm, truePoly, allow180Global) {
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
      unfitCount: matchingPatterns.filter(p => p.heightCm > usableW).length
    };
  }

  const maskCache = new Map();
  const pairCache = new Map();
  for (const p of matchingPatterns) {
    // Allow per-part opposite pairing override (pairOpposite) even when global Velvet lock is active
    const canFlip180 = Boolean(p.pairOpposite || (allow180Global && p.allow180));
    const angles = canFlip180 ? [0, 180] : [0];
    const variants = angles.map(ang => ({
      angle: ang,
      ...buildMaskSpans(p.poly, p.widthCm, p.heightCm, ang, spacingCm, res, truePoly)
    }));
    maskCache.set(p.id, variants);

    if (truePoly && canFlip180 && variants.length === 2) {
      const pairs = buildMatedOppositePairs(variants[0], variants[1], gridH)
        .filter(pv => p.pairOpposite || pv.ratio < 0.94);
      if (pairs.length > 0) {
        pairCache.set(p.id, pairs);
      }
    }
  }

  // Build paired instance list (groups pairs of opposite-interlocking parts into mated 0°+180° twin blocks)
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
            sortW: pairs[0].pw / res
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
            sortW: list[i].pattern.widthCm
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
            sortW: inst.pattern.widthCm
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
    sortW: inst.pattern.widthCm
  }));

  const pairedItems = pairCache.size > 0 ? buildPairedItems() : null;

  const runs = [
    { items: singleItems, sortFn: (a, b) => b.sortH - a.sortH || b.area - a.area },
    { items: singleItems, sortFn: (a, b) => b.area - a.area },
    { items: singleItems, sortFn: (a, b) => b.sortW - a.sortW || b.sortH - a.sortH }
  ];
  if (pairedItems) {
    runs.push(
      { items: pairedItems, sortFn: (a, b) => b.sortH - a.sortH || b.area - a.area },
      { items: pairedItems, sortFn: (a, b) => b.area - a.area },
      { items: pairedItems, sortFn: (a, b) => b.sortW - a.sortW || b.sortH - a.sortH }
    );
  }

  let bestRun = null;
  const totalWidthEst = instances.reduce((s, it) => s + it.pattern.widthCm + spacingCm, 0);
  const maxGridW = Math.max(400, Math.ceil(totalWidthEst * res) + 240);

  for (const run of runs) {
    const ordered = [...run.items].sort(run.sortFn);
    const grid = new Uint8Array(maxGridW * gridH);
    const placed = [];
    let maxUsedX = 0;

    const collides = (spans, gx, gy) => {
      for (let s = 0; s < spans.length; s++) {
        const [dy, x0, x1] = spans[s];
        const rowBase = (gy + dy) * maxGridW + gx;
        for (let x = x0; x <= x1; x++) if (grid[rowBase + x]) return true;
      }
      return false;
    };

    const stamp = (spans, gx, gy) => {
      for (let s = 0; s < spans.length; s++) {
        const [dy, x0, x1] = spans[s];
        const rowBase = (gy + dy) * maxGridW + gx;
        for (let x = x0; x <= x1; x++) grid[rowBase + x] = 1;
      }
    };

    for (const item of ordered) {
      const variants = item.variants;
      let bestSpot = null;
      for (const v of variants) {
        if (v.ph > gridH) continue;
        const searchLimitX = Math.min(maxGridW - v.pw - 1, maxUsedX + v.pw + 4);
        let found = false;
        for (let gx = 0; gx <= searchLimitX && !found; gx += 2) {
          // Allow checking equal X column so 180° opposite variant can tuck tighter vertically!
          if (bestSpot && gx + v.pw > bestSpot.rightX + 2) break;
          for (let gy = 0; gy <= gridH - v.ph; gy += 2) {
            if (!collides(v.spans, gx, gy)) {
              let fx = gx, fy = gy;
              while (fx > 0 && !collides(v.spans, fx - 1, fy)) fx--;
              while (fy > 0 && !collides(v.spans, fx, fy - 1)) fy--;
              const rightX = fx + v.pw;
              const newMaxX = Math.max(maxUsedX, rightX);
              const bestMaxX = bestSpot ? Math.max(maxUsedX, bestSpot.rightX) : Infinity;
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
        }
      }
      if (bestSpot) {
        stamp(bestSpot.variant.spans, bestSpot.fx, bestSpot.fy);
        maxUsedX = Math.max(maxUsedX, bestSpot.rightX);
        if (item.isPair && bestSpot.variant.isPair) {
          for (const ch of bestSpot.variant.children) {
            placed.push({
              pattern: item.pattern,
              xCm: (bestSpot.fx + ch.ox) / res,
              yCm: (bestSpot.fy + ch.oy) / res,
              angle: ch.angle,
              areaCm2: item.singleArea
            });
          }
        } else {
          placed.push({
            pattern: item.pattern,
            xCm: bestSpot.fx / res,
            yCm: bestSpot.fy / res,
            angle: bestSpot.variant.angle,
            areaCm2: item.area
          });
        }
      }
    }

    const markerLengthCm = Math.max(0, (maxUsedX / res) - spacingCm / 2);
    if (!bestRun || markerLengthCm < bestRun.markerLengthCm) {
      bestRun = { placed, markerLengthCm };
    }
  }

  const trueAreaCm2 = bestRun.placed.reduce((s, p) => s + p.areaCm2, 0);
  const totalRollAreaCm2 = Math.max(1, bestRun.markerLengthCm * rollWidthCm);
  const utilization = Math.min(99, (trueAreaCm2 / totalRollAreaCm2) * 100);
  const waste = Math.max(0, 100 - utilization);

  return {
    mode, groupKey, label, rollWidthCm, usableW, selvageCm,
    placed: bestRun.placed,
    markerLengthCm: bestRun.markerLengthCm,
    totalRollLengthCm: bestRun.markerLengthCm * layers,
    layers, setsSummary, unitsCut: totalUnitsCut,
    trueAreaCm2, utilization, waste,
    unfitCount: matchingPatterns.filter(p => p.heightCm > usableW).length
  };
}
