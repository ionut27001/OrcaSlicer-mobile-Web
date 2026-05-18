const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  config: null,
  profiles: { machines: [], processes: [], filaments: [] },
  selection: { machine: "", process: "", filament: "" },
  overrides: {},
  job: null,
  viewer: null,
  pollTimer: null,
  statusTimer: null,
  sliceStart: 0,
  printAfterSlice: false,
  currentTab: "home",
  currentPicker: null,
};

const TAB_TITLES = {
  home: "OrcaSlicer",
  preview: "Preview G-code",
  print: "Trimite la printer",
  jobs: "Istoric",
};

// ============ API ============
async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const ct = res.headers.get("content-type") || "";
  const isJson = ct.includes("application/json");
  if (!res.ok) {
    const body = isJson ? await res.json().catch(() => ({})) : await res.text();
    const msg = (body && body.error) || (typeof body === "string" ? body : "") ||
                `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return isJson ? res.json() : res.text();
}

// ============ TOASTS ============
function toast(text, kind = "") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = text;
  $("#toasts").appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity 0.3s, transform 0.3s";
    el.style.opacity = "0";
    el.style.transform = "translateY(10px)";
    setTimeout(() => el.remove(), 320);
  }, 3500);
}

// ============ TABS ============
function showTab(name) {
  state.currentTab = name;
  $$(".view").forEach(v => v.classList.toggle("active", v.id === `view-${name}`));
  $$(".foot-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  $("#title-main").textContent = TAB_TITLES[name] || "OrcaSlicer";
  if (name === "jobs") refreshJobs();
  if (name === "preview" && state.viewer) state.viewer.fit();
}

// ============ BOTTOM SHEETS ============
function openSheet(id) {
  $("#sheet-back").hidden = false;
  $(`#sheet-${id}`).hidden = false;
  $(`#sheet-${id}`).setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}
function closeSheet(id) {
  const sh = $(`#sheet-${id}`);
  sh.style.animation = "slide-up 0.18s reverse";
  setTimeout(() => {
    sh.hidden = true;
    sh.style.animation = "";
    sh.setAttribute("aria-hidden", "true");
    if ($$(".sheet:not([hidden])").length === 0) {
      $("#sheet-back").hidden = true;
      document.body.style.overflow = "";
    }
  }, 180);
}
function closeAllSheets() {
  $$(".sheet:not([hidden])").forEach(s => closeSheet(s.id.replace("sheet-", "")));
}

// ============ PROFILE PICKER ============
function openPicker(kind) {
  state.currentPicker = kind;
  const titles = { machine: "Selectează imprimanta", process: "Selectează profilul",
                   filament: "Selectează filamentul" };
  $("#picker-title").textContent = titles[kind] || "";
  $("#picker-search").value = "";
  renderPicker("");
  openSheet("picker");
  setTimeout(() => $("#picker-search").focus(), 250);
}

function renderPicker(query) {
  const kind = state.currentPicker;
  const list = state.profiles[`${kind}s`] || [];
  const q = query.trim().toLowerCase();
  const filtered = q ? list.filter(n => n.toLowerCase().includes(q)) : list;
  const sel = state.selection[kind];
  const ul = $("#picker-list");
  ul.innerHTML = "";
  for (const name of filtered) {
    const li = document.createElement("li");
    li.textContent = name;
    if (name === sel) li.classList.add("selected");
    li.addEventListener("click", () => {
      state.selection[kind] = name;
      $(`#val-${kind}`).textContent = name;
      closeSheet("picker");
      updateActionStates();
    });
    ul.appendChild(li);
  }
  if (!filtered.length) {
    const li = document.createElement("li");
    li.textContent = "Niciun rezultat.";
    li.className = "muted";
    ul.appendChild(li);
  }
}

// ============ OVERRIDES ============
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

function refreshOverridesSummary() {
  const o = state.overrides;
  const card = $("#overrides-summary");
  const hasAny = Object.keys(o).length > 0;
  card.hidden = !hasAny;
  $("#sum-layer").textContent = o.layer_height ? `${o.layer_height}mm` : "·";
  $("#sum-infill").textContent = o.sparse_infill_density || "·";
  $("#sum-walls").textContent = o.wall_loops || "·";
  $("#sum-support").textContent = o.enable_support ? "ON" : "·";
}

function resetOverrides() {
  ["ov-layer","ov-infill","ov-walls","ov-support-angle","ov-brim-width"].forEach(id => $(`#${id}`).value = "");
  $("#ov-pattern").value = "";
  $("#ov-brim").value = "";
  $("#ov-support").checked = false;
  state.overrides = {};
  refreshOverridesSummary();
}

// ============ INIT ============
async function loadConfig() {
  state.config = await api("/api/config");
  $("#mr-url").value = state.config.moonraker_url || "";
}

async function loadProfiles() {
  state.profiles = await api("/api/profiles");
  state.selection.machine = state.config.default_machine;
  state.selection.process = state.config.default_process;
  state.selection.filament = state.config.default_filament;
  $("#val-machine").textContent = state.selection.machine || "—";
  $("#val-process").textContent = state.selection.process || "—";
  $("#val-filament").textContent = state.selection.filament || "—";
}

// ============ UPLOAD ============
async function uploadFile(file) {
  const fd = new FormData();
  fd.append("file", file);
  $("#upload-title").textContent = `Upload ${file.name}…`;
  $("#upload-sub").textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  try {
    const job = await api("/api/upload", { method: "POST", body: fd });
    state.job = job;
    $("#upload-card").classList.add("has-file");
    $("#upload-title").textContent = file.name;
    $("#upload-sub").textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · job ${job.id}`;
    toast("Fișier încărcat.", "ok");
    updateActionStates();
  } catch (err) {
    $("#upload-title").textContent = "Apasă pentru a alege fișierul";
    $("#upload-sub").textContent = "STL · 3MF · OBJ";
    toast(`Eroare upload: ${err.message}`, "err");
  }
}

function updateActionStates() {
  const ready = !!(state.job && state.selection.machine && state.selection.process && state.selection.filament);
  $("#btn-slice").disabled = !ready;
  $("#btn-slice-print").disabled = !ready;
  const hasGcode = !!(state.job && state.job.status === "done");
  $("#btn-send").disabled = !hasGcode;
  $("#btn-send-start").disabled = !hasGcode;
  const info = $("#print-job-info");
  if (state.job && state.job.gcode_path) {
    info.innerHTML = `<div class="row-body"><span class="row-label">Job</span>` +
      `<span class="row-value">${state.job.model_name}</span>` +
      `<span class="muted small">${(state.job.gcode_size/1024).toFixed(1)} KB · ${state.job.duration_s.toFixed(1)}s slicing</span></div>`;
  } else {
    info.innerHTML = `<span class="muted">Niciun job slice-uit încă.</span>`;
  }
}

// ============ SLICE ============
async function slice(thenPrint = false) {
  if (!state.job) return;
  state.overrides = collectOverrides();
  state.printAfterSlice = thenPrint;
  refreshOverridesSummary();
  $("#progress-card").hidden = false;
  $("#progress-fill").className = "";
  $("#progress-label").textContent = "Se trimite spre slicer…";
  $("#progress-time").textContent = "";
  $("#progress-log").hidden = true;
  $("#btn-slice").disabled = true;
  $("#btn-slice-print").disabled = true;
  state.sliceStart = Date.now();

  try {
    const body = {
      machine: state.selection.machine,
      process: state.selection.process,
      filament: state.selection.filament,
      overrides: state.overrides,
    };
    state.job = await api(`/api/jobs/${state.job.id}/slice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    $("#progress-label").textContent = "Slicing în progres…";
    pollJob();
  } catch (err) {
    $("#progress-fill").className = "failed";
    $("#progress-label").textContent = `Eșec`;
    $("#progress-log").hidden = false;
    $("#progress-log").textContent = err.message;
    toast(`Slice eșuat: ${err.message}`, "err");
    $("#btn-slice").disabled = false;
    $("#btn-slice-print").disabled = false;
  }
}

function pollJob() {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api(`/api/jobs/${state.job.id}`);
      state.job = job;
      $("#progress-time").textContent = `${((Date.now() - state.sliceStart) / 1000).toFixed(1)}s`;
      if (job.status === "done") {
        clearInterval(state.pollTimer);
        $("#progress-fill").className = "done";
        $("#progress-label").textContent =
          `Gata în ${job.duration_s.toFixed(1)}s · ${(job.gcode_size / 1024).toFixed(1)} KB`;
        toast("Slice finalizat.", "ok");
        updateActionStates();
        await loadPreview();
        if (state.printAfterSlice) {
          state.printAfterSlice = false;
          await sendToPrinter(true);
        } else {
          setTimeout(() => showTab("preview"), 600);
        }
      } else if (job.status === "failed") {
        clearInterval(state.pollTimer);
        $("#progress-fill").className = "failed";
        $("#progress-label").textContent = "Slicing eșuat";
        $("#progress-log").hidden = false;
        $("#progress-log").textContent = job.error;
        toast("Slice eșuat — vezi log.", "err");
        updateActionStates();
        $("#btn-slice").disabled = false;
        $("#btn-slice-print").disabled = false;
      }
    } catch (err) {
      clearInterval(state.pollTimer);
      $("#progress-fill").className = "failed";
      $("#progress-label").textContent = `Eroare polling`;
      toast(`Polling error: ${err.message}`, "err");
      $("#btn-slice").disabled = false;
      $("#btn-slice-print").disabled = false;
    }
  }, 1200);
}

// ============ PREVIEW ============
async function loadPreview() {
  if (!state.job || state.job.status !== "done") return;
  try {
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
    updateLayerLabel();
    const totalMoves = state.viewer.layers.reduce((a, l) => a + l.moves.length, 0);
    $("#preview-stats").textContent = `${n} layere · ${totalMoves.toLocaleString()} moves`;
  } catch (err) {
    toast(`Preview eroare: ${err.message}`, "err");
  }
}
function updateLayerLabel() {
  const v = parseInt($("#layer-slider").value, 10);
  const n = state.viewer ? state.viewer.layers.length : 0;
  $("#layer-label").textContent = `${v + 1} / ${n}`;
  const z = state.viewer && state.viewer.layers[v] ? state.viewer.layers[v].z : 0;
  $("#layer-z").textContent = `z = ${z.toFixed(2)} mm`;
}

// ============ SEND TO PRINTER ============
async function sendToPrinter(startPrint = false) {
  if (!state.job || state.job.status !== "done") return;
  const body = {
    moonraker_url: $("#mr-url").value || undefined,
    moonraker_api_key: $("#mr-key").value || undefined,
    start_print: startPrint,
  };
  toast(startPrint ? "Upload + start…" : "Upload pe printer…");
  $("#btn-send").disabled = true;
  $("#btn-send-start").disabled = true;
  try {
    await api(`/api/jobs/${state.job.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    toast(startPrint ? "Printul a pornit." : "G-code încărcat pe printer.", "ok");
  } catch (err) {
    toast(`Eroare: ${err.message}`, "err");
  } finally {
    updateActionStates();
  }
}

// ============ PRINTER STATUS ============
async function refreshPrinterStatus() {
  const chip = $("#btn-status");
  const text = $("#status-text");
  chip.classList.remove("online", "offline");
  text.textContent = "…";
  try {
    const url = $("#mr-url").value || state.config.moonraker_url || "";
    const r = await api(`/api/printer/status${url ? `?url=${encodeURIComponent(url)}` : ""}`);
    if (r.online) {
      chip.classList.add("online");
      const st = r.info.state || "ready";
      text.textContent = st;
      $("#printer-detail").textContent =
        `${r.info.hostname || "printer"} · ${r.info.state_message || st}`;
    } else {
      chip.classList.add("offline");
      text.textContent = "offline";
      $("#printer-detail").textContent = r.error || "";
    }
  } catch (err) {
    chip.classList.add("offline");
    text.textContent = "offline";
  }
}

// ============ JOBS LIST ============
async function refreshJobs() {
  try {
    const items = await api("/api/jobs");
    const ul = $("#jobs-list");
    ul.innerHTML = "";
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Niciun job încă.";
      ul.appendChild(li);
      return;
    }
    for (const j of items) {
      const li = document.createElement("li");
      const left = document.createElement("div");
      left.className = "job-left";
      const time = new Date(j.created_at * 1000).toLocaleString();
      left.innerHTML = `<div class="job-name">${j.model_name || j.id}</div>` +
        `<div class="job-meta">${time}` +
        (j.duration_s ? ` · ${j.duration_s.toFixed(1)}s` : "") +
        (j.gcode_size ? ` · ${(j.gcode_size/1024).toFixed(0)} KB` : "") +
        `</div>`;
      const right = document.createElement("div");
      right.className = "job-actions";
      const pill = document.createElement("span");
      pill.className = `pill ${j.status}`;
      pill.textContent = j.status;
      right.appendChild(pill);
      if (j.status === "done") {
        const a = document.createElement("a");
        a.className = "icon-btn small";
        a.href = `/api/jobs/${j.id}/gcode`;
        a.title = "Descarcă G-code";
        a.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        right.appendChild(a);
      }
      li.appendChild(left);
      li.appendChild(right);
      ul.appendChild(li);
    }
  } catch (err) {
    toast(`Eroare istoric: ${err.message}`, "err");
  }
}

// ============ BIND ============
function bind() {
  // Upload
  $("#upload-card").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (f) uploadFile(f);
  });

  // Profile picker rows
  $$("[data-pick]").forEach(el => {
    el.addEventListener("click", () => openPicker(el.dataset.pick));
  });
  $("#picker-search").addEventListener("input", (e) => renderPicker(e.target.value));

  // Tabs
  $$(".foot-btn").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));

  // Settings sheet
  $("#btn-settings").addEventListener("click", () => openSheet("settings"));
  $$("[data-close-sheet]").forEach(el =>
    el.addEventListener("click", () => closeSheet(el.dataset.closeSheet))
  );
  $("#sheet-back").addEventListener("click", closeAllSheets);
  $("#btn-reset-overrides").addEventListener("click", () => {
    resetOverrides();
    toast("Setări resetate.");
  });
  // Live update summary
  ["ov-layer","ov-infill","ov-walls","ov-pattern","ov-support","ov-support-angle","ov-brim","ov-brim-width"]
    .forEach(id => $(`#${id}`).addEventListener("input", () => {
      state.overrides = collectOverrides();
      refreshOverridesSummary();
    }));

  // Slice
  $("#btn-slice").addEventListener("click", () => slice(false));
  $("#btn-slice-print").addEventListener("click", () => slice(true));

  // Preview
  $("#layer-slider").addEventListener("input", (e) => {
    const v = parseInt(e.target.value, 10);
    state.viewer && state.viewer.setLayer(v);
    updateLayerLabel();
  });
  $("#layer-down").addEventListener("click", () => {
    const s = $("#layer-slider");
    s.value = Math.max(parseInt(s.value, 10) - 1, parseInt(s.min, 10));
    s.dispatchEvent(new Event("input"));
  });
  $("#layer-up").addEventListener("click", () => {
    const s = $("#layer-slider");
    s.value = Math.min(parseInt(s.value, 10) + 1, parseInt(s.max, 10));
    s.dispatchEvent(new Event("input"));
  });
  $("#preview-fit").addEventListener("click", () => state.viewer && state.viewer.fit());
  window.addEventListener("resize", () => state.viewer && state.viewer.fit());

  // Print
  $("#btn-send").addEventListener("click", () => sendToPrinter(false));
  $("#btn-send-start").addEventListener("click", () => sendToPrinter(true));
  $("#btn-test-printer").addEventListener("click", refreshPrinterStatus);
  $("#btn-status").addEventListener("click", refreshPrinterStatus);

  // Jobs
  $("#btn-refresh-jobs").addEventListener("click", refreshJobs);
}

(async function init() {
  bind();
  try {
    await loadConfig();
    await loadProfiles();
  } catch (err) {
    toast(`Init error: ${err.message}`, "err");
  }
  refreshPrinterStatus();
  state.statusTimer = setInterval(refreshPrinterStatus, 30000);
  refreshJobs();
})();
