import { state } from './state.js?v=20261215l';
import { transformPoly, getRotatedDims } from './nesting-engine.js?v=20261217b';
import { calculateWeightCost } from './cost-calculator.js?v=20261215l';

export function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSVG(showToast) {
  const r = state.lastResult;
  if (!r || r.placed.length === 0) return showToast('Nothing to export');

  // Compute 1-based part number within each product
  const partNumInProduct = new Map();
  const prodCounters = new Map();
  for (const pat of state.patterns) {
    const nextNum = (prodCounters.get(pat.product) || 0) + 1;
    prodCounters.set(pat.product, nextNum);
    partNumInProduct.set(pat.id, nextNum);
  }

  const w = Math.ceil(r.markerLengthCm + 2);
  const h = r.rollWidthCm;
  let body = `<rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff" stroke="#000" stroke-width="0.2"/>\n`;
  if (r.selvageCm > 0) {
    body += `<line x1="0" y1="${r.selvageCm.toFixed(2)}" x2="${w}" y2="${r.selvageCm.toFixed(2)}" stroke="#94a3b8" stroke-width="0.1" stroke-dasharray="1 0.8"/>\n`;
    body += `<line x1="0" y1="${(h - r.selvageCm).toFixed(2)}" x2="${w}" y2="${(h - r.selvageCm).toFixed(2)}" stroke="#94a3b8" stroke-width="0.1" stroke-dasharray="1 0.8"/>\n`;
  }

  for (const item of r.placed) {
    const p = item.pattern;
    const pts = transformPoly(p.poly, p.widthCm, p.heightCm, item.angle);
    const { w: rotW, h: rotH } = getRotatedDims(p.widthCm, p.heightCm, item.angle);
    const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${(item.xCm + x).toFixed(2)} ${(item.yCm + r.selvageCm + y).toFixed(2)}`).join(' ') + ' Z';
    const cx = item.xCm + rotW / 2;
    const cy = item.yCm + r.selvageCm + rotH / 2;
    const partNo = partNumInProduct.get(p.id) || 1;
    const codeLabel = `${p.product} #${partNo}`;
    const rawName = String(p.name || p.id || '').trim();
    const arrow = p.orientation === 'vertical' ? '↕' : '↔';

    body += `<g>\n`;
    body += `  <path d="${d}" fill="none" stroke="#2563eb" stroke-width="0.15" stroke-linejoin="round"/>\n`;

    // Rotate text -90° along tall narrow vertical strips to match preview
    const rotateLabel = rotH > rotW * 1.65 && rotH > 8;
    const availW = rotateLabel ? rotH : rotW;
    const availH = rotateLabel ? rotW : rotH;

    if (availW >= 4 && availH >= 2.2) {
      const transformAttr = rotateLabel ? ` transform="rotate(-90 ${cx.toFixed(2)} ${cy.toFixed(2)})"` : '';
      const clipText = (txt, limit) => (txt.length > limit ? txt.slice(0, Math.max(2, limit - 1)) + '…' : txt);

      body += `  <g${transformAttr} font-family="Inter, Arial, sans-serif">\n`;
      if (availH >= 8 && availW >= 9) {
        const fs1 = Math.max(0.9, Math.min(2.2, availW / 10, availH / 4.2));
        const fs2 = Math.max(0.8, Math.min(1.8, fs1 * 0.82));
        const fs3 = Math.max(0.7, Math.min(1.4, fs1 * 0.72));
        const l1 = escapeXml(clipText(codeLabel, Math.max(5, Math.floor((availW - 1.5) / (fs1 * 0.62)))));
        const l2 = escapeXml(clipText(rawName, Math.max(5, Math.floor((availW - 1.5) / (fs2 * 0.58)))));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy - fs2 * 0.8).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${l1}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.35).toFixed(2)}" text-anchor="middle" font-size="${fs2.toFixed(2)}" font-weight="500" fill="#1e293b">${l2}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.35 + fs3 * 1.25).toFixed(2)}" text-anchor="middle" font-size="${fs3.toFixed(2)}" fill="#475569">${arrow} ${item.angle}°</text>\n`;
      } else if (availH >= 4.5 && availW >= 6) {
        const fs1 = Math.max(0.8, Math.min(1.7, availH * 0.36));
        const fs2 = Math.max(0.7, Math.min(1.4, availH * 0.30));
        const l1 = escapeXml(clipText(codeLabel, Math.max(4, Math.floor((availW - 1) / (fs1 * 0.6)))));
        const l2 = escapeXml(clipText(rawName, Math.max(4, Math.floor((availW - 1) / (fs2 * 0.58)))));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy - fs2 * 0.25).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${l1}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.95).toFixed(2)}" text-anchor="middle" font-size="${fs2.toFixed(2)}" fill="#334155">${l2}</text>\n`;
      } else {
        const fs = Math.max(0.65, Math.min(1.4, availH * 0.58));
        const maxChars = Math.max(4, Math.floor((availW - 1) / (fs * 0.58)));
        const combined = escapeXml(clipText(`${codeLabel} · ${rawName}`, maxChars));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs * 0.34).toFixed(2)}" text-anchor="middle" font-size="${fs.toFixed(2)}" font-weight="700" fill="#0f172a">${combined}</text>\n`;
      }
      body += `  </g>\n`;
    }
    body += `</g>\n`;
  }

  const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}cm" height="${h}cm" viewBox="0 0 ${w} ${h}">\n${body}</svg>`;
  downloadBlob(svgText, `marker_${r.groupKey.replace(/\W+/g, '_')}_${r.rollWidthCm}cm_${r.layers}layers.svg`, 'image/svg+xml');
  showToast('Exported 1:1 scale SVG marker with part labels');
}

export function exportDXF(showToast) {
  const r = state.lastResult;
  if (!r || r.placed.length === 0) return showToast('Nothing to export');
  const lines = ['0', 'SECTION', '2', 'ENTITIES'];
  const addPoly = (pts, layer) => {
    lines.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1');
    for (const [x, y] of pts) {
      lines.push('0', 'VERTEX', '8', layer, '10', (x * 10).toFixed(2), '20', ((r.rollWidthCm - y) * 10).toFixed(2));
    }
    lines.push('0', 'SEQEND');
  };
  addPoly([[0, 0], [r.markerLengthCm, 0], [r.markerLengthCm, r.rollWidthCm], [0, r.rollWidthCm]], 'ROLL_BOUNDARY');
  for (const item of r.placed) {
    const pts = transformPoly(item.pattern.poly, item.pattern.widthCm, item.pattern.heightCm, item.angle)
      .map(([x, y]) => [item.xCm + x, item.yCm + r.selvageCm + y]);
    addPoly(pts, item.pattern.id);
  }
  lines.push('0', 'ENDSEC', '0', 'EOF');
  downloadBlob(lines.join('\n'), `marker_${r.groupKey.replace(/\W+/g, '_')}_${r.rollWidthCm}cm_${r.layers}layers.dxf`, 'application/dxf');
  showToast('Exported 1:1 AutoCAD R12 DXF (mm)');
}

export function exportCSV(showToast) {
  const r = state.lastResult;
  if (!r) return;
  const wc = calculateWeightCost({
    markerLengthCm: r.markerLengthCm,
    layers: r.layers,
    metersPerKg: state.metersPerKg,
    costPerKg: state.costPerKg,
    unitsCut: r.unitsCut,
    utilization: r.utilization
  });
  const rows = [
    ['Layout Group', r.label],
    ['Roll Width (cm)', r.rollWidthCm],
    ['Sets per Marker Layer', r.setsSummary],
    ['Layers to Cut (Plies)', r.layers],
    ['Total Units Produced', r.unitsCut],
    ['1-Layer Marker Length (m)', (r.markerLengthCm / 100).toFixed(2)],
    ['Total Roll Length Needed (m)', (r.totalRollLengthCm / 100).toFixed(2)],
    ['Meters per kg (m/kg)', wc.metersPerKg.toFixed(2)],
    ['1-Layer Weight (kg)', wc.layerWeightKg.toFixed(2)],
    ['Total Fabric Weight (kg)', wc.totalWeightKg.toFixed(2)],
    ['Used Fabric Weight (kg)', wc.usedWeightKg.toFixed(2)],
    ['Wasted / Lost Fabric Weight (kg)', wc.wasteWeightKg.toFixed(2)],
    ['Cost per kg (EGP)', wc.costPerKg],
    ['Utilization (%)', r.utilization.toFixed(1)],
    ['Waste (%)', r.waste.toFixed(1)],
    ['Est. Cost (EGP)', Math.round(wc.totalCostEgp)],
    ['Wasted Fabric Cost (EGP)', Math.round(wc.wasteCostEgp)],
    [],
    ['Piece #', 'Pattern ID', 'Product', 'Fabric Material', 'Width (cm)', 'Height (cm)', 'X Pos (cm)', 'Y Pos (cm)', 'Rotation (deg)']
  ];
  r.placed.forEach((it, idx) => {
    const dim = getRotatedDims(it.pattern.widthCm, it.pattern.heightCm, it.angle);
    rows.push([idx + 1, it.pattern.id, it.pattern.product, it.pattern.fabric, dim.w, dim.h, it.xCm.toFixed(1), (it.yCm + r.selvageCm).toFixed(1), it.angle]);
  });
  const csv = '\uFEFF' + rows.map(row => row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBlob(csv, `cutting_report_${r.groupKey.replace(/\W+/g, '_')}.csv`, 'text/csv;charset=utf-8');
  showToast('Exported Excel CSV report');
}

export function exportFullSummaryCSV(rows, showToast) {
  const csvRows = [
    ['Group', 'Sets / Lay', 'Layers (Plies)', 'Units Cut', '1-Layer Marker (m)', 'Total Roll Needed (m)', '1-Layer Weight (kg)', 'Total Weight (kg)', 'Used Weight (kg)', 'Lost / Waste Weight (kg)', 'Utilization (%)', 'Waste (%)', 'Est. Cost (EGP)'],
    ...rows.map(r => [r.label, r.setsSummary, r.layers, r.unitsCut, r.markerM.toFixed(2), r.totalM.toFixed(2), Number(r.layerWeightKg || 0).toFixed(2), Number(r.totalWeightKg || 0).toFixed(2), Number(r.usedWeightKg || 0).toFixed(2), Number(r.wasteWeightKg || 0).toFixed(2), r.utilization.toFixed(1), r.waste.toFixed(1), Math.round(r.cost)])
  ];
  const csv = '\uFEFF' + csvRows.map(row => row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBlob(csv, 'full_order_fabric_consumption.csv', 'text/csv;charset=utf-8');
  showToast('Exported Full Order CSV');
}

function sanitizeFilename(name, fallback = 'pattern') {
  const cleaned = String(name || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function isSafeImageDataUrl(url) {
  return typeof url === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url);
}

function getSafeColor(color) {
  return typeof color === 'string' && /^#[0-9a-fA-F]{3,6}$/.test(color.trim()) ? color.trim() : '#2563eb';
}

function hexToRgba(hex, alpha) {
  const clean = getSafeColor(hex).slice(1);
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  const str = String(text ?? '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, Math.max(1, lo)) + '…';
}

function loadImageSafe(dataUrl) {
  return new Promise((resolve) => {
    if (!isSafeImageDataUrl(dataUrl)) return resolve(null);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function downloadCanvasPng(canvas, filename) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('Failed to generate PNG image'));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        resolve();
      }, 'image/png');
    } else {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      resolve();
    }
  });
}

function drawPatternShapeInBox(ctx, pattern, boxX, boxY, boxW, boxH, strokeWidth = 2.4) {
  const wCm = Math.max(0.5, Number(pattern.widthCm) || 1);
  const hCm = Math.max(0.5, Number(pattern.heightCm) || 1);
  const poly = Array.isArray(pattern.poly) && pattern.poly.length >= 3
    ? pattern.poly
    : [[0, 0], [1, 0], [1, 1], [0, 1]];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const pt of poly) {
    const nx = Number(pt?.[0]);
    const ny = Number(pt?.[1]);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = 0; maxX = 1; minY = 0; maxY = 1;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);

  // Reserve small space for dimension callouts
  const dimMarginBottom = 20;
  const dimMarginRight = 46;
  const availW = Math.max(20, boxW - dimMarginRight);
  const availH = Math.max(20, boxH - dimMarginBottom);

  const scale = Math.min(availW / wCm, availH / hCm);
  const drawW = Math.max(14, wCm * scale);
  const drawH = Math.max(14, hCm * scale);
  const ox = boxX + (availW - drawW) / 2;
  const oy = boxY + (availH - drawH) / 2;

  // Subtle dashed bounding box
  ctx.save();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(ox, oy, drawW, drawH);
  ctx.restore();

  // Pattern polygon
  const color = getSafeColor(pattern.color);
  ctx.save();
  ctx.beginPath();
  poly.forEach((pt, idx) => {
    const nx = Number(pt?.[0]) || 0;
    const ny = Number(pt?.[1]) || 0;
    const px = ox + ((nx - minX) / spanX) * drawW;
    const py = oy + ((ny - minY) / spanY) * drawH;
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = hexToRgba(color, 0.2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();

  // Dimension labels (Width along bottom, Height along right)
  ctx.save();
  ctx.fillStyle = '#475569';
  ctx.font = '600 12px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(`${wCm} cm`, ox + drawW / 2, oy + drawH + 5);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${hCm} cm`, ox + drawW + 6, oy + drawH / 2);
  ctx.restore();
}

export async function exportProductPartsPNG(productName, showToast) {
  const parts = state.patterns.filter(p => p.product === productName);
  if (parts.length === 0) {
    if (showToast) showToast('No pattern parts to export');
    return;
  }

  const dpr = 2;
  const cols = parts.length === 1 ? 1 : (parts.length === 2 || parts.length === 4 ? 2 : 3);
  const rows = Math.ceil(parts.length / cols);

  const outerPad = 32;
  const headerH = 88;
  const gap = 24;
  const cardW = cols === 1 ? 580 : 420;
  const cardH = 380;

  const totalW = outerPad * 2 + cols * cardW + (cols - 1) * gap;
  const totalH = outerPad * 2 + headerH + 20 + rows * cardH + (rows - 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = totalW * dpr;
  canvas.height = totalH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // Page background
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, totalW, totalH);

  // Header card
  drawRoundedRect(ctx, outerPad, outerPad, totalW - outerPad * 2, headerH, 16);
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  const coverUrl = state.productCovers?.[productName];
  const coverImg = await loadImageSafe(coverUrl);
  let titleX = outerPad + 24;

  if (coverImg) {
    const thumbW = 84;
    const thumbH = 60;
    const tx = outerPad + 16;
    const ty = outerPad + (headerH - thumbH) / 2;
    ctx.save();
    drawRoundedRect(ctx, tx, ty, thumbW, thumbH, 10);
    ctx.clip();
    const imgScale = Math.max(thumbW / coverImg.width, thumbH / coverImg.height);
    const sw = coverImg.width * imgScale;
    const sh = coverImg.height * imgScale;
    ctx.drawImage(coverImg, tx + (thumbW - sw) / 2, ty + (thumbH - sh) / 2, sw, sh);
    ctx.restore();
    titleX = tx + thumbW + 18;
  }

  const totalCuts = parts.reduce((s, p) => s + (Number(p.qtyPerUnit) || 1), 0);
  const uniqueFabrics = [...new Set(parts.map(p => p.fabric).filter(Boolean))];
  const maxHeaderTextW = totalW - outerPad - titleX - 24;

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 24px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(fitText(ctx, `${productName} — Pattern Parts`, maxHeaderTextW), titleX, outerPad + 18);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 13px Inter, system-ui, -apple-system, sans-serif';
  const subtitle = `${parts.length} ${parts.length === 1 ? 'part' : 'parts'} · ${totalCuts} cuts / unit` +
    (uniqueFabrics.length ? ` · ${uniqueFabrics.join(', ')}` : '');
  ctx.fillText(fitText(ctx, subtitle, maxHeaderTextW), titleX, outerPad + 52);

  // Draw each part card
  parts.forEach((part, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cx = outerPad + col * (cardW + gap);
    const cy = outerPad + headerH + 20 + row * (cardH + gap);

    // Card background & border
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 14);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Card header bar
    const color = getSafeColor(part.color);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx + 22, cy + 26, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 15px Inter, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fitText(ctx, part.name || part.id || `Part ${idx + 1}`, cardW - 115), cx + 34, cy + 26);

    // Qty badge
    const qtyLabel = `×${Number(part.qtyPerUnit) || 1} / unit`;
    ctx.font = '600 11px Inter, system-ui, -apple-system, sans-serif';
    const badgeW = ctx.measureText(qtyLabel).width + 16;
    drawRoundedRect(ctx, cx + cardW - badgeW - 14, cy + 15, badgeW, 22, 11);
    ctx.fillStyle = '#eff6ff';
    ctx.fill();
    ctx.fillStyle = '#1d4ed8';
    ctx.textAlign = 'center';
    ctx.fillText(qtyLabel, cx + cardW - badgeW / 2 - 14, cy + 26);

    // Shape canvas area
    const shapeBoxX = cx + 16;
    const shapeBoxY = cy + 48;
    const shapeBoxW = cardW - 32;
    const shapeBoxH = cardH - 122;

    drawRoundedRect(ctx, shapeBoxX, shapeBoxY, shapeBoxW, shapeBoxH, 10);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.stroke();

    drawPatternShapeInBox(ctx, part, shapeBoxX + 14, shapeBoxY + 12, shapeBoxW - 28, shapeBoxH - 20, 2.4);

    // Footer metadata
    const footY = cy + cardH - 60;
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + 14, footY);
    ctx.lineTo(cx + cardW - 14, footY);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#334155';
    ctx.font = '600 12px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(fitText(ctx, part.fabric || 'No fabric', cardW - 28), cx + 16, footY + 11);

    const orientLabel = part.orientation === 'vertical' ? '↕ Vertical' : '↔ Horizontal';
    const flipLabel = part.allow180 ? '0°/180°' : '0° Lock';
    const metaText = `${part.widthCm} × ${part.heightCm} cm · ${orientLabel} · ${flipLabel}`;
    ctx.fillStyle = '#64748b';
    ctx.font = '500 11.5px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(fitText(ctx, metaText, cardW - 28), cx + 16, footY + 32);
  });

  const filename = `${sanitizeFilename(productName, 'product')}_pattern_parts.png`;
  try {
    await downloadCanvasPng(canvas, filename);
    if (showToast) showToast(`Exported PNG photo for ${productName} (${parts.length} parts)`);
  } catch (_) {
    if (showToast) showToast('Failed to export PNG photo');
  }
}

export async function exportSinglePartPNG(partId, showToast) {
  const part = state.patterns.find(p => p.id === partId);
  if (!part) {
    if (showToast) showToast('Pattern part not found');
    return;
  }

  const dpr = 2;
  const totalW = 760;
  const totalH = 600;
  const pad = 28;

  const canvas = document.createElement('canvas');
  canvas.width = totalW * dpr;
  canvas.height = totalH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, totalW, totalH);

  // Subtle outer frame
  drawRoundedRect(ctx, 12, 12, totalW - 24, totalH - 24, 16);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header
  const color = getSafeColor(part.color);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(pad + 8, pad + 18, 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 20px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const title = `${part.product || 'Product'} — ${part.name || part.id}`;
  ctx.fillText(fitText(ctx, title, totalW - pad * 2 - 24), pad + 22, pad + 18);

  const orientLabel = part.orientation === 'vertical' ? '↕ Vertical' : '↔ Horizontal';
  const flipLabel = part.allow180 ? '0°/180°' : '0° Lock';
  const sub = `${part.widthCm} × ${part.heightCm} cm · Qty ×${Number(part.qtyPerUnit) || 1}/unit · ${part.fabric || ''} · ${orientLabel} · ${flipLabel}`;
  ctx.fillStyle = '#64748b';
  ctx.font = '500 13px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(fitText(ctx, sub, totalW - pad * 2 - 24), pad + 22, pad + 44);

  // Shape area
  const boxX = pad;
  const boxY = pad + 68;
  const boxW = totalW - pad * 2;
  const boxH = totalH - boxY - pad;

  drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 12);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.stroke();

  drawPatternShapeInBox(ctx, part, boxX + 24, boxY + 20, boxW - 48, boxH - 32, 3);

  const safeProd = sanitizeFilename(part.product, 'product');
  const safePart = sanitizeFilename(part.name || part.id, 'part');
  const filename = `${safeProd}_${safePart}_${part.widthCm}x${part.heightCm}cm.png`;
  try {
    await downloadCanvasPng(canvas, filename);
    if (showToast) showToast(`Exported PNG for ${part.name || part.id}`);
  } catch (_) {
    if (showToast) showToast('Failed to export part PNG');
  }
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getPartCmPoints(part) {
  const wCm = Math.max(0.5, Number(part.widthCm) || 1);
  const hCm = Math.max(0.5, Number(part.heightCm) || 1);
  const poly = Array.isArray(part.poly) && part.poly.length >= 3
    ? part.poly
    : [[0, 0], [1, 0], [1, 1], [0, 1]];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const pt of poly) {
    const nx = Number(pt?.[0]);
    const ny = Number(pt?.[1]);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = 0; maxX = 1; minY = 0; maxY = 1;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);

  const pts = poly.map((pt) => {
    const nx = Number(pt?.[0]) || 0;
    const ny = Number(pt?.[1]) || 0;
    return [
      ((nx - minX) / spanX) * wCm,
      ((ny - minY) / spanY) * hCm
    ];
  });
  return { pts, wCm, hCm };
}

function buildSinglePartSVG1to1(part) {
  const { pts, wCm, hCm } = getPartCmPoints(part);
  const padX = 1.5;
  const padTop = 1.8;
  const padBottom = 2.6;
  const minCanvasW = 10; // ensure room for 5cm calibration bar + label even on tiny pieces
  const contentW = Math.max(wCm, minCanvasW - padX * 2);
  const offsetX = padX + (contentW - wCm) / 2;
  const totalW = contentW + padX * 2;
  const totalH = hCm + padTop + padBottom;

  const d = pts
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${(offsetX + x).toFixed(3)} ${(padTop + y).toFixed(3)}`)
    .join(' ') + ' Z';

  const titleText = escapeXml(`${part.product || 'Product'} — ${part.name || part.id} (${wCm} × ${hCm} cm · Qty ×${Number(part.qtyPerUnit) || 1})`);
  const fabricText = escapeXml(`${part.fabric || ''} · ${part.allow180 ? '0°/180°' : '0° Lock'} · Scale 1:1`);

  // 5 cm physical verification scale bar in the bottom margin
  const barX = padX;
  const barY = padTop + hCm + 1.1;
  let ticks = '';
  for (let cm = 0; cm <= 5; cm++) {
    const tx = (barX + cm).toFixed(2);
    ticks += `<line x1="${tx}" y1="${barY.toFixed(2)}" x2="${tx}" y2="${(barY + 0.45).toFixed(2)}" stroke="#0f172a" stroke-width="0.06"/>`;
  }

  const svgText = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW.toFixed(2)}cm" height="${totalH.toFixed(2)}cm" viewBox="0 0 ${totalW.toFixed(2)} ${totalH.toFixed(2)}">
  <title>${titleText}</title>
  <rect x="0" y="0" width="${totalW.toFixed(2)}" height="${totalH.toFixed(2)}" fill="#ffffff"/>
  <text x="${padX.toFixed(2)}" y="0.85" font-family="Inter, Arial, sans-serif" font-size="0.52" font-weight="700" fill="#0f172a">${titleText}</text>
  <text x="${padX.toFixed(2)}" y="1.40" font-family="Inter, Arial, sans-serif" font-size="0.38" fill="#475569">${fabricText}</text>
  <rect x="${offsetX.toFixed(3)}" y="${padTop.toFixed(3)}" width="${wCm.toFixed(3)}" height="${hCm.toFixed(3)}" fill="none" stroke="#cbd5e1" stroke-width="0.05" stroke-dasharray="0.25 0.25"/>
  <path d="${d}" fill="none" stroke="#0f172a" stroke-width="0.12" stroke-linejoin="round" stroke-linecap="round"/>
  <g>
    <rect x="${barX.toFixed(2)}" y="${barY.toFixed(2)}" width="5" height="0.45" fill="none" stroke="#0f172a" stroke-width="0.06"/>
    ${ticks}
    <text x="${(barX + 5.3).toFixed(2)}" y="${(barY + 0.36).toFixed(2)}" font-family="Inter, Arial, sans-serif" font-size="0.38" font-weight="600" fill="#0f172a">5 cm (1:1 Ruler Check)</text>
  </g>
</svg>`;

  return { svgText, wCm, hCm, totalW, totalH };
}

export function exportSinglePartSVG1to1(partId, showToast) {
  const part = state.patterns.find(p => p.id === partId);
  if (!part) {
    if (showToast) showToast('Pattern part not found');
    return;
  }
  const { svgText, wCm, hCm } = buildSinglePartSVG1to1(part);
  const safeProd = sanitizeFilename(part.product, 'product');
  const safePart = sanitizeFilename(part.name || part.id, 'part');
  downloadBlob(svgText, `${safeProd}_${safePart}_1to1_${wCm}x${hCm}cm.svg`, 'image/svg+xml;charset=utf-8');
  if (showToast) showToast(`Exported 1:1 SVG for ${part.name || part.id} (${wCm} × ${hCm} cm)`);
}

export function exportSinglePartDXF1to1(partId, showToast) {
  const part = state.patterns.find(p => p.id === partId);
  if (!part) {
    if (showToast) showToast('Pattern part not found');
    return;
  }
  const { pts, wCm, hCm } = getPartCmPoints(part);
  const layer = sanitizeFilename(part.id || part.name, 'PART');
  const lines = ['0', 'SECTION', '2', 'ENTITIES'];
  lines.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1');
  for (const [x, y] of pts) {
    // AutoCAD R12 DXF in exact millimeters (1:1 scale)
    lines.push('0', 'VERTEX', '8', layer, '10', (x * 10).toFixed(2), '20', ((hCm - y) * 10).toFixed(2));
  }
  lines.push('0', 'SEQEND', '0', 'ENDSEC', '0', 'EOF');

  const safeProd = sanitizeFilename(part.product, 'product');
  const safePart = sanitizeFilename(part.name || part.id, 'part');
  downloadBlob(lines.join('\n'), `${safeProd}_${safePart}_1to1_${wCm}x${hCm}cm.dxf`, 'application/dxf');
  if (showToast) showToast(`Exported 1:1 DXF (mm) for ${part.name || part.id} (${wCm} × ${hCm} cm)`);
}

export function printSinglePart1to1(partId, showToast) {
  const part = state.patterns.find(p => p.id === partId);
  if (!part) {
    if (showToast) showToast('Pattern part not found');
    return;
  }
  const { svgText, wCm, hCm } = buildSinglePartSVG1to1(part);
  const win = window.open('', '_blank', 'width=900,height=720');
  if (!win) {
    if (showToast) showToast('Pop-up blocked — allow pop-ups or use 1:1 SVG download');
    return;
  }

  const doc = win.document;
  doc.title = `1:1 Print — ${part.product || ''} ${part.name || part.id} (${wCm} × ${hCm} cm)`;

  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Inter, system-ui, -apple-system, sans-serif; background: #f1f5f9; }
    .toolbar {
      position: sticky; top: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 12px 16px; background: #0f172a; color: #f8fafc; font-size: 13px;
    }
    .toolbar button {
      background: #2563eb; color: #fff; border: 0; border-radius: 8px;
      padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 13px;
    }
    .toolbar button:hover { background: #1d4ed8; }
    .stage { padding: 16px; display: inline-block; background: #fff; margin: 16px; box-shadow: 0 4px 16px rgba(15,23,42,0.12); }
    @page { margin: 0; }
    @media print {
      body { background: #fff; }
      .toolbar { display: none !important; }
      .stage { margin: 0; padding: 0; box-shadow: none; }
    }
  `;
  doc.head.appendChild(style);

  const toolbar = doc.createElement('div');
  toolbar.className = 'toolbar';
  const info = doc.createElement('div');
  info.textContent = `1:1 Solo Print: ${part.product || ''} — ${part.name || part.id} (${wCm} × ${hCm} cm) · Set Print Scale to "100% / Actual Size"`;
  const printBtn = doc.createElement('button');
  printBtn.type = 'button';
  printBtn.textContent = 'Print / Save 1:1 PDF';
  printBtn.addEventListener('click', () => win.print());
  toolbar.append(info, printBtn);

  const stage = doc.createElement('div');
  stage.className = 'stage';
  const parsedSvg = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (parsedSvg.documentElement && parsedSvg.documentElement.nodeName.toLowerCase() === 'svg') {
    stage.appendChild(doc.importNode(parsedSvg.documentElement, true));
  }

  doc.body.replaceChildren(toolbar, stage);
  setTimeout(() => win.print(), 250);
  if (showToast) showToast(`Opened 1:1 Print preview for ${part.name || part.id}`);
}

export function exportAllProductPartsSVG1to1(productName, showToast) {
  const parts = state.patterns.filter(p => p.product === productName);
  if (parts.length === 0) {
    if (showToast) showToast('No pattern parts to export');
    return;
  }
  parts.forEach((part, idx) => {
    setTimeout(() => {
      exportSinglePartSVG1to1(part.id, null);
    }, idx * 180);
  });
  if (showToast) showToast(`Exporting ${parts.length} solo 1:1 SVG file${parts.length === 1 ? '' : 's'} for ${productName}…`);
}
