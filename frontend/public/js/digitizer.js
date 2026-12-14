import { state } from './state.js?v=20261214d';

let loadedDigImg = null;

export function setDigitizerImage(img) {
  loadedDigImg = img;
  processDigitizerPhoto();
}

export function processDigitizerPhoto() {
  if (!loadedDigImg) return;
  const canvas = document.getElementById('dig-canvas');
  const ctx = canvas.getContext('2d');
  const maxDim = 320;
  const ratio = Math.min(maxDim / loadedDigImg.width, maxDim / loadedDigImg.height, 1);
  const w = Math.round(loadedDigImg.width * ratio);
  const h = Math.round(loadedDigImg.height * ratio);
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(loadedDigImg, 0, 0, w, h);

  const thresh = parseInt(document.getElementById('dig-thresh').value, 10);
  document.getElementById('dig-thresh-val').textContent = thresh;

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const bin = new Uint8Array(w * h);
  let minX = w, maxX = 0, minY = h, maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 0 ? ((mx - mn) / mx) * 255 : 0;
      const score = (0.299 * r + 0.587 * g + 0.114 * b) - 0.5 * sat;
      if (score >= thresh) {
        bin[y * w + x] = 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX > minX + 6 && maxY > minY + 6) {
    const bw = maxX - minX;
    const bh = maxY - minY;
    const steps = 14;
    const topPts = [];
    const botPts = [];
    for (let s = 0; s <= steps; s++) {
      const x = Math.round(minX + (s / steps) * bw);
      let ty = -1, by = -1;
      for (let y = minY; y <= maxY; y++) if (bin[y * w + x]) { ty = y; break; }
      for (let y = maxY; y >= minY; y--) if (bin[y * w + x]) { by = y; break; }
      if (ty !== -1 && by !== -1) {
        topPts.push([x, ty]);
        botPts.push([x, by]);
      }
    }
    const rawPoly = [...topPts, ...botPts.reverse()];
    if (rawPoly.length >= 4) {
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      rawPoly.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.stroke();

      state.digitizerPoly = rawPoly.map(([x, y]) => [
        Number(((x - minX) / bw).toFixed(3)),
        Number(((y - minY) / bh).toFixed(3))
      ]);
    }
  }
}
