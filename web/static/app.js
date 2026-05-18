const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  config: null,
  profiles: { machines: [], processes: [], filaments: [] },
  job: null,
  viewer: null,
  pollTimer: null,
};

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text.slice(0, 200)}`);
  }
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json") ? res.json() : res.text();
}

function fillSelect(sel, items, preferred) {
  sel.innerHTML = "";
  for (const it of items) {
    const opt = document.createElement("option");
    opt.value = it; opt.textContent = it;
    sel.appendChild(opt);
  }
  if (preferred && items.includes(preferred)) sel.value = preferred;
}

function setStatus(el, text, cls = "") {
  el.textContent = text;
  el.className = "status " + cls;
}

function showTab(name) {
  $$(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
  $$(".panel").forEach(p => p.classList.toggle("active", p.id === `tab-${name}`));
  if (name === "jobs") refreshJobs();
}

function collectOverrides() {
  const o = {};
  const layer = $("#ov-layer").value;
  const infill = $("#ov-infill").value;
  const walls = $("#ov-walls").value;
  const pattern = $("#ov-pattern").value;
  const support = $("#ov-support").checked;
  const supportAngle = $("#ov-support-angle").value;
  const brim = $("#ov-brim").value;
  const brimWidth = $("#ov-brim-width").value;
  if (layer) o.layer_height = layer;
  if (infill) o.sparse_infill_density = `${infill}%`;
  if (walls) o.wall_loops = walls;
  if (pattern) o.sparse_infill_pattern = pattern;
  if (support) o.enable_support = true;
  if (supportAngle) o.support_threshold_angle = supportAngle;
  if (brim) o.brim_type = brim;
  if (brimWidth) o.brim_width = brimWidth;
  return o;
}

async function loadConfig() {
  state.config = await api("/api/config");
}

async function loadProfiles() {
  state.profiles = await api("/api/profiles");
  fillSelect($("#sel-machine"), state.profiles.machines, state.config.default_machine);
  fillSelect($("#sel-process"), state.profiles.processes, state.config.default_process);
  fillSelect($("#sel-filament"), state.profiles.filaments, state.config.default_filament);
}

async function uploadFile(file) {
  const fd = new FormData();
  fd.append("file", file);
  setStatus($("#upload-status"), `Upload ${file.name}…`);
  try {
    const job = await api("/api/upload", { method: "POST", body: fd });
    state.job = job;
    setStatus($("#upload-status"), `Job ${job.id} pregătit (${file.name})`, "ok");
    $("#btn-slice").disabled = false;
    $("#file-label").textContent = file.name;
    $(".file-drop").classList.add("has-file");
  } catch (err) {
    setStatus($("#upload-status"), `Eroare: ${err.message}`, "err");
  }
}

async function slice() {
  if (!state.job) return;
  $("#btn-slice").disabled = true;
  $("#slice-log").hidden = false;
  $("#slice-log").textContent = "Se trimite spre slicer…\n";
  const body = {
    machine: $("#sel-machine").value,
    process: $("#sel-process").value,
    filament: $("#sel-filament").value,
    overrides: collectOverrides(),
  };
  try {
    state.job = await api(`/api/jobs/${state.job.id}/slice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    pollJob();
  } catch (err) {
    $("#slice-log").textContent += `Eroare: ${err.message}\n`;
    $("#btn-slice").disabled = false;
  }
}

function pollJob() {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api(`/api/jobs/${state.job.id}`);
      state.job = job;
      $("#slice-log").textContent = `Status: ${job.status}\n`;
      if (job.status === "done") {
        clearInterval(state.pollTimer);
        $("#slice-log").textContent +=
          `Gata în ${job.duration_s.toFixed(1)}s. ` +
          `Mărime G-code: ${(job.gcode_size / 1024).toFixed(1)} KB\n`;
        $("#btn-slice").disabled = false;
        $("#btn-send").disabled = false;
        await loadPreview();
      } else if (job.status === "failed") {
        clearInterval(state.pollTimer);
        $("#slice-log").textContent += `Eșec:\n${job.error}\n`;
        $("#btn-slice").disabled = false;
      }
    } catch (err) {
      clearInterval(state.pollTimer);
      $("#slice-log").textContent += `Polling error: ${err.message}\n`;
      $("#btn-slice").disabled = false;
    }
  }, 1500);
}

async function loadPreview() {
  if (!state.job || state.job.status !== "done") return;
  const text = await api(`/api/jobs/${state.job.id}/gcode-text`);
  $("#preview-empty").hidden = true;
  $("#preview-canvas").hidden = false;
  $("#preview-controls").hidden = false;
  if (!state.viewer) {
    state.viewer = new GcodeViewer($("#preview-canvas"));
  }
  const n = state.viewer.parse(text);
  const slider = $("#layer-slider");
  slider.min = 0;
  slider.max = Math.max(0, n - 1);
  slider.value = Math.max(0, n - 1);
  $("#layer-label").textContent = `${n} / ${n}`;
  const totalMoves = state.viewer.layers.reduce((a, l) => a + l.moves.length, 0);
  $("#preview-stats").textContent = `${n} layere · ${totalMoves} extrude moves`;
}

async function sendToPrinter() {
  if (!state.job || state.job.status !== "done") return;
  const body = {
    moonraker_url: $("#mr-url").value || undefined,
    moonraker_api_key: $("#mr-key").value || undefined,
    start_print: $("#mr-start").checked,
  };
  setStatus($("#send-status"), "Se încarcă spre Moonraker…");
  $("#btn-send").disabled = true;
  try {
    const res = await api(`/api/jobs/${state.job.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setStatus(
      $("#send-status"),
      body.start_print ? "Trimis și pornit." : "G-code încărcat pe printer.",
      "ok"
    );
  } catch (err) {
    setStatus($("#send-status"), `Eroare: ${err.message}`, "err");
  } finally {
    $("#btn-send").disabled = false;
  }
}

async function refreshJobs() {
  const items = await api("/api/jobs");
  const ul = $("#jobs-list");
  ul.innerHTML = "";
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "meta";
    li.textContent = "Niciun job încă.";
    ul.appendChild(li);
    return;
  }
  for (const j of items) {
    const li = document.createElement("li");
    const left = document.createElement("div");
    left.innerHTML = `<div>${j.model_name || j.id}</div>` +
      `<div class="meta">${new Date(j.created_at * 1000).toLocaleString()}` +
      (j.duration_s ? ` · ${j.duration_s.toFixed(1)}s` : "") + `</div>`;
    const right = document.createElement("div");
    const pill = document.createElement("span");
    pill.className = `pill ${j.status}`;
    pill.textContent = j.status;
    right.appendChild(pill);
    if (j.status === "done") {
      const a = document.createElement("a");
      a.href = `/api/jobs/${j.id}/gcode`;
      a.textContent = "↓";
      a.style.marginLeft = "8px";
      a.style.color = "var(--accent)";
      a.title = "Descarcă G-code";
      right.appendChild(a);
    }
    li.appendChild(left);
    li.appendChild(right);
    ul.appendChild(li);
  }
}

function bind() {
  $("#file-input").addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (f) uploadFile(f);
  });
  $("#btn-slice").addEventListener("click", slice);
  $("#btn-send").addEventListener("click", sendToPrinter);
  $$(".tab").forEach(t =>
    t.addEventListener("click", () => showTab(t.dataset.tab))
  );
  $("#layer-slider").addEventListener("input", (e) => {
    const v = parseInt(e.target.value, 10);
    state.viewer.setLayer(v);
    $("#layer-label").textContent = `${v + 1} / ${state.viewer.layers.length}`;
  });
  $("#preview-fit").addEventListener("click", () => state.viewer && state.viewer.fit());
  window.addEventListener("resize", () => state.viewer && state.viewer.fit());
}

(async function init() {
  bind();
  try {
    await loadConfig();
    $("#mr-url").value = state.config.moonraker_url || "";
    await loadProfiles();
  } catch (err) {
    setStatus($("#upload-status"), `Init error: ${err.message}`, "err");
  }
  refreshJobs();
})();
