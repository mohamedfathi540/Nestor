import { state } from './state.js?v=20261214d';
import { transformPoly, getRotatedDims } from './nesting-engine.js?v=20261215b';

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
  const w = Math.ceil(r.markerLengthCm + 2);
  const h = r.rollWidthCm;
  let body = `<rect x="0" y="0" width="${w}" height="${h}" fill="none" stroke="#000" stroke-width="0.2"/>\n`;
  for (const item of r.placed) {
    const pts = transformPoly(item.pattern.poly, item.pattern.widthCm, item.pattern.heightCm, item.angle);
    const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${(item.xCm + x).toFixed(2)} ${(item.yCm + r.selvageCm + y).toFixed(2)}`).join(' ') + ' Z';
    body += `<path d="${d}" fill="none" stroke="#2563eb" stroke-width="0.15"/>\n`;
  }
  const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}cm" height="${h}cm" viewBox="0 0 ${w} ${h}">\n${body}</svg>`;
  downloadBlob(svgText, `marker_${r.groupKey.replace(/\W+/g, '_')}_${r.rollWidthCm}cm_${r.layers}layers.svg`, 'image/svg+xml');
  showToast('Exported 1:1 scale SVG marker');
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
  const rows = [
    ['Layout Group', r.label],
    ['Roll Width (cm)', r.rollWidthCm],
    ['Sets per Marker Layer', r.setsSummary],
    ['Layers to Cut (Plies)', r.layers],
    ['Total Units Produced', r.unitsCut],
    ['1-Layer Marker Length (m)', (r.markerLengthCm / 100).toFixed(2)],
    ['Total Roll Length Needed (m)', (r.totalRollLengthCm / 100).toFixed(2)],
    ['Utilization (%)', r.utilization.toFixed(1)],
    ['Waste (%)', r.waste.toFixed(1)],
    ['Est. Cost (EGP)', Math.round((r.totalRollLengthCm / 100) * state.costPerMeter)],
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
    ['Group', 'Sets / Lay', 'Layers (Plies)', 'Units Cut', '1-Layer Marker (m)', 'Total Roll Needed (m)', 'Utilization (%)', 'Waste (%)', 'Est. Cost (EGP)'],
    ...rows.map(r => [r.label, r.setsSummary, r.layers, r.unitsCut, r.markerM.toFixed(2), r.totalM.toFixed(2), r.utilization.toFixed(1), r.waste.toFixed(1), Math.round(r.cost)])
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
