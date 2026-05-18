// Lightweight in-browser G-code previewer. Parses extrude moves into
// per-layer polylines, renders the active layer on a 2D canvas with a
// faint trail of earlier layers. Designed for FFF G-code from Orca.

class GcodeViewer {
  constructor(canvas, controls) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.layers = [];
    this.activeLayer = 0;
    this.bbox = null;
    this.pan = { x: 0, y: 0 };
    this.scale = 1;
    this._bindGestures();
  }

  parse(text) {
    const layers = [];
    let current = { z: 0, moves: [] };
    let x = 0, y = 0, z = 0, e = 0;
    let absolute = true, absoluteE = true;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const lines = text.split("\n");
    let zLast = 0;
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const semi = rawLine.indexOf(";");
      const line = (semi >= 0 ? rawLine.slice(0, semi) : rawLine).trim();
      if (!line) continue;
      const parts = line.split(/\s+/);
      const cmd = parts[0].toUpperCase();
      if (cmd === "G90") { absolute = true; continue; }
      if (cmd === "G91") { absolute = false; continue; }
      if (cmd === "M82") { absoluteE = true; continue; }
      if (cmd === "M83") { absoluteE = false; continue; }
      if (cmd === "G92") {
        for (const p of parts.slice(1)) {
          const a = p[0].toUpperCase(), v = parseFloat(p.slice(1));
          if (!isFinite(v)) continue;
          if (a === "X") x = v;
          else if (a === "Y") y = v;
          else if (a === "Z") z = v;
          else if (a === "E") e = v;
        }
        continue;
      }
      if (cmd !== "G0" && cmd !== "G1") continue;
      let nx = x, ny = y, nz = z, ne = e, hasE = false;
      for (const p of parts.slice(1)) {
        const a = p[0].toUpperCase(), v = parseFloat(p.slice(1));
        if (!isFinite(v)) continue;
        if (a === "X") nx = absolute ? v : x + v;
        else if (a === "Y") ny = absolute ? v : y + v;
        else if (a === "Z") nz = absolute ? v : z + v;
        else if (a === "E") {
          ne = absoluteE ? v : e + v;
          hasE = true;
        }
      }
      const extruding = hasE && ne > e + 1e-6;
      if (nz !== zLast) {
        if (current.moves.length) layers.push(current);
        current = { z: nz, moves: [] };
        zLast = nz;
      }
      if (extruding && (nx !== x || ny !== y)) {
        current.moves.push([x, y, nx, ny]);
        if (nx < minX) minX = nx; if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny; if (ny > maxY) maxY = ny;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      x = nx; y = ny; z = nz; e = ne;
    }
    if (current.moves.length) layers.push(current);
    this.layers = layers;
    this.bbox = isFinite(minX)
      ? { minX, minY, maxX, maxY }
      : { minX: 0, minY: 0, maxX: 235, maxY: 230 };
    this.activeLayer = Math.max(0, layers.length - 1);
    this.fit();
    return layers.length;
  }

  fit() {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch || !this.bbox) return;
    const bw = (this.bbox.maxX - this.bbox.minX) || 1;
    const bh = (this.bbox.maxY - this.bbox.minY) || 1;
    const margin = 20;
    this.scale = Math.min((cw - margin * 2) / bw, (ch - margin * 2) / bh);
    this.pan.x = cw / 2 - ((this.bbox.minX + this.bbox.maxX) / 2) * this.scale;
    this.pan.y = ch / 2 + ((this.bbox.minY + this.bbox.maxY) / 2) * this.scale;
    this.draw();
  }

  _project(x, y) {
    return [x * this.scale + this.pan.x, -y * this.scale + this.pan.y];
  }

  setLayer(idx) {
    this.activeLayer = Math.max(0, Math.min(this.layers.length - 1, idx));
    this.draw();
  }

  draw() {
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (this.canvas.width !== cw * dpr || this.canvas.height !== ch * dpr) {
      this.canvas.width = cw * dpr;
      this.canvas.height = ch * dpr;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    if (!this.layers.length) return;

    // Bed outline
    if (this.bbox) {
      const [x0, y0] = this._project(this.bbox.minX, this.bbox.maxY);
      const [x1, y1] = this._project(this.bbox.maxX, this.bbox.minY);
      ctx.strokeStyle = "rgba(140,160,200,0.25)";
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }

    // Previous layers as faint trail
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = "rgba(140,160,200,0.18)";
    const start = Math.max(0, this.activeLayer - 6);
    for (let li = start; li < this.activeLayer; li++) {
      const layer = this.layers[li];
      ctx.beginPath();
      for (const [a, b, c, d] of layer.moves) {
        const [x0, y0] = this._project(a, b);
        const [x1, y1] = this._project(c, d);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
    }

    // Active layer in accent
    const layer = this.layers[this.activeLayer];
    if (layer) {
      ctx.strokeStyle = "#4cc2ff";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const [a, b, c, d] of layer.moves) {
        const [x0, y0] = this._project(a, b);
        const [x1, y1] = this._project(c, d);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
    }
  }

  _bindGestures() {
    const c = this.canvas;
    let pinch = null;
    let drag = null;

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    c.addEventListener("pointermove", (e) => {
      if (drag && drag.id === e.pointerId) {
        this.pan.x += e.clientX - drag.x;
        this.pan.y += e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        this.draw();
      }
    });
    c.addEventListener("pointerup", () => { drag = null; });
    c.addEventListener("pointercancel", () => { drag = null; });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.002);
      this.pan.x = mx - (mx - this.pan.x) * factor;
      this.pan.y = my - (my - this.pan.y) * factor;
      this.scale *= factor;
      this.draw();
    }, { passive: false });
  }
}

window.GcodeViewer = GcodeViewer;
