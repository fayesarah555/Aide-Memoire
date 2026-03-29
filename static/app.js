/* ── État global ──────────────────────────────────────────────────── */
const state = {
  sources: [],
  selectedId: null,
  checkedIds: new Set(),
  context: { sujet: "", plan: "" },
};

/* ── Utilitaires ──────────────────────────────────────────────────── */
function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = "show" + (isError ? " error" : "");
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = ""), 3500);
}

function copyText(text) {
  navigator.clipboard.writeText(text).then(() => toast("Copié !"));
}

async function api(url, method = "GET", body = null) {
  const opts = { method, headers: {} };
  if (body) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Erreur serveur");
  return data;
}

/* ── Contexte du mémoire ──────────────────────────────────────────── */
async function loadContext() {
  try {
    state.context = await api("/api/context");
    updateContextBtn();
  } catch (e) {}
}

function updateContextBtn() {
  const btn = document.getElementById("btn-context");
  if (state.context.sujet) {
    btn.classList.add("context-active");
    btn.style.color = "";
    btn.style.borderColor = "";
    btn.textContent = "Contexte : " + state.context.sujet.slice(0, 35) + (state.context.sujet.length > 35 ? "…" : "");
  } else {
    btn.classList.remove("context-active");
    btn.style.color = "#fff";
    btn.style.borderColor = "rgba(255,255,255,.4)";
    btn.textContent = "Contexte du mémoire";
  }
}

function openContextModal() {
  document.getElementById("ctx-sujet").value = state.context.sujet || "";
  document.getElementById("ctx-plan").value = state.context.plan || "";
  document.getElementById("modal-overlay").classList.remove("hidden");
}

function closeContextModal() {
  document.getElementById("modal-overlay").classList.add("hidden");
}

async function saveContext() {
  const sujet = document.getElementById("ctx-sujet").value.trim();
  const plan  = document.getElementById("ctx-plan").value.trim();
  if (!sujet) { toast("Le sujet du mémoire est requis.", true); return; }
  try {
    await api("/api/context", "POST", { sujet, plan });
    state.context = { sujet, plan };
    updateContextBtn();
    renderPlanList();
    closeContextModal();
    toast("Contexte enregistré !");
  } catch (e) { toast(e.message, true); }
}

/* ── Chargement des sources ───────────────────────────────────────── */
async function loadSources() {
  state.sources = await api("/api/sources");
  renderList();
}

function renderList() {
  const list = document.getElementById("source-list");
  if (!state.sources.length) {
    list.innerHTML = '<p style="color:var(--gray);font-size:.8rem;padding:.5rem .6rem">Aucune source importée.</p>';
    return;
  }
  list.innerHTML = state.sources.map(s => {
    const scoreBadge = s.score != null ? scoreDot(s.score) : "";
    return `
    <div class="source-item ${s.id === state.selectedId ? "active" : ""}" data-id="${s.id}">
      <input type="checkbox" class="source-check" data-id="${s.id}" ${state.checkedIds.has(s.id) ? "checked" : ""}>
      <div class="source-info" onclick="selectSource(${s.id})">
        <div class="source-name">${esc(s.filename)}</div>
        <div class="source-title">${esc(s.title || "—")}</div>
      </div>
      ${scoreBadge}
      <span class="badge ${s.analysed ? "badge-ok" : "badge-wait"}">${s.analysed ? "Analysé" : "Brut"}</span>
      <button class="btn-del" onclick="deleteSource(${s.id})" title="Supprimer">×</button>
    </div>
  `}).join("");

  list.querySelectorAll(".source-check").forEach(cb =>
    cb.addEventListener("change", e => {
      const id = +e.target.dataset.id;
      e.target.checked ? state.checkedIds.add(id) : state.checkedIds.delete(id);
      updateSynthBtn();
    })
  );
}

function updateSynthBtn() {
  const n = state.checkedIds.size;
  document.getElementById("synth-count").textContent = n > 0 ? `${n} sélectionnée(s)` : "";
  document.getElementById("btn-synth").disabled = n < 2;
}

function scoreDot(score) {
  const colors = ["", "#feb2b2", "#fbd38d", "#faf089", "#9ae6b4", "#68d391"];
  const labels = ["", "1/5", "2/5", "3/5", "4/5", "5/5"];
  const c = colors[score] || "#e2e8f0";
  return `<span title="Pertinence : ${labels[score]}" style="width:10px;height:10px;border-radius:50%;background:${c};flex-shrink:0;display:inline-block;border:1px solid rgba(0,0,0,.1)"></span>`;
}

function esc(str) {
  if (!str) return "";
  return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

/* ── Upload ───────────────────────────────────────────────────────── */
let _queue = [];       // files en attente
let _processing = false;

function initUpload() {
  const zone = document.getElementById("upload-zone");
  const input = document.getElementById("file-input");

  zone.addEventListener("click", () => { if (!_processing) input.click(); });
  input.addEventListener("change", () => {
    if (input.files.length) enqueueFiles(Array.from(input.files));
    input.value = "";
  });
  zone.addEventListener("dragover", e => { e.preventDefault(); zone.classList.add("drag"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag"));
  zone.addEventListener("drop", e => {
    e.preventDefault(); zone.classList.remove("drag");
    const files = Array.from(e.dataTransfer.files).filter(f => f.name.toLowerCase().endsWith(".pdf"));
    if (files.length) enqueueFiles(files);
    else toast("Seuls les fichiers PDF sont acceptés.", true);
  });
}

function enqueueFiles(files) {
  const pdfs = files.filter(f => f.name.toLowerCase().endsWith(".pdf"));
  const skipped = files.length - pdfs.length;
  if (skipped) toast(`${skipped} fichier(s) ignoré(s) (PDF uniquement).`, true);
  if (!pdfs.length) return;
  _queue.push(...pdfs);
  if (!_processing) processQueue();
}

async function processQueue() {
  if (!_queue.length) {
    _processing = false;
    setZoneIdle();
    return;
  }
  _processing = true;
  const file = _queue.shift();
  const total = _queue.length;  // restants après ce fichier

  setZoneBusy(`Envoi – ${file.name}`);

  // 1. Upload
  let sourceId;
  try {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/upload", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    sourceId = data.id;
    await loadSources();
  } catch (e) {
    toast(`Erreur upload "${file.name}" : ${e.message}`, true);
    processQueue();
    return;
  }

  // 2. Analyse
  const remaining = _queue.length;
  const queueInfo = remaining > 0 ? ` (${remaining} en attente)` : "";
  setZoneBusy(`Analyse – ${file.name}${queueInfo}`);

  try {
    const data = await api(`/api/sources/${sourceId}/analyze`, "POST");
    await loadSources();
    // Afficher la fiche si aucune autre source n'est sélectionnée
    if (!state.selectedId) {
      const src = state.sources.find(s => s.id === sourceId);
      renderFiche({ id: sourceId, filename: src?.filename || file.name, fiche: data.fiche, relevance: data.relevance });
      state.selectedId = sourceId;
      renderList();
    }
    toast(`"${file.name}" analysé.`);
  } catch (e) {
    toast(`Erreur analyse "${file.name}" : ${e.message}`, true);
  }

  processQueue();
}

function setZoneBusy(msg) {
  const zone = document.getElementById("upload-zone");
  zone.innerHTML = `<div class="queue-spinner"></div><span style="font-size:.75rem">${esc(msg)}</span>`;
}

function setZoneIdle() {
  document.getElementById("upload-zone").innerHTML = uploadZoneHTML();
}

function uploadZoneHTML() {
  return `<svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
    <path stroke-linecap="round" stroke-linejoin="round" d="M12 16V4m0 0L8 8m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
  </svg>
  Glisser des PDF ici<br><span style="font-size:.7rem">ou cliquer · plusieurs fichiers acceptés</span>`;
}

/* ── Sélection / affichage d'une source ───────────────────────────── */
async function selectSource(id) {
  state.selectedId = id;
  renderList();
  showLoading("Chargement…");
  try {
    const src = await api(`/api/sources/${id}`);
    if (src.fiche) renderFiche({ id, filename: src.filename, fiche: src.fiche, relevance: src.relevance });
    else renderNoFiche(src);
  } catch (e) { toast(e.message, true); showWelcome(); }
}

/* ── Vue : pas encore analysé ────────────────────────────────────── */
function renderNoFiche(src) {
  document.getElementById("main").innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>${esc(src.filename)}</h2>
          <div class="card-meta">PDF importé – pas encore analysé</div>
        </div>
        <button class="btn btn-primary" onclick="analyzeSource(${src.id})">
          Analyser avec ${modelName()}
        </button>
      </div>
      <p style="color:var(--gray);font-size:.85rem">
        Cliquez sur <strong>Analyser</strong> pour générer la fiche de lecture automatiquement.
        Cela peut prendre quelques minutes selon la longueur du document.
      </p>
    </div>`;
}

function modelName() {
  return "Ollama";
}

/* ── Analyse ──────────────────────────────────────────────────────── */
async function analyzeSource(id) {
  const hasCtx = !!state.context.sujet;
  showLoading(hasCtx
    ? "Analyse + évaluation de pertinence en cours…"
    : "Analyse en cours… (peut prendre 1–3 minutes)");
  try {
    const data = await api(`/api/sources/${id}/analyze`, "POST");
    await loadSources();
    const src = state.sources.find(s => s.id === id) || {};
    renderFiche({ id, filename: src.filename || "", fiche: data.fiche, relevance: data.relevance });
    toast("Fiche générée !");
  } catch (e) { toast(e.message, true); renderNoFiche({ id, filename: "" }); }
}

/* ── Affichage d'une fiche ────────────────────────────────────────── */
function renderFiche(src) {
  const f = src.fiche;
  const main = document.getElementById("main");
  main.innerHTML = `
    ${relevanceBlock(src.relevance)}
    <div class="card">
      <div class="card-header">
        <div>
          <h2>${esc(f.titre || src.filename)}</h2>
          <div class="card-meta">${esc((f.auteurs || []).join(", "))} ${f.annee ? "· " + esc(f.annee) : ""}</div>
        </div>
        <div style="display:flex;gap:.5rem;flex-shrink:0">
          <button class="btn btn-outline btn-sm" onclick="analyzeSource(${src.id})">Re-analyser</button>
          <button class="btn btn-primary btn-sm" onclick="writeParagraph(${src.id})">Rédiger §</button>
        </div>
      </div>

      <div class="grid2" style="margin-bottom:1rem">
        ${block("Problématique", f.problematique)}
        ${block("Méthodologie", f.methodologie)}
      </div>

      ${tagBlock("Idées principales", f.idees_principales)}
      ${tagBlock("Concepts clés", f.concepts_cles)}

      <div class="grid2" style="margin-top:1rem">
        ${block("Résultats", f.resultats)}
        ${block("Conclusions", f.conclusions)}
      </div>

      ${citationBlock(f.citations)}
      ${block("Limites & biais", f.limites)}

      <div style="margin-top:1rem">
        <div class="section-title">Référence APA</div>
        <div class="apa-box">
          <span id="apa-text">${esc(f.apa)}</span>
          <button class="btn btn-outline btn-sm btn-icon" onclick="copyText(document.getElementById('apa-text').textContent)" title="Copier">⎘</button>
        </div>
      </div>
    </div>

    <div id="paragraph-zone"></div>
  `;
}

function relevanceBlock(rel) {
  if (!rel) return "";
  const score = rel.score || 0;
  const stars = "★".repeat(score) + "☆".repeat(5 - score);
  const level = score >= 4 ? "high" : score >= 3 ? "mid" : "low";
  const verdict = rel.pertinente
    ? `<strong style="color:var(--green)">Source pertinente</strong>`
    : `<strong style="color:var(--red)">Source peu pertinente</strong>`;

  let partiesHTML = "";
  if (rel.parties_concernees && rel.parties_concernees.length) {
    partiesHTML = `
      <div style="margin-top:.75rem">
        <div class="section-title">Parties du plan concernées</div>
        <div class="tag-list">${rel.parties_concernees.map(p => `<span class="tag">${esc(p)}</span>`).join("")}</div>
      </div>`;
  }
  if (rel.pourquoi_ces_parties) {
    partiesHTML += `
      <div style="margin-top:.6rem">
        <div class="section-title">Pourquoi ces parties ?</div>
        <p style="font-size:.85rem;line-height:1.6">${esc(rel.pourquoi_ces_parties)}</p>
      </div>`;
  }
  if (rel.exemple_utilisation) {
    partiesHTML += `
      <div style="margin-top:.6rem">
        <div class="section-title">Exemple d'utilisation dans le mémoire</div>
        <div class="paragraph-box" style="background:#f0f4ff;border-color:#bee3f8">${esc(rel.exemple_utilisation)}</div>
      </div>`;
  }
  if (rel.mots_cles_communs && rel.mots_cles_communs.length) {
    partiesHTML += `
      <div style="margin-top:.6rem">
        <div class="section-title">Mots-clés en commun avec le sujet</div>
        <div class="tag-list">${rel.mots_cles_communs.map(k => `<span class="tag" style="background:#e9d8fd;color:#553c9a">${esc(k)}</span>`).join("")}</div>
      </div>`;
  }

  return `
    <div class="relevance-card ${level}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:1rem">
        <div class="relevance-title">${verdict}</div>
        <span class="score-stars" title="Score ${score}/5">${stars}</span>
      </div>
      <p style="font-size:.85rem;line-height:1.6;margin-top:.4rem">${esc(rel.justification)}</p>
      ${partiesHTML}
    </div>`;
}

function block(title, content) {
  if (!content) return "";
  return `<div>
    <div class="section-title">${title}</div>
    <p style="font-size:.85rem;line-height:1.65">${esc(content)}</p>
  </div>`;
}

function tagBlock(title, items) {
  if (!items || !items.length) return "";
  return `<div style="margin-bottom:.75rem">
    <div class="section-title">${title}</div>
    <div class="tag-list">${items.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>
  </div>`;
}

function citationBlock(citations) {
  if (!citations || !citations.length) return "";
  return `<div class="citations" style="margin-top:.75rem">
    <div class="section-title">Citations</div>
    ${citations.map(c => `<blockquote>« ${esc(c)} »</blockquote>`).join("")}
  </div>`;
}

/* ── Rédaction d'un paragraphe ────────────────────────────────────── */
async function writeParagraph(id) {
  const zone = document.getElementById("paragraph-zone");
  zone.innerHTML = `<div class="loader"><div class="spinner"></div>Rédaction en cours…</div>`;
  try {
    const data = await api(`/api/sources/${id}/write`, "POST");
    zone.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="section-title" style="margin:0">Paragraphe rédigé</div>
          <button class="btn btn-outline btn-sm btn-icon" onclick="copyText(document.getElementById('para-txt').textContent)" title="Copier">⎘</button>
        </div>
        <div class="paragraph-box" id="para-txt">${esc(data.paragraph)}</div>
      </div>`;
  } catch (e) { toast(e.message, true); zone.innerHTML = ""; }
}

/* ── Synthèse transversale ────────────────────────────────────────── */
async function generateSynthesis() {
  const ids = [...state.checkedIds];
  if (ids.length < 2) { toast("Sélectionnez au moins 2 sources analysées.", true); return; }
  state.selectedId = null;
  renderList();
  showLoading("Synthèse transversale en cours…");
  try {
    const data = await api("/api/synthesis", "POST", { ids });
    renderSynthesis(data);
    toast("Synthèse générée !");
  } catch (e) { toast(e.message, true); showWelcome(); }
}

function renderSynthesis(data) {
  const main = document.getElementById("main");
  main.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2>Synthèse transversale</h2>
        <button class="btn btn-outline btn-sm btn-icon" onclick="copyText(document.getElementById('synth-para').textContent)" title="Copier">⎘</button>
      </div>

      <div class="grid2">
        ${listBlock("Convergences", data.convergences, "#c6f6d5")}
        ${listBlock("Divergences", data.divergences, "#fed7d7")}
      </div>

      ${listBlock("Débats académiques", data.debats, "#feebc8")}
      ${themesBlock(data.themes)}

      <div class="synth-section" style="margin-top:1rem">
        <div class="section-title">Synthèse rédigée</div>
        <div class="paragraph-box" id="synth-para">${esc(data.synthese)}</div>
      </div>
    </div>`;
}

function listBlock(title, items, bg) {
  if (!items || !items.length) return "";
  return `<div class="synth-section">
    <div class="section-title">${title}</div>
    <ul class="synth-list" style="background:${bg};border-radius:6px;padding:.6rem .6rem .6rem 1.4rem">
      ${items.map(i => `<li>${esc(i)}</li>`).join("")}
    </ul>
  </div>`;
}

function themesBlock(themes) {
  if (!themes || !Object.keys(themes).length) return "";
  return `<div class="synth-section">
    <div class="section-title">Thèmes transversaux</div>
    <div class="tag-list">
      ${Object.entries(themes).map(([theme, srcs]) =>
        `<span class="tag">${esc(theme)} <span style="opacity:.6;font-weight:400">(${srcs.length})</span></span>`
      ).join("")}
    </div>
  </div>`;
}

/* ── Onglets sidebar ──────────────────────────────────────────────── */
function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  document.getElementById("tab-sources").classList.toggle("hidden", tab !== "sources");
  document.getElementById("tab-plan").classList.toggle("hidden", tab !== "plan");
  if (tab === "plan") renderPlanList();
}

/* ── Plan : parsing et affichage ─────────────────────────────────── */
function parsePlan(planText) {
  if (!planText || !planText.trim()) return [];
  return planText.split("\n")
    .map(l => l.trimEnd())
    .filter(l => l.trim())
    .map(l => {
      const indent = l.match(/^(\s*)/)[1].length;
      const depth = Math.min(Math.floor(indent / 2), 2);
      return { label: l.trim(), depth };
    });
}

function renderPlanList() {
  const container = document.getElementById("plan-list");
  const plan = state.context.plan || "";
  const sujet = state.context.sujet || "";

  if (!sujet) {
    container.innerHTML = `<div class="plan-empty">Renseignez d'abord le <strong>contexte du mémoire</strong> (bouton en haut) pour activer cette fonctionnalité.</div>`;
    return;
  }
  if (!plan.trim()) {
    container.innerHTML = `<div class="plan-empty">Aucun plan renseigné.<br>Ajoutez votre plan dans le <strong>contexte du mémoire</strong>.</div>`;
    return;
  }

  const sections = parsePlan(plan);
  container.innerHTML = sections.map((s, i) => `
    <div class="plan-section-item plan-section-depth-${s.depth}" onclick="openSectionModal(${i})">
      <span class="plan-section-icon">✏️</span>
      <span>${esc(s.label)}</span>
    </div>
  `).join("");
}

/* ── Modal : rédaction d'une partie ──────────────────────────────── */
let _currentSection = "";

function openSectionModal(sectionIndex) {
  const sections = parsePlan(state.context.plan || "");
  const section = sections[sectionIndex];
  if (!section) return;
  _currentSection = section.label;

  document.getElementById("section-modal-title").textContent = section.label;
  document.getElementById("section-modal-prompt").textContent =
    "Sélectionnez les sources à mobiliser pour cette partie, puis générez un exemple de rédaction.";

  // Pré-sélectionner les sources pertinentes pour cette section
  const srcList = document.getElementById("section-source-list");
  const analysed = state.sources.filter(s => s.analysed);

  if (!analysed.length) {
    srcList.innerHTML = `<p style="font-size:.8rem;color:var(--gray)">Aucune source analysée disponible.</p>`;
  } else {
    srcList.innerHTML = analysed.map(s => {
      const preChecked = isSourceRelevantForSection(s, section.label);
      const scoreLabel = s.score ? `★${s.score}/5` : "";
      return `
        <label class="section-src-item">
          <input type="checkbox" class="section-src-cb" value="${s.id}" ${preChecked ? "checked" : ""}>
          <span class="section-src-label">${esc(s.title || s.filename)}</span>
          ${scoreLabel ? `<span style="font-size:.72rem;color:var(--gray);flex-shrink:0">${scoreLabel}</span>` : ""}
        </label>`;
    }).join("");
  }

  // Reset result area
  const resultArea = document.getElementById("section-result");
  resultArea.classList.add("hidden");
  document.getElementById("section-result-text").textContent = "";
  document.getElementById("btn-write-section").disabled = false;
  document.getElementById("btn-write-section").textContent = "Générer un exemple de rédaction";

  document.getElementById("section-modal-overlay").classList.remove("hidden");
}

function isSourceRelevantForSection(source, sectionLabel) {
  // Pré-cocher si la section est dans les parties concernées de la source
  // ou si le score de pertinence est >= 3
  if (!source.analysed) return false;
  // On se base sur ce qu'on a en mémoire dans state.sources (score + pertinente)
  // Pour les parties_concernees, il faudrait charger la source complète.
  // On fait une heuristique simple : score >= 3
  return source.score != null && source.score >= 3;
}

function closeSectionModal() {
  document.getElementById("section-modal-overlay").classList.add("hidden");
}

async function writeSectionFromModal() {
  const checkedIds = Array.from(
    document.querySelectorAll(".section-src-cb:checked")
  ).map(cb => +cb.value);

  const btn = document.getElementById("btn-write-section");
  btn.disabled = true;
  btn.textContent = "Génération en cours…";

  const resultArea = document.getElementById("section-result");
  resultArea.classList.add("hidden");

  try {
    const data = await api("/api/write-section", "POST", {
      section: _currentSection,
      source_ids: checkedIds,
    });
    document.getElementById("section-result-text").textContent = data.text;
    resultArea.classList.remove("hidden");
    btn.textContent = "Régénérer";
    btn.disabled = false;
  } catch (e) {
    toast(e.message, true);
    btn.textContent = "Générer un exemple de rédaction";
    btn.disabled = false;
  }
}

/* ── Suppression ──────────────────────────────────────────────────── */
async function deleteSource(id) {
  if (!confirm("Supprimer cette source ?")) return;
  try {
    await api(`/api/sources/${id}`, "DELETE");
    state.checkedIds.delete(id);
    if (state.selectedId === id) { state.selectedId = null; showWelcome(); }
    await loadSources();
    updateSynthBtn();
    toast("Source supprimée.");
  } catch (e) { toast(e.message, true); }
}

/* ── États UI ─────────────────────────────────────────────────────── */
function showWelcome() {
  document.getElementById("main").innerHTML = `
    <div class="welcome">
      <svg width="48" height="48" fill="none" stroke="currentColor" stroke-width="1" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25"/>
      </svg>
      <h2>Aide-Mémoire – Revue de littérature</h2>
      <p>Importez un PDF ou sélectionnez une source dans la liste.</p>
    </div>`;
}

function showLoading(msg) {
  document.getElementById("main").innerHTML = `
    <div class="loader"><div class="spinner"></div>${msg}</div>`;
}

/* ── Init ─────────────────────────────────────────────────────────── */
document.addEventListener("DOMContentLoaded", () => {
  initUpload();
  document.getElementById("upload-zone").innerHTML = uploadZoneHTML();
  document.getElementById("btn-synth").addEventListener("click", generateSynthesis);
  document.getElementById("modal-overlay").addEventListener("click", e => {
    if (e.target === e.currentTarget) closeContextModal();
  });
  document.getElementById("section-modal-overlay").addEventListener("click", e => {
    if (e.target === e.currentTarget) closeSectionModal();
  });
  showWelcome();
  loadContext();
  loadSources();
});
