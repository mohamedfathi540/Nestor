import { state, getProductColor } from './state.js?v=20261219a';
import { transformPoly, getRotatedDims, polyToSmoothSvgPath, getDirectionMarkArrow, buildDirectionMarkSvg } from './nesting-engine.js?v=20261219a';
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

function resolveLiveDirectionMark(pat) {
  if (!pat) return '';
  const valid = ['up', 'down', 'left', 'right'];
  const patterns = Array.isArray(state.patterns) ? state.patterns : [];
  const live =
    (pat.id ? patterns.find((x) => x && x.id === pat.id) : null) ||
    (pat.product && pat.name ? patterns.find((x) => x && x.product === pat.product && x.name === pat.name) : null);
  if (live) return valid.includes(live.directionMark) ? live.directionMark : '';
  return valid.includes(pat.directionMark) ? pat.directionMark : '';
}

function buildMarkerSVG1to1(r, meta = null) {
  // Compute 1-based part number within each product
  const partNumInProduct = new Map();
  const prodCounters = new Map();
  for (const pat of state.patterns) {
    const nextNum = (prodCounters.get(pat.product) || 0) + 1;
    prodCounters.set(pat.product, nextNum);
    partNumInProduct.set(pat.id, nextNum);
  }
  for (const it of (r.placed || [])) {
    const pat = it?.pattern;
    if (pat && !partNumInProduct.has(pat.id)) {
      const nextNum = (prodCounters.get(pat.product) || 0) + 1;
      prodCounters.set(pat.product, nextNum);
      partNumInProduct.set(pat.id, nextNum);
    }
  }

  const cutLenCm = Math.max(1, Number(r.markerLengthCm) || 0);
  const cutLenM = cutLenCm / 100;
  const rollWCm = Math.max(1, Number(r.rollWidthCm) || 150);
  const selvCm = Math.max(0, Number(r.selvageCm) || 0);
  const usableWCm = Math.max(0, rollWCm - 2 * selvCm);

  // Outer margins (in exact cm) so dimension lines, ruler & 10x10cm 1:1 check never overlap cut pieces
  const padL = 6.5;
  const padT = 7.0;
  const padR = 13.5;
  const notesLines = meta?.notes
    ? String(meta.notes).trim().split(/\r?\n/).filter(Boolean).slice(0, 6)
    : [];
  const padB = notesLines.length > 0 ? 3.5 + notesLines.length * 1.55 : 2.0;
  const ox = padL;
  const oy = padT;
  const totalW = padL + cutLenCm + padR;
  const totalH = padT + Math.max(rollWCm, 14) + padB;

  const metaPrefix = meta?.name
    ? `${meta.name}${meta.savedDate ? ` (${meta.savedDate})` : ''}  |  `
    : '';
  const titleLine = escapeXml(
    metaPrefix +
    `FINAL CUT: ${cutLenCm.toFixed(1)} cm (${cutLenM.toFixed(2)} m) × ${rollWCm.toFixed(1)} cm` +
    (selvCm > 0 ? `  |  Usable: ${usableWCm.toFixed(1)} cm (Selvage ${selvCm.toFixed(1)} cm)` : '') +
    `  |  ${r.label || r.groupKey || 'Marker'}  |  ${r.layers || 1} layers  |  ${r.placed.length} pcs  |  SCALE 1:1 (Print 100% / Actual Size)`
  );

  let body = `<rect x="0" y="0" width="${totalW.toFixed(2)}" height="${totalH.toFixed(2)}" fill="#ffffff"/>\n`;

  // Top specification header
  body += `<text x="${ox.toFixed(2)}" y="1.75" font-family="Inter, Arial, sans-serif" font-size="1.25" font-weight="700" fill="#0f172a">${titleLine}</text>\n`;

  // Horizontal Final Cut Length dimension line (exact 0 -> cutLenCm)
  const dimY = oy - 3.3;
  const dimMidX = ox + cutLenCm / 2;
  const lenDimLabel = escapeXml(`FINAL CUT LENGTH: ${cutLenCm.toFixed(1)} cm (${cutLenM.toFixed(2)} m)`);
  body += `<g stroke="#0f172a" stroke-width="0.12" fill="none">\n`;
  body += `  <line x1="${ox.toFixed(2)}" y1="${(dimY - 0.8).toFixed(2)}" x2="${ox.toFixed(2)}" y2="${(oy - 0.2).toFixed(2)}"/>\n`;
  body += `  <line x1="${(ox + cutLenCm).toFixed(2)}" y1="${(dimY - 0.8).toFixed(2)}" x2="${(ox + cutLenCm).toFixed(2)}" y2="${(oy - 0.2).toFixed(2)}"/>\n`;
  body += `  <line x1="${ox.toFixed(2)}" y1="${dimY.toFixed(2)}" x2="${(ox + cutLenCm).toFixed(2)}" y2="${dimY.toFixed(2)}"/>\n`;
  body += `  <path d="M ${(ox + 0.9).toFixed(2)} ${(dimY - 0.35).toFixed(2)} L ${ox.toFixed(2)} ${dimY.toFixed(2)} L ${(ox + 0.9).toFixed(2)} ${(dimY + 0.35).toFixed(2)}"/>\n`;
  body += `  <path d="M ${(ox + cutLenCm - 0.9).toFixed(2)} ${(dimY - 0.35).toFixed(2)} L ${(ox + cutLenCm).toFixed(2)} ${dimY.toFixed(2)} L ${(ox + cutLenCm - 0.9).toFixed(2)} ${(dimY + 0.35).toFixed(2)}"/>\n`;
  body += `</g>\n`;
  body += `<text x="${dimMidX.toFixed(2)}" y="${(dimY - 0.45).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.15" font-weight="700" fill="#0f172a">${lenDimLabel}</text>\n`;

  // Top edge physical ruler ticks (every 10 cm minor, every 50 cm major)
  body += `<g stroke="#64748b" stroke-width="0.08" font-family="Inter, Arial, sans-serif" font-size="0.85" fill="#475569">\n`;
  for (let cm = 0; cm <= Math.floor(cutLenCm); cm += 10) {
    const tx = ox + cm;
    const isMajor = cm % 50 === 0;
    const tickH = isMajor ? 0.9 : 0.45;
    body += `  <line x1="${tx.toFixed(2)}" y1="${(oy - tickH).toFixed(2)}" x2="${tx.toFixed(2)}" y2="${oy.toFixed(2)}"/>\n`;
    if (isMajor && (cutLenCm - cm >= 8 || cm === 0)) {
      body += `  <text x="${tx.toFixed(2)}" y="${(oy - 1.15).toFixed(2)}" text-anchor="middle">${cm}cm</text>\n`;
    }
  }
  body += `</g>\n`;

  // Left Vertical Roll Width dimension line (exact 0 -> rollWCm)
  const dimX = ox - 2.6;
  const dimMidY = oy + rollWCm / 2;
  const widthDimLabel = escapeXml(
    `ROLL WIDTH: ${rollWCm.toFixed(1)} cm` + (selvCm > 0 ? ` (Usable ${usableWCm.toFixed(1)} cm)` : '')
  );
  body += `<g stroke="#0f172a" stroke-width="0.12" fill="none">\n`;
  body += `  <line x1="${(dimX - 0.8).toFixed(2)}" y1="${oy.toFixed(2)}" x2="${(ox - 0.2).toFixed(2)}" y2="${oy.toFixed(2)}"/>\n`;
  body += `  <line x1="${(dimX - 0.8).toFixed(2)}" y1="${(oy + rollWCm).toFixed(2)}" x2="${(ox - 0.2).toFixed(2)}" y2="${(oy + rollWCm).toFixed(2)}"/>\n`;
  body += `  <line x1="${dimX.toFixed(2)}" y1="${oy.toFixed(2)}" x2="${dimX.toFixed(2)}" y2="${(oy + rollWCm).toFixed(2)}"/>\n`;
  body += `  <path d="M ${(dimX - 0.35).toFixed(2)} ${(oy + 0.9).toFixed(2)} L ${dimX.toFixed(2)} ${oy.toFixed(2)} L ${(dimX + 0.35).toFixed(2)} ${(oy + 0.9).toFixed(2)}"/>\n`;
  body += `  <path d="M ${(dimX - 0.35).toFixed(2)} ${(oy + rollWCm - 0.9).toFixed(2)} L ${dimX.toFixed(2)} ${(oy + rollWCm).toFixed(2)} L ${(dimX + 0.35).toFixed(2)} ${(oy + rollWCm - 0.9).toFixed(2)}"/>\n`;
  body += `</g>\n`;
  body += `<text x="${(dimX - 0.65).toFixed(2)}" y="${dimMidY.toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.15" font-weight="700" fill="#0f172a" transform="rotate(-90 ${(dimX - 0.65).toFixed(2)} ${dimMidY.toFixed(2)})">${widthDimLabel}</text>\n`;

  // Exact Fabric Roll Boundary rectangle (cutLenCm × rollWCm)
  body += `<rect x="${ox.toFixed(2)}" y="${oy.toFixed(2)}" width="${cutLenCm.toFixed(2)}" height="${rollWCm.toFixed(2)}" fill="#ffffff" stroke="#0f172a" stroke-width="0.2"/>\n`;
  if (selvCm > 0) {
    body += `<line x1="${ox.toFixed(2)}" y1="${(oy + selvCm).toFixed(2)}" x2="${(ox + cutLenCm).toFixed(2)}" y2="${(oy + selvCm).toFixed(2)}" stroke="#94a3b8" stroke-width="0.1" stroke-dasharray="1 0.8"/>\n`;
    body += `<line x1="${ox.toFixed(2)}" y1="${(oy + rollWCm - selvCm).toFixed(2)}" x2="${(ox + cutLenCm).toFixed(2)}" y2="${(oy + rollWCm - selvCm).toFixed(2)}" stroke="#94a3b8" stroke-width="0.1" stroke-dasharray="1 0.8"/>\n`;
  }

  // Red dashed Final Cut Line at exact cutLenCm
  body += `<line x1="${(ox + cutLenCm).toFixed(2)}" y1="${(oy - 0.8).toFixed(2)}" x2="${(ox + cutLenCm).toFixed(2)}" y2="${(oy + rollWCm + 0.8).toFixed(2)}" stroke="#dc2626" stroke-width="0.22" stroke-dasharray="1.2 0.8"/>\n`;

  // 1:1 Scale Verification Reference Box (exact 10 cm × 10 cm = 100 × 100 mm) in right margin
  const boxX = ox + cutLenCm + 2.0;
  const boxY = oy;
  body += `<g id="scale-check-10cm">\n`;
  body += `  <rect x="${boxX.toFixed(2)}" y="${boxY.toFixed(2)}" width="10" height="10" fill="#f8fafc" stroke="#0f172a" stroke-width="0.16"/>\n`;
  body += `  <line x1="${(boxX + 5).toFixed(2)}" y1="${boxY.toFixed(2)}" x2="${(boxX + 5).toFixed(2)}" y2="${(boxY + 10).toFixed(2)}" stroke="#cbd5e1" stroke-width="0.08" stroke-dasharray="0.4 0.4"/>\n`;
  body += `  <line x1="${boxX.toFixed(2)}" y1="${(boxY + 5).toFixed(2)}" x2="${(boxX + 10).toFixed(2)}" y2="${(boxY + 5).toFixed(2)}" stroke="#cbd5e1" stroke-width="0.08" stroke-dasharray="0.4 0.4"/>\n`;
  for (let cm = 1; cm < 10; cm++) {
    const tLen = cm === 5 ? 0.8 : 0.45;
    body += `  <line x1="${(boxX + cm).toFixed(2)}" y1="${boxY.toFixed(2)}" x2="${(boxX + cm).toFixed(2)}" y2="${(boxY + tLen).toFixed(2)}" stroke="#0f172a" stroke-width="0.08"/>\n`;
    body += `  <line x1="${boxX.toFixed(2)}" y1="${(boxY + cm).toFixed(2)}" x2="${(boxX + tLen).toFixed(2)}" y2="${(boxY + cm).toFixed(2)}" stroke="#0f172a" stroke-width="0.08"/>\n`;
  }
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 3.8).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.0" font-weight="700" fill="#0f172a">1:1 SCALE</text>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 5.6).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.1" font-weight="700" fill="#dc2626">10 × 10 cm</text>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 7.2).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="0.82" fill="#475569">100 × 100 mm</text>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 11.4).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="0.85" font-weight="600" fill="#0f172a">Verify 1:1 with ruler</text>\n`;
  body += `</g>\n`;

  for (const item of r.placed) {
    const p = item.pattern;
    const pts = transformPoly(p.poly, p.widthCm, p.heightCm, item.angle, Boolean(item.mirror));
    const { w: rotW, h: rotH } = getRotatedDims(p.widthCm, p.heightCm, item.angle);
    const d = polyToSmoothSvgPath(pts.map(([x, y]) => [ox + item.xCm + x, oy + item.yCm + selvCm + y]), 2);
    const cx = ox + item.xCm + rotW / 2;
    const cy = oy + item.yCm + selvCm + rotH / 2;
    const partNo = partNumInProduct.get(p.id) || 1;
    const codeLabel = `${p.product} #${partNo}`;
    const rawName = String(p.name || p.id || '').trim();
    const arrow = p.orientation === 'vertical' ? '↕' : '↔';
    const dimText = `${rotW.toFixed(1)}×${rotH.toFixed(1)}cm`;

    body += `<g>\n`;
    body += `  <path d="${d}" fill="none" stroke="#2563eb" stroke-width="0.15" stroke-linejoin="round"/>\n`;
    const dirMark = resolveLiveDirectionMark(p);
    if (dirMark) {
      body += `  ${buildDirectionMarkSvg(dirMark, ox + item.xCm, oy + item.yCm + selvCm, p.widthCm, p.heightCm, item.angle, Boolean(item.mirror), { color: '#dc2626', strokeWidth: 0.22 })}\n`;
    }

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
        const fs3 = Math.max(0.7, Math.min(1.35, fs1 * 0.68));
        const l1 = escapeXml(clipText(codeLabel, Math.max(5, Math.floor((availW - 1.5) / (fs1 * 0.62)))));
        const l2 = escapeXml(clipText(rawName, Math.max(5, Math.floor((availW - 1.5) / (fs2 * 0.58)))));
        const l3 = escapeXml(clipText(`${dimText} · ${arrow} ${item.angle}°${item.mirror ? ' · M' : ''}`, Math.max(6, Math.floor((availW - 1.5) / (fs3 * 0.56)))));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy - fs2 * 0.8).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${l1}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.35).toFixed(2)}" text-anchor="middle" font-size="${fs2.toFixed(2)}" font-weight="500" fill="#1e293b">${l2}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.35 + fs3 * 1.25).toFixed(2)}" text-anchor="middle" font-size="${fs3.toFixed(2)}" fill="#475569">${l3}</text>\n`;
      } else if (availH >= 4.5 && availW >= 6) {
        const fs1 = Math.max(0.8, Math.min(1.7, availH * 0.36));
        const fs2 = Math.max(0.7, Math.min(1.35, availH * 0.28));
        const l1 = escapeXml(clipText(codeLabel, Math.max(4, Math.floor((availW - 1) / (fs1 * 0.6)))));
        const l2 = escapeXml(clipText(`${rawName} (${dimText})`, Math.max(4, Math.floor((availW - 1) / (fs2 * 0.56)))));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy - fs2 * 0.25).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${l1}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.95).toFixed(2)}" text-anchor="middle" font-size="${fs2.toFixed(2)}" fill="#334155">${l2}</text>\n`;
      } else {
        const fs = Math.max(0.65, Math.min(1.4, availH * 0.58));
        const maxChars = Math.max(4, Math.floor((availW - 1) / (fs * 0.58)));
        const combined = escapeXml(clipText(`${codeLabel} · ${dimText}`, maxChars));
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs * 0.34).toFixed(2)}" text-anchor="middle" font-size="${fs.toFixed(2)}" font-weight="700" fill="#0f172a">${combined}</text>\n`;
      }
      body += `  </g>\n`;
    }
    body += `</g>\n`;
  }

  if (notesLines.length > 0) {
    const notesStartY = oy + Math.max(rollWCm, 14) + 1.8;
    body += `<text x="${ox.toFixed(2)}" y="${notesStartY.toFixed(2)}" font-family="Inter, Arial, sans-serif" font-size="1.15" font-weight="700" fill="#0f172a">NOTES:</text>\n`;
    notesLines.forEach((line, i) => {
      const ly = notesStartY + 1.55 * (i + 1);
      body += `<text x="${ox.toFixed(2)}" y="${ly.toFixed(2)}" font-family="Inter, Arial, sans-serif" font-size="1.05" fill="#334155">${escapeXml(line.slice(0, 180))}</text>\n`;
    });
  }

  const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${totalW.toFixed(2)}cm" height="${totalH.toFixed(2)}cm" viewBox="0 0 ${totalW.toFixed(2)} ${totalH.toFixed(2)}">\n${body}</svg>`;
  return { svgText, cutLenCm, rollWCm, totalW, totalH };
}

export function exportSVG(showToast) {
  const r = state.lastResult;
  if (!r || r.placed.length === 0) return showToast('Nothing to export');

  const { svgText, cutLenCm, rollWCm } = buildMarkerSVG1to1(r);
  downloadBlob(
    svgText,
    `marker_${r.groupKey.replace(/\W+/g, '_')}_${cutLenCm.toFixed(1)}x${rollWCm}cm_${r.layers}layers_1to1.svg`,
    'image/svg+xml'
  );
  showToast(`Exported 1:1 SVG (${cutLenCm.toFixed(1)} × ${rollWCm} cm + 10×10 cm scale check)`);
}

export function printMarker1to1(showToast, resultOverride = null, meta = null) {
  const r = resultOverride || state.lastResult;
  if (!r || !Array.isArray(r.placed) || r.placed.length === 0) {
    window.print();
    return;
  }

  const { svgText, cutLenCm, rollWCm } = buildMarkerSVG1to1(r, meta);
  const win = window.open('', '_blank', 'width=1100,height=780');
  if (!win) {
    if (showToast) showToast('Pop-up blocked — allow pop-ups or use 1:1 SVG download');
    window.print();
    return;
  }

  const doc = win.document;
  const titleName = meta?.name ? `${meta.name}${meta.savedDate ? ` (${meta.savedDate})` : ''}` : (r.label || r.groupKey);
  doc.title = `1:1 Marker Print — ${titleName} (${cutLenCm.toFixed(1)} × ${rollWCm} cm)`;

  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Inter, system-ui, -apple-system, sans-serif; background: #f1f5f9; }
    .toolbar {
      position: sticky; top: 0; left: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 12px 16px; background: #0f172a; color: #f8fafc; font-size: 13px;
    }
    .toolbar .dims { font-weight: 700; color: #93c5fd; }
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
  const dimsSpan = doc.createElement('span');
  dimsSpan.className = 'dims';
  dimsSpan.textContent = `Final Cut: ${cutLenCm.toFixed(1)} cm (${(cutLenCm / 100).toFixed(2)} m) × ${rollWCm} cm`;
  info.append(dimsSpan, doc.createTextNode('  ·  Includes 10 × 10 cm (100 × 100 mm) 1:1 Ruler Check  ·  Set Print Scale to "100% / Actual Size"'));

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
  if (showToast) showToast(`Opened 1:1 Print preview (${cutLenCm.toFixed(1)} × ${rollWCm} cm)`);
}

export function buildMarkerPreviewSVGString(r, { scale = 2.2, showLabels = true, darkMode = false, showGrid = false } = {}) {
  const cutLenCm = Math.max(1, Number(r.markerLengthCm) || 0);
  const rollWCm = Math.max(1, Number(r.rollWidthCm) || 150);
  const selvCm = Math.max(0, Number(r.selvageCm) || 0);
  const padL = showGrid ? 52 : 42, padT = 28, padR = 88, padB = 18;
  const displayLenCm = Math.max(80, Math.ceil(cutLenCm + 12));
  const rollWpx = displayLenCm * scale;
  const rollHpx = rollWCm * scale;
  const svgW = Math.max(520, padL + rollWpx + padR);
  const svgH = padT + rollHpx + padB;
  const selvPx = selvCm * scale;

  const canvasBg = darkMode ? '#111111' : '#ffffff';
  const rollBg = darkMode ? '#1c1c1c' : '#f1f5f9';
  const rollStroke = darkMode ? '#525252' : '#334155';
  const selvFill = darkMode ? '#2b2b2b' : '#cbd5e1';
  const selvLine = darkMode ? '#525252' : '#64748b';
  const axisText = darkMode ? '#d4d4d4' : '#1e293b';
  const pieceText = darkMode ? '#fafafa' : '#090d16';
  const fillOpacity = darkMode ? '0.32' : '0.24';
  const gridMinor = darkMode ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
  const gridMajor = darkMode ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.22)';

  let body = `<rect x="0" y="0" width="${svgW.toFixed(1)}" height="${svgH.toFixed(1)}" fill="${canvasBg}"/>`;
  body += `<rect x="${padL}" y="${padT}" width="${rollWpx.toFixed(1)}" height="${rollHpx.toFixed(1)}" fill="${rollBg}" stroke="${rollStroke}" stroke-width="1.4" rx="3"/>`;
  if (selvPx > 0) {
    body += `<rect x="${padL}" y="${padT}" width="${rollWpx.toFixed(1)}" height="${selvPx.toFixed(1)}" fill="${selvFill}" fill-opacity="0.7"/>`;
    body += `<rect x="${padL}" y="${(padT + rollHpx - selvPx).toFixed(1)}" width="${rollWpx.toFixed(1)}" height="${selvPx.toFixed(1)}" fill="${selvFill}" fill-opacity="0.7"/>`;
    body += `<line x1="${padL}" y1="${(padT + selvPx).toFixed(1)}" x2="${(padL + rollWpx).toFixed(1)}" y2="${(padT + selvPx).toFixed(1)}" stroke="${selvLine}" stroke-dasharray="4 3" stroke-width="1"/>`;
    body += `<line x1="${padL}" y1="${(padT + rollHpx - selvPx).toFixed(1)}" x2="${(padL + rollWpx).toFixed(1)}" y2="${(padT + rollHpx - selvPx).toFixed(1)}" stroke="${selvLine}" stroke-dasharray="4 3" stroke-width="1"/>`;
  }
  if (showGrid) {
    for (let cm = 10; cm < displayLenCm; cm += 10) {
      const x = padL + cm * scale;
      const isMajor = cm % 50 === 0;
      body += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${(padT + rollHpx).toFixed(1)}" stroke="${isMajor ? gridMajor : gridMinor}" stroke-width="${isMajor ? '1' : '0.7'}"${isMajor ? '' : ' stroke-dasharray="2 3"'}/>`;
    }
    for (let cm = 10; cm < rollWCm; cm += 10) {
      const y = padT + cm * scale;
      const isMajor = cm % 50 === 0;
      body += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${(padL + rollWpx).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${isMajor ? gridMajor : gridMinor}" stroke-width="${isMajor ? '1' : '0.7'}"${isMajor ? '' : ' stroke-dasharray="2 3"'}/>`;
    }
    for (let cm = 0; cm <= rollWCm; cm += 25) {
      const y = padT + cm * scale;
      body += `<line x1="${padL - 5}" y1="${y.toFixed(1)}" x2="${padL}" y2="${y.toFixed(1)}" stroke="${rollStroke}" stroke-width="0.9"/>`;
      body += `<text x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="9" font-weight="600" fill="${axisText}">${cm}</text>`;
    }
  }
  for (let cm = 0; cm <= displayLenCm; cm += 50) {
    const x = padL + cm * scale;
    body += `<line x1="${x.toFixed(1)}" y1="${padT - 5}" x2="${x.toFixed(1)}" y2="${padT}" stroke="${rollStroke}" stroke-width="1"/>`;
    body += `<text x="${x.toFixed(1)}" y="${padT - 8}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="${axisText}">${cm === 0 ? '0' : (cm / 100).toFixed(1) + 'm'}</text>`;
  }
  if (!showGrid) {
    body += `<text x="${padL - 6}" y="${(padT + rollHpx / 2 + 4).toFixed(1)}" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="10" font-weight="600" fill="${axisText}">${rollWCm}cm</text>`;
  }

  if (cutLenCm > 0) {
    const cutX = padL + cutLenCm * scale;
    const cutLabel = `${cutLenCm.toFixed(1)} cm (${(cutLenCm / 100).toFixed(2)} m)`;
    const badgeW = Math.max(88, cutLabel.length * 6.4 + 12);
    body += `<line x1="${cutX.toFixed(1)}" y1="${padT - 4}" x2="${cutX.toFixed(1)}" y2="${(padT + rollHpx + 4).toFixed(1)}" stroke="#dc2626" stroke-width="1.8" stroke-dasharray="5 3"/>`;
    body += `<rect x="${(cutX + 4).toFixed(1)}" y="${(padT + 4).toFixed(1)}" width="${badgeW.toFixed(1)}" height="18" rx="4" fill="#dc2626"/>`;
    body += `<text x="${(cutX + 4 + badgeW / 2).toFixed(1)}" y="${(padT + 16).toFixed(1)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" font-weight="700" fill="#ffffff">${escapeXml(cutLabel)}</text>`;
  }

  const previewProducts = [...new Set((r.placed || []).map(it => it?.pattern?.product).filter(Boolean))];
  for (const item of (r.placed || [])) {
    const p = item.pattern;
    if (!p) continue;
    const pts = transformPoly(p.poly, p.widthCm, p.heightCm, item.angle, Boolean(item.mirror));
    const { w: rotW, h: rotH } = getRotatedDims(p.widthCm, p.heightCm, item.angle);
    const d = polyToSmoothSvgPath(
      pts.map(([x, y]) => [padL + (item.xCm + x) * scale, padT + (item.yCm + selvCm + y) * scale]),
      2
    );
    const col = getSafeColor(p.product ? getProductColor(p.product, previewProducts) : p.color);
    body += `<path d="${d}" fill="${col}" fill-opacity="${fillOpacity}" stroke="${col}" stroke-width="1.4" stroke-linejoin="round"/>`;
    const dirMark = resolveLiveDirectionMark(p);
    if (dirMark) {
      body += buildDirectionMarkSvg(
        dirMark,
        padL + item.xCm * scale,
        padT + (item.yCm + selvCm) * scale,
        p.widthCm * scale,
        p.heightCm * scale,
        item.angle,
        Boolean(item.mirror),
        { color: darkMode ? '#fbbf24' : '#dc2626' }
      );
    }

    if (showLabels) {
      const cx = padL + (item.xCm + rotW / 2) * scale;
      const cy = padT + (item.yCm + selvCm + rotH / 2) * scale;
      const boxW = rotW * scale;
      const boxH = rotH * scale;
      if (boxW >= 28 && boxH >= 16) {
        const fs = Math.max(8, Math.min(11, boxH * 0.34, boxW / 6.5));
        const label = escapeXml(String(p.name || p.product || p.id || '').slice(0, Math.max(4, Math.floor(boxW / (fs * 0.62)))));
        body += `<text x="${cx.toFixed(1)}" y="${(cy + fs * 0.35).toFixed(1)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="${fs.toFixed(1)}" font-weight="600" fill="${pieceText}">${label}</text>`;
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW.toFixed(1)} ${svgH.toFixed(1)}" style="width:100%;height:auto;display:block;">${body}</svg>`;
}

export function printSavedNestSheet(savedRecord, showToast) {
  const r = savedRecord?.result;
  if (!r || !Array.isArray(r.placed) || r.placed.length === 0) {
    if (showToast) showToast('Saved nesting result has no placed pieces to print');
    return;
  }

  const win = window.open('', '_blank', 'width=1160,height=820');
  if (!win) {
    if (showToast) showToast('Pop-up blocked — please allow pop-ups to print');
    return;
  }

  const doc = win.document;
  const savedName = String(savedRecord.name || r.label || 'Saved Nesting');
  const savedDate = String(savedRecord.savedDate || '');
  const notes = String(savedRecord.notes || '').trim();
  const cutLenCm = Number(r.markerLengthCm) || 0;
  const cutLenM = cutLenCm / 100;
  const totalRollM = (Number(r.totalRollLengthCm) || cutLenCm * (Number(r.layers) || 1)) / 100;
  const layers = Number(r.layers) || 1;
  const util = Number(r.utilization) || 0;
  const waste = Number(r.waste) || 0;
  const wc = calculateWeightCost({
    markerLengthCm: cutLenCm,
    layers,
    metersPerKg: Number(r.metersPerKg) || state.metersPerKg,
    costPerKg: Number(r.costPerKg) || state.costPerKg,
    unitsCut: Number(r.unitsCut) || 0,
    utilization: util,
  });

  doc.title = `${savedName}${savedDate ? ` (${savedDate})` : ''} — Nestor Cutting Sheet`;

  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Inter, system-ui, -apple-system, sans-serif; background: #f1f5f9; color: #0f172a; }
    .toolbar {
      position: sticky; top: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 12px 18px; background: #0f172a; color: #f8fafc; font-size: 13px;
    }
    .toolbar-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .toolbar button {
      border: 0; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 12.5px;
    }
    .btn-primary { background: #2563eb; color: #fff; }
    .btn-primary:hover { background: #1d4ed8; }
    .btn-secondary { background: #334155; color: #f8fafc; }
    .btn-secondary:hover { background: #475569; }
    .sheet {
      max-width: 1080px; margin: 20px auto; background: #fff; border-radius: 14px;
      padding: 24px; box-shadow: 0 4px 18px rgba(15, 23, 42, 0.08);
    }
    .sheet-header {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 16px;
      border-bottom: 2px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px;
    }
    .sheet-title { font-size: 20px; font-weight: 700; margin: 0 0 4px 0; }
    .sheet-sub { font-size: 12.5px; color: #475569; margin: 0; }
    .date-badge {
      background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe;
      padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; white-space: nowrap;
    }
    .kpis {
      display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 16px;
    }
    .kpi {
      border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 12px; background: #f8fafc;
    }
    .kpi-label { font-size: 11px; color: #64748b; margin-bottom: 3px; }
    .kpi-val { font-size: 16px; font-weight: 700; color: #0f172a; }
    .kpi-sub { font-size: 10.5px; color: #64748b; margin-top: 2px; }
    .notes-box {
      border: 1.5px solid #fde68a; background: #fffbeb; border-radius: 10px;
      padding: 12px 14px; margin-bottom: 16px;
    }
    .notes-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #92400e; margin-bottom: 4px; }
    .notes-body { font-size: 13px; color: #451a03; white-space: pre-wrap; line-height: 1.5; margin: 0; }
    .marker-wrap {
      border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px; background: #fff;
    }
    @page { size: landscape; margin: 10mm; }
    @media print {
      body { background: #fff; }
      .toolbar { display: none !important; }
      .sheet { margin: 0; padding: 0; max-width: none; box-shadow: none; border-radius: 0; }
    }
  `;
  doc.head.appendChild(style);

  const toolbar = doc.createElement('div');
  toolbar.className = 'toolbar';
  const tbInfo = doc.createElement('div');
  tbInfo.textContent = `${savedName}${savedDate ? ` · ${savedDate}` : ''} · ${cutLenCm.toFixed(1)} × ${r.rollWidthCm} cm · ${layers} layers`;
  const tbActions = doc.createElement('div');
  tbActions.className = 'toolbar-actions';

  const btnPrintSheet = doc.createElement('button');
  btnPrintSheet.type = 'button';
  btnPrintSheet.className = 'btn-primary';
  btnPrintSheet.textContent = 'Print Cutting Sheet';
  btnPrintSheet.addEventListener('click', () => win.print());

  const btnPrint1to1 = doc.createElement('button');
  btnPrint1to1.type = 'button';
  btnPrint1to1.className = 'btn-secondary';
  btnPrint1to1.textContent = 'Open 1:1 Actual Size Print';
  btnPrint1to1.addEventListener('click', () => {
    printMarker1to1(showToast, r, { name: savedName, savedDate, notes });
  });

  tbActions.append(btnPrintSheet, btnPrint1to1);
  toolbar.append(tbInfo, tbActions);

  const sheet = doc.createElement('div');
  sheet.className = 'sheet';

  const header = doc.createElement('div');
  header.className = 'sheet-header';
  const headerLeft = doc.createElement('div');
  const h1 = doc.createElement('h1');
  h1.className = 'sheet-title';
  h1.setAttribute('dir', 'auto');
  h1.textContent = savedName;
  const sub = doc.createElement('p');
  sub.className = 'sheet-sub';
  sub.textContent = `${r.label || r.groupKey || 'Marker'} · Roll ${r.rollWidthCm} cm (Selvage ${r.selvageCm ?? 0} cm) · ${r.placed.length} pieces / lay${r.setsSummary ? ` · ${r.setsSummary}` : ''}`;
  headerLeft.append(h1, sub);
  header.appendChild(headerLeft);
  if (savedDate) {
    const badge = doc.createElement('span');
    badge.className = 'date-badge';
    badge.textContent = `Date: ${savedDate}`;
    header.appendChild(badge);
  }
  sheet.appendChild(header);

  const kpis = doc.createElement('div');
  kpis.className = 'kpis';
  const kpiData = [
    { label: '1-Layer Marker', val: `${cutLenM.toFixed(2)} m`, sub: `${cutLenCm.toFixed(1)} × ${r.rollWidthCm} cm` },
    { label: 'Layers & Units', val: `${layers} layers`, sub: `${r.unitsCut || 0} units cut` },
    { label: 'Total Roll Needed', val: `${totalRollM.toFixed(2)} m`, sub: `${wc.totalWeightKg.toFixed(2)} kg total` },
    { label: 'Utilization / Waste', val: `${util.toFixed(1)}%`, sub: `Waste: ${waste.toFixed(1)}%` },
    { label: 'Est. Cost', val: `${Math.round(wc.totalCostEgp).toLocaleString()} EGP`, sub: `${wc.costPerUnit.toFixed(1)} EGP / unit` },
  ];
  for (const item of kpiData) {
    const box = doc.createElement('div');
    box.className = 'kpi';
    const l = doc.createElement('div'); l.className = 'kpi-label'; l.textContent = item.label;
    const v = doc.createElement('div'); v.className = 'kpi-val'; v.textContent = item.val;
    const s = doc.createElement('div'); s.className = 'kpi-sub'; s.textContent = item.sub;
    box.append(l, v, s);
    kpis.appendChild(box);
  }
  sheet.appendChild(kpis);

  if (notes) {
    const notesBox = doc.createElement('div');
    notesBox.className = 'notes-box';
    const nt = doc.createElement('div');
    nt.className = 'notes-title';
    nt.textContent = 'Notes';
    const nb = doc.createElement('p');
    nb.className = 'notes-body';
    nb.setAttribute('dir', 'auto');
    nb.textContent = notes;
    notesBox.append(nt, nb);
    sheet.appendChild(notesBox);
  }

  const markerWrap = doc.createElement('div');
  markerWrap.className = 'marker-wrap';
  const svgStr = buildMarkerPreviewSVGString(r, { scale: 2.2, showLabels: true, showGrid: Boolean(state.showRulerGrid) });
  const parsedSvg = new DOMParser().parseFromString(svgStr, 'image/svg+xml');
  if (parsedSvg.documentElement && parsedSvg.documentElement.nodeName.toLowerCase() === 'svg') {
    markerWrap.appendChild(doc.importNode(parsedSvg.documentElement, true));
  }
  sheet.appendChild(markerWrap);

  doc.body.replaceChildren(toolbar, sheet);
  if (showToast) showToast(`Opened print sheet for "${savedName}"`);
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
  const addText = (xCm, yCm, heightMm, text, layer) => {
    lines.push(
      '0', 'TEXT', '8', layer,
      '10', (xCm * 10).toFixed(2),
      '20', ((r.rollWidthCm - yCm) * 10).toFixed(2),
      '40', heightMm.toFixed(2),
      '1', String(text).replace(/[\r\n]+/g, ' ')
    );
  };

  addPoly([[0, 0], [r.markerLengthCm, 0], [r.markerLengthCm, r.rollWidthCm], [0, r.rollWidthCm]], 'ROLL_BOUNDARY');
  // 100 × 100 mm (10 × 10 cm) 1:1 scale verification square right outside the cut line
  const checkX = r.markerLengthCm + 3;
  addPoly([[checkX, 0], [checkX + 10, 0], [checkX + 10, 10], [checkX, 10]], 'SCALE_CHECK_100MM');
  addText(0, -3, 18, `FINAL CUT: ${r.markerLengthCm.toFixed(1)} cm x ${r.rollWidthCm} cm (SCALE 1:1 mm)`, 'DIMENSIONS');
  addText(checkX, 12.5, 12, '1:1 SCALE CHECK 100x100mm (10x10cm)', 'DIMENSIONS');

  for (const item of r.placed) {
    const pts = transformPoly(item.pattern.poly, item.pattern.widthCm, item.pattern.heightCm, item.angle, Boolean(item.mirror))
      .map(([x, y]) => [item.xCm + x, item.yCm + r.selvageCm + y]);
    addPoly(pts, item.pattern.id);
    const dirMark = resolveLiveDirectionMark(item.pattern);
    if (dirMark) {
      const arr = getDirectionMarkArrow(dirMark, item.pattern.widthCm, item.pattern.heightCm, item.angle, Boolean(item.mirror));
      if (arr) {
        const ox = item.xCm;
        const oy = item.yCm + r.selvageCm;
        addPoly([[ox + arr.x1, oy + arr.y1], [ox + arr.x2, oy + arr.y2]], 'DIRECTION_MARK');
        addPoly([[ox + arr.x2, oy + arr.y2], [ox + arr.wing1[0], oy + arr.wing1[1]], [ox + arr.wing2[0], oy + arr.wing2[1]]], 'DIRECTION_MARK');
      }
    }
  }
  lines.push('0', 'ENDSEC', '0', 'EOF');
  downloadBlob(
    lines.join('\n'),
    `marker_${r.groupKey.replace(/\W+/g, '_')}_${r.markerLengthCm.toFixed(1)}x${r.rollWidthCm}cm_${r.layers}layers_1to1.dxf`,
    'application/dxf'
  );
  showToast(`Exported 1:1 DXF (${r.markerLengthCm.toFixed(1)} × ${r.rollWidthCm} cm + 100×100 mm check)`);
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

  const d = polyToSmoothSvgPath(pts.map(([x, y]) => [offsetX + x, padTop + y]), 3);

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
  ${part.directionMark ? buildDirectionMarkSvg(part.directionMark, offsetX, padTop, wCm, hCm, 0, false, { color: '#dc2626', strokeWidth: 0.18 }) : ''}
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

function layoutWholeProductUnitCopies(productName, gapCm = 1.5) {
  const parts = state.patterns.filter(p => p.product === productName);
  if (parts.length === 0) return null;

  // Expand every part by its qtyPerUnit (e.g., 2, 3, or any N copies)
  const expanded = [];
  parts.forEach((part, partIdx) => {
    const qty = Math.max(1, parseInt(part.qtyPerUnit || 1, 10) || 1);
    const { pts, wCm, hCm } = getPartCmPoints(part);
    for (let copyNo = 1; copyNo <= qty; copyNo++) {
      expanded.push({
        part,
        partNo: partIdx + 1,
        copyNo,
        qty,
        pts,
        wCm,
        hCm,
      });
    }
  });

  // Compute a clean shelf layout width (aim for a balanced sheet width around 140-180 cm or widest part)
  const maxPartW = Math.max(...expanded.map(e => e.wCm), 20);
  const totalArea = expanded.reduce((s, e) => s + (e.wCm + gapCm) * (e.hCm + gapCm), 0);
  const targetRowW = Math.max(maxPartW, Math.min(180, Math.max(90, Math.sqrt(totalArea * 1.45))));

  const placed = [];
  let curX = 0;
  let curY = 0;
  let rowH = 0;
  let usedW = 0;

  for (const item of expanded) {
    if (curX > 0 && curX + item.wCm > targetRowW + 1e-6) {
      curX = 0;
      curY += rowH + gapCm;
      rowH = 0;
    }
    placed.push({ ...item, xCm: curX, yCm: curY });
    curX += item.wCm + gapCm;
    if (curX - gapCm > usedW) usedW = curX - gapCm;
    if (item.hCm > rowH) rowH = item.hCm;
  }

  const usedH = curY + rowH;
  return { parts, placed, usedW, usedH };
}

function buildWholeProductUnitSVG1to1(productName) {
  const layout = layoutWholeProductUnitCopies(productName, 1.5);
  if (!layout) return null;

  const { parts, placed, usedW, usedH } = layout;
  const padL = 2.0;
  const padT = 4.2;
  const padR = 13.0; // room for 10x10cm 1:1 scale check box
  const padB = 2.0;
  const totalW = Math.max(24, padL + usedW + padR);
  const totalH = Math.max(16, padT + Math.max(usedH, 12) + padB);

  const title = escapeXml(
    `${productName} — WHOLE PRODUCT SET (1 Unit: ${placed.length} cuts from ${parts.length} parts)  |  Sheet: ${usedW.toFixed(1)} × ${usedH.toFixed(1)} cm  |  SCALE 1:1`
  );

  let body = `<rect x="0" y="0" width="${totalW.toFixed(2)}" height="${totalH.toFixed(2)}" fill="#ffffff"/>\n`;
  body += `<text x="${padL.toFixed(2)}" y="2.2" font-family="Inter, Arial, sans-serif" font-size="1.25" font-weight="700" fill="#0f172a">${title}</text>\n`;
  body += `<rect x="${padL.toFixed(2)}" y="${padT.toFixed(2)}" width="${usedW.toFixed(2)}" height="${usedH.toFixed(2)}" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.12" stroke-dasharray="0.8 0.6"/>\n`;

  // 10 x 10 cm (100 x 100 mm) 1:1 scale check box in right margin
  const boxX = padL + usedW + 1.8;
  const boxY = padT;
  body += `<g id="scale-check-10cm">\n`;
  body += `  <rect x="${boxX.toFixed(2)}" y="${boxY.toFixed(2)}" width="10" height="10" fill="#f8fafc" stroke="#0f172a" stroke-width="0.16"/>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 4.2).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.0" font-weight="700" fill="#0f172a">1:1 SCALE</text>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 6.0).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="1.1" font-weight="700" fill="#dc2626">10 × 10 cm</text>\n`;
  body += `  <text x="${(boxX + 5).toFixed(2)}" y="${(boxY + 7.6).toFixed(2)}" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="0.8" fill="#475569">100 × 100 mm</text>\n`;
  body += `</g>\n`;

  for (const item of placed) {
    const ox = padL + item.xCm;
    const oy = padT + item.yCm;
    const d = polyToSmoothSvgPath(item.pts.map(([x, y]) => [ox + x, oy + y]), 2);
    const cx = ox + item.wCm / 2;
    const cy = oy + item.hCm / 2;
    const copyTag = item.qty > 1 ? ` (${item.copyNo}/${item.qty})` : '';
    const line1 = `${productName} #${item.partNo}${copyTag}`;
    const line2 = `${item.part.name || item.part.id} · ${item.part.fabric || ''}`;
    const line3 = `${item.wCm.toFixed(1)}×${item.hCm.toFixed(1)} cm`;

    body += `<g>\n`;
    body += `  <path d="${d}" fill="#eff6ff" fill-opacity="0.45" stroke="#2563eb" stroke-width="0.16" stroke-linejoin="round"/>\n`;
    if (item.part.directionMark) {
      body += `  ${buildDirectionMarkSvg(item.part.directionMark, ox, oy, item.wCm, item.hCm, 0, false, { color: '#dc2626', strokeWidth: 0.22 })}\n`;
    }
    const rotateLabel = item.hCm > item.wCm * 1.65 && item.hCm > 8;
    const availW = rotateLabel ? item.hCm : item.wCm;
    const availH = rotateLabel ? item.wCm : item.hCm;
    if (availW >= 4 && availH >= 2.2) {
      const tf = rotateLabel ? ` transform="rotate(-90 ${cx.toFixed(2)} ${cy.toFixed(2)})"` : '';
      const fs1 = Math.max(0.75, Math.min(1.8, availW / 11, availH / 4.2));
      const fs2 = Math.max(0.65, Math.min(1.3, fs1 * 0.78));
      body += `  <g${tf} font-family="Inter, Arial, sans-serif">\n`;
      if (availH >= 5.5) {
        body += `    <text x="${cx.toFixed(2)}" y="${(cy - fs2 * 0.7).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${escapeXml(line1)}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 0.45).toFixed(2)}" text-anchor="middle" font-size="${fs2.toFixed(2)}" fill="#334155">${escapeXml(line2.slice(0, 28))}</text>\n`;
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs2 * 1.65).toFixed(2)}" text-anchor="middle" font-size="${(fs2 * 0.9).toFixed(2)}" fill="#475569">${escapeXml(line3)}</text>\n`;
      } else {
        body += `    <text x="${cx.toFixed(2)}" y="${(cy + fs1 * 0.35).toFixed(2)}" text-anchor="middle" font-size="${fs1.toFixed(2)}" font-weight="700" fill="#0f172a">${escapeXml(`${line1} · ${line3}`)}</text>\n`;
      }
      body += `  </g>\n`;
    }
    body += `</g>\n`;
  }

  const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${totalW.toFixed(2)}cm" height="${totalH.toFixed(2)}cm" viewBox="0 0 ${totalW.toFixed(2)} ${totalH.toFixed(2)}">\n${body}</svg>`;
  return { svgText, totalCuts: placed.length, uniqueParts: parts.length, usedW, usedH };
}

export function exportWholeProductUnitSVG1to1(productName, showToast) {
  const built = buildWholeProductUnitSVG1to1(productName);
  if (!built) {
    if (showToast) showToast('No pattern parts to export');
    return;
  }
  const safeProd = sanitizeFilename(productName, 'product');
  downloadBlob(
    built.svgText,
    `${safeProd}_WHOLE_UNIT_${built.totalCuts}cuts_1to1.svg`,
    'image/svg+xml'
  );
  if (showToast) {
    showToast(`Extracted whole ${productName} unit (${built.totalCuts} cuts from ${built.uniqueParts} parts) as 1:1 SVG`);
  }
}

export function exportWholeProductUnitDXF1to1(productName, showToast) {
  const layout = layoutWholeProductUnitCopies(productName, 1.5);
  if (!layout) {
    if (showToast) showToast('No pattern parts to export');
    return;
  }
  const { parts, placed, usedW, usedH } = layout;
  const lines = ['0', 'SECTION', '2', 'ENTITIES'];
  const addPoly = (pts, layer) => {
    lines.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1');
    for (const [x, y] of pts) {
      lines.push('0', 'VERTEX', '8', layer, '10', (x * 10).toFixed(2), '20', ((usedH - y) * 10).toFixed(2));
    }
    lines.push('0', 'SEQEND');
  };
  const addText = (xCm, yCm, heightMm, text, layer) => {
    lines.push(
      '0', 'TEXT', '8', layer,
      '10', (xCm * 10).toFixed(2),
      '20', ((usedH - yCm) * 10).toFixed(2),
      '40', heightMm.toFixed(2),
      '1', String(text).replace(/[\r\n]+/g, ' ')
    );
  };

  // 100 x 100 mm (10 x 10 cm) scale check square
  const checkX = usedW + 2.5;
  addPoly([[checkX, 0], [checkX + 10, 0], [checkX + 10, 10], [checkX, 10]], 'SCALE_CHECK_100MM');
  addText(checkX, 12.0, 12, '1:1 SCALE CHECK 100x100mm', 'DIMENSIONS');
  addText(0, -2.5, 16, `${productName} WHOLE UNIT (${placed.length} cuts from ${parts.length} parts) SCALE 1:1 mm`, 'DIMENSIONS');

  for (const item of placed) {
    const worldPts = item.pts.map(([x, y]) => [item.xCm + x, item.yCm + y]);
    const layer = sanitizeFilename(item.part.id || `PART_${item.partNo}`, 'PART');
    addPoly(worldPts, layer);
    if (item.part.directionMark) {
      const arr = getDirectionMarkArrow(item.part.directionMark, item.wCm, item.hCm, 0, false);
      if (arr) {
        addPoly([[item.xCm + arr.x1, item.yCm + arr.y1], [item.xCm + arr.x2, item.yCm + arr.y2]], 'DIRECTION_MARK');
        addPoly([[item.xCm + arr.x2, item.yCm + arr.y2], [item.xCm + arr.wing1[0], item.yCm + arr.wing1[1]], [item.xCm + arr.wing2[0], item.yCm + arr.wing2[1]]], 'DIRECTION_MARK');
      }
    }
    const copyTag = item.qty > 1 ? ` (${item.copyNo}/${item.qty})` : '';
    addText(item.xCm + 1.0, item.yCm + Math.min(item.hCm / 2, 4.0), 10, `${item.part.name || item.part.id}${copyTag} ${item.wCm}x${item.hCm}cm`, 'LABELS');
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  const safeProd = sanitizeFilename(productName, 'product');
  downloadBlob(
    lines.join('\n'),
    `${safeProd}_WHOLE_UNIT_${placed.length}cuts_1to1.dxf`,
    'application/dxf'
  );
  if (showToast) {
    showToast(`Extracted whole ${productName} unit (${placed.length} cuts from ${parts.length} parts) as 1:1 DXF`);
  }
}

export function printWholeProductUnit1to1(productName, showToast) {
  const built = buildWholeProductUnitSVG1to1(productName);
  if (!built) {
    if (showToast) showToast('No pattern parts to print');
    return;
  }
  const win = window.open('', '_blank', 'width=1100,height=780');
  if (!win) {
    if (showToast) showToast('Pop-up blocked — allow pop-ups or download Whole Unit 1:1 SVG');
    return;
  }
  const doc = win.document;
  doc.title = `1:1 Whole Product Print — ${productName} (${built.totalCuts} cuts)`;
  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Inter, system-ui, -apple-system, sans-serif; background: #f1f5f9; }
    .toolbar {
      position: sticky; top: 0; left: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 12px 16px; background: #0f172a; color: #f8fafc; font-size: 13px;
    }
    .toolbar button {
      background: #2563eb; color: #fff; border: 0; border-radius: 8px;
      padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 13px;
    }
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
  info.textContent = `Whole Product 1:1 Print: ${productName} (${built.totalCuts} cuts from ${built.uniqueParts} parts) · Set Print Scale to "100% / Actual Size"`;
  const printBtn = doc.createElement('button');
  printBtn.type = 'button';
  printBtn.textContent = 'Print / Save 1:1 PDF';
  printBtn.addEventListener('click', () => win.print());
  toolbar.append(info, printBtn);

  const stage = doc.createElement('div');
  stage.className = 'stage';
  const parsedSvg = new DOMParser().parseFromString(built.svgText, 'image/svg+xml');
  if (parsedSvg.documentElement && parsedSvg.documentElement.nodeName.toLowerCase() === 'svg') {
    stage.appendChild(doc.importNode(parsedSvg.documentElement, true));
  }
  doc.body.replaceChildren(toolbar, stage);
  if (showToast) showToast(`Opened 1:1 Whole Product print preview for ${productName} (${built.totalCuts} cuts)`);
}
