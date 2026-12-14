import { state } from './state.js?v=20261214b';
import { transformPoly, getRotatedDims } from './nesting-engine.js?v=20261214b';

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
