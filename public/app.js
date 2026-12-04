/* MyHub — logica della UI (vanilla JS, none dipendenza). */
(() => {
  "use strict";

  // -------------------------------------------------------------- costanti

  const TASK_STATUS = {
    todo: "To do",
    doing: "In progress",
    blocked: "Blocked",
    done: "Completed",
  };

  const PROJECT_PHASE = {
    idea: "Idea",
    prototype: "Prototype",
    active: "Active",
    paused: "Paused",
    completed: "Completed",
    archived: "Archived",
  };

  const TASK_FILTERS = [
    ["all", "All"],
    ["todo", "To do"],
    ["doing", "In progress"],
    ["blocked", "Blocked"],
    ["done", "Completed"],
  ];

  // ----------------------------------------------------------------- stato

  const state = {
    projectId: null,
    taskFilter: "all",
    detail: null, // { project, tasks, notes }
    handoff: null, // report dell'operazione handoff
    launchableProjects: [],
    selectedLaunchProjects: new Set(),
  };

  const $ = (selector) => document.querySelector(selector);

  // ------------------------------------------------------------------ util

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);

  const fmtDate = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  };

  const shortDate = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return date.toLocaleDateString("en-US", { day: "numeric", month: "short" });
  };

  const shortId = (id) => (typeof id === "string" && id.length > 12 ? `${id.slice(0, 9)}…` : id);

  // -------------------------------------------------------------------- api

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function api(method, path, body) {
    const options = { method, headers: {} };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      throw new ApiError((payload && payload.error) || `HTTP error ${response.status}`, response.status);
    }
    return payload;
  }

  // ---------------------------------------------------------------- routing

  function parseRoute() {
    const hash = window.location.hash || "#/";
    if (hash === "#/community") return { view: "community" };
    if (hash === "#/mcp") return { view: "mcp" };
    const match = hash.match(/^#\/p\/([^/]+)$/);
    if (match) return { view: "project", projectId: decodeURIComponent(match[1]) };
    return { view: "dashboard" };
  }

  function route() {
    const current = parseRoute();
    state.taskFilter = "all";
    if (current.view === "project") renderProject(current.projectId);
    else if (current.view === "community") renderCommunity();
    else if (current.view === "mcp") renderMcpSetup();
    else renderDashboard();
  }

  window.addEventListener("hashchange", route);

  function renderMcpSetup() {
    document.title = "MCP setup — MyHub";
    $("#view").innerHTML = `<section class="page-head"><div><h1>Connect AI tools</h1><p class="muted">MyHub exposes a local MCP endpoint. Keep the desktop app open while using it.</p></div></section>
      <section class="card mcp-setup-card"><h2>Endpoint</h2><p><code>http://127.0.0.1:8765/mcp</code></p>
      <h3>Codex</h3><pre><code>codex mcp add myhub --url http://127.0.0.1:8765/mcp</code></pre>
      <h3>Claude Code</h3><pre><code>claude mcp add --transport http myhub http://127.0.0.1:8765/mcp</code></pre>
      <h3>OpenCode</h3><pre><code>{
  "mcp": {
    "myhub": { "type": "remote", "url": "http://127.0.0.1:8765/mcp" }
  }
}</code></pre><p class="muted">Restart or reload the client after adding the server. The endpoint is bound to this computer only.</p></section>`;
  }

  function renderCommunity() {
    document.title = "Community prototypes — MyHub";
    const repos = JSON.parse(localStorage.getItem("myhub-community-repos") || "[]");
    $("#view").innerHTML = `<section class="page-head"><div><h1>Community prototypes</h1><p class="muted">Add a public GitHub repository containing a <code>myhub-community.json</code> catalog.</p></div></section>
      <form id="community-form" class="card community-index-form"><input class="input" name="repo" placeholder="owner/repository" required pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"/><button class="btn btn-primary">Index repository</button></form>
      <div id="community-results" class="community-results">${repos.length ? repos.map((repo) => `<section class="card community-repo" data-community-repo="${esc(repo)}"><h2>${esc(repo)}</h2><p class="muted">Loading catalog…</p></section>`).join("") : "<p class='muted'>No repositories indexed yet.</p>"}</div>`;
    for (const repo of repos) void loadCommunityRepo(repo);
  }

  async function loadCommunityRepo(repo) {
    const card = document.querySelector(`[data-community-repo="${CSS.escape(repo)}"]`);
    if (!card) return;
    try {
      const { manifest } = await api("GET", `/api/community?repo=${encodeURIComponent(repo)}`);
      card.innerHTML = `<h2>${esc(manifest.name || repo)}</h2><p class="muted">${esc(repo)}</p><div class="project-grid community-grid">${manifest.prototypes.map((item) => `<article class="card project-card community-prototype">${item.image ? `<img class="community-preview" src="${esc(item.image)}" alt="${esc(item.title)} preview"/>` : ""}<h3>${esc(item.title)}</h3><p>${esc(item.summary || "")}</p>${item.version ? `<small>Version ${esc(item.version)}</small>` : ""}${item.url ? `<button class="btn btn-primary" data-action="install-community" data-url="${esc(item.url)}">Download and import</button>` : ""}</article>`).join("")}</div>`;
    } catch (error) { card.innerHTML = `<h2>${esc(repo)}</h2><p class="community-error">${esc(error.message)}</p>`; }
  }

  // ------------------------------------------------------------ dashboard

  async function renderDashboard() {
    const view = $("#view");
    view.innerHTML = `<div class="loading">Loading projects…</div>`;
    state.projectId = null;
    state.detail = null;
    document.title = "MyHub — Projects";
    try {
      const [{ projects }, launchable] = await Promise.all([
        api("GET", "/api/projects"),
        api("GET", "/api/launchable-projects"),
      ]);
      state.launchableProjects = launchable.projects;
      state.selectedLaunchProjects = new Set(
        [...state.selectedLaunchProjects].filter((id) => launchable.projects.some((project) => project.id === id))
      );
      view.innerHTML = renderDashboardHtml(projects, launchable.projects);
      const search = $("#project-search");
      search?.addEventListener("input", () => filterProjectCards(search.value));
      document.querySelectorAll("[data-launch-project]").forEach((checkbox) => {
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) state.selectedLaunchProjects.add(checkbox.dataset.launchProject);
          else state.selectedLaunchProjects.delete(checkbox.dataset.launchProject);
          updateLaunchControls();
        });
      });
      updateLaunchControls();
    } catch (error) {
      view.innerHTML = errorBanner(error);
    }
  }

  function renderDashboardHtml(projects, launchableProjects = []) {
    const openTotal = projects.reduce((sum, project) => sum + project.open_task_count, 0);

    if (projects.length === 0) {
      return `
      <section class="empty-state" style="margin-top: 32px;">
        <h3>No projects yet</h3>
        <p>Create your first project to track prototypes and ongoing work.</p>
        <button class="btn btn-primary" data-action="new-project">＋ Create your first project</button>
      </section>`;
    }

    const launchPanel = launchableProjects.length === 0 ? "" : `
    <section class="card launch-panel" aria-labelledby="launch-title">
      <div class="launch-panel-copy">
        <h2 id="launch-title">Launch Space Engineers 2</h2>
        <p class="muted">Select one or more prototypes to load together.</p>
      </div>
      <div class="launch-project-list">
        ${launchableProjects.map((project) => `
          <label class="launch-project">
            <input type="checkbox" data-launch-project="${esc(project.id)}" ${state.selectedLaunchProjects.has(project.id) ? "checked" : ""} />
            <span><strong>${esc(project.title)}</strong><small>${esc(project.plugin_dll.split(/[\\/]/).at(-1))}</small></span>
          </label>`).join("")}
      </div>
      <div class="launch-panel-actions">
        <span class="muted" id="launch-selection-count">No plugins selected</span>
        <button class="btn btn-primary" data-action="launch-game" id="launch-game-button" disabled>▶ Launch game</button>
      </div>
    </section>`;

    return `
    <section class="page-head">
      <div>
        <h1>Projects</h1>
        <p class="muted">${projects.length} progetti · ${openTotal} open tasks</p>
      </div>
      <div class="page-actions">
        <input id="project-search" class="input search-input" type="search" placeholder="Search projects…" aria-label="Search projects" />
        <button class="btn btn-primary" data-action="new-project">＋ New project</button>
      </div>
    </section>
    ${launchPanel}
    <div id="project-grid" class="project-grid">${projects.map(projectCard).join("")}</div>`;
  }

  function updateLaunchControls() {
    const button = $("#launch-game-button");
    const count = $("#launch-selection-count");
    if (button) button.disabled = state.selectedLaunchProjects.size === 0 || button.dataset.launching === "true";
    if (count) {
      const n = state.selectedLaunchProjects.size;
      count.textContent = n === 0 ? "No plugins selected" : `${n} ${n === 1 ? "plugin selected" : "plugins selected"}`;
    }
  }

  async function launchSelectedProjects(button) {
    const projectIds = [...state.selectedLaunchProjects];
    if (projectIds.length === 0) return;
    button.dataset.launching = "true";
    button.textContent = "Launching…";
    updateLaunchControls();
    try {
      await api("POST", "/api/launch-game", { project_ids: projectIds });
      toast(`Launch requested with ${projectIds.length} ${projectIds.length === 1 ? "prototype" : "prototypes"}.`, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      delete button.dataset.launching;
      button.textContent = "▶ Launch game";
      updateLaunchControls();
    }
  }

  async function importPrototype() {
    const bridge = window.myhubDesktop;
    if (!bridge?.importPrototype) {
      toast("File import is available in the MyHub desktop app.", "error");
      return;
    }
    try {
      const result = await bridge.importPrototype();
      if (result?.canceled) return;
      toast(`${result.already_imported ? "Prototype aggiornato" : "Prototype caricato"}: ${result.project.title}`, "success");
      if (parseRoute().view === "dashboard") await renderDashboard();
      else window.location.hash = "#/";
    } catch (error) {
      toast(error.message || "Importazione non riuscita.", "error");
    }
  }

  function projectCard(project) {
    const search = `${project.title} ${project.summary} ${project.repo_path}`.toLowerCase();
    return `
    <article class="card project-card" data-search="${esc(search)}" data-action="open-project" data-id="${esc(project.id)}" title="${esc(project.title)}">
      <header class="project-card-head">
        <span class="badge phase-${esc(project.phase)}">${esc(PROJECT_PHASE[project.phase] || project.phase)}</span>
        <span class="pill ${project.open_task_count > 0 ? "pill-open" : "pill-zero"}">${project.open_task_count} open</span>
      </header>
      <h2 class="project-card-title">${esc(project.title)}</h2>
      ${project.summary ? `<p class="project-card-summary">${esc(project.summary)}</p>` : ""}
      <footer class="project-card-foot">
        ${project.repo_path ? `<code title="${esc(project.repo_path)}">${esc(project.repo_path)}</code>` : `<code>&nbsp;</code>`}
        <span class="muted">updated ${esc(shortDate(project.updated_at))}</span>
      </footer>
    </article>`;
  }

  function filterProjectCards(query) {
    const needle = query.trim().toLowerCase();
    for (const card of document.querySelectorAll(".project-card")) {
      const haystack = card.dataset.search || "";
      card.style.display = haystack.includes(needle) ? "" : "none";
    }
  }

  // ---------------------------------------------------------- dettaglio

  async function renderProject(projectId) {
    const view = $("#view");
    view.innerHTML = `<div class="loading">Loading project…</div>`;
    state.projectId = projectId;
    try {
      const detail = await api("GET", `/api/projects/${encodeURIComponent(projectId)}`);
      state.detail = detail;
      document.title = `${detail.project.title} — MyHub`;
      view.innerHTML = renderProjectHtml(detail);
      void loadHandoff(projectId);
    } catch (error) {
      state.detail = null;
      view.innerHTML = `
      <nav><a class="breadcrumb" href="#/">← Projects</a></nav>
      ${errorBanner(error)}`;
    }
  }

  async function reloadDetail() {
    if (state.projectId === null) return;
    try {
      const detail = await api("GET", `/api/projects/${encodeURIComponent(state.projectId)}`);
      state.detail = detail;
      $("#view").innerHTML = renderProjectHtml(detail);
      void loadHandoff(state.projectId);
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function renderProjectHtml(detail) {
    const { project, tasks } = detail;
    return `
    <nav><a class="breadcrumb" href="#/">← Projects</a></nav>

    <section class="card project-head">
      <div class="project-head-main">
        <div class="project-head-badges">
          <span class="badge phase-${esc(project.phase)}">${esc(PROJECT_PHASE[project.phase] || project.phase)}</span>
          <code title="${esc(project.id)}">${esc(project.id)}</code>
          <span class="faint">rev ${project.revision}</span>
        </div>
        <h1>${esc(project.title)}</h1>
        ${project.summary ? `<p class="project-head-summary">${esc(project.summary)}</p>` : ""}
        <dl class="project-meta">
          ${project.repo_path ? `<dt>Repository</dt><dd><code title="${esc(project.repo_path)}">${esc(project.repo_path)}</code></dd>` : ""}
          <dt>Created</dt><dd>${esc(fmtDate(project.created_at))}</dd>
          <dt>Updated</dt><dd>${esc(fmtDate(project.updated_at))}</dd>
        </dl>
      </div>
      <div class="project-head-actions">
        <button class="btn btn-ghost" data-action="edit-project">✎ Edit project</button>
      </div>
    </section>

    <div class="project-body">
      <section class="card">
        ${renderTasksHtml(tasks)}
      </section>
      <aside class="project-side">
        <section class="card">
          <div class="card-head">
            <h2>Handoff</h2>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" data-action="refresh-handoff" title="Refresh snapshot">↻</button>
              <button class="btn btn-ghost btn-sm" data-action="copy-handoff" title="Copy the Markdown summary for an agent">⧉ Copy</button>
            </div>
          </div>
          <div class="card-body handoff-body" id="handoff-body">
            <div class="loading" style="padding: 12px 0;">Preparing snapshot…</div>
          </div>
        </section>
        <section class="card">
          <div class="card-head">
            <h2>Handoff notes</h2>
            <button class="btn btn-primary btn-sm" data-action="new-note">＋ New note</button>
          </div>
          <div class="card-body">
            ${detail.notes.length === 0 ? noteEmptyHtml() : `<ol class="note-timeline">${detail.notes.map(noteItem).join("")}</ol>`}
          </div>
        </section>
      </aside>
    </div>`;
  }

  function renderTasksHtml(tasks) {
    const counts = { todo: 0, doing: 0, blocked: 0, done: 0 };
    for (const task of tasks) counts[task.status] = (counts[task.status] || 0) + 1;

    const chips = TASK_FILTERS.map(([value, label]) => {
      const count = value === "all" ? tasks.length : counts[value] || 0;
      return `<button class="chip ${state.taskFilter === value ? "chip-active" : ""}" data-action="filter-tasks" data-filter="${value}">${label} <span>${count}</span></button>`;
    }).join("");

    const visible = tasks.filter((task) => state.taskFilter === "all" || task.status === state.taskFilter);

    const emptyMessages = {
      all: "No tasks in this project.",
      todo: "No tasks da fare.",
      doing: "No tasks in progress.",
      blocked: "No tasks bloccata: tutto liscio.",
      done: "No tasks completata, per ora.",
    };

    return `
    <div class="card-head">
      <h2>Tasks</h2>
      <button class="btn btn-primary btn-sm" data-action="new-task">＋ New task</button>
    </div>
    <div class="chip-row">${chips}</div>
    <div class="card-body">
      ${
        visible.length === 0
          ? `<div class="task-empty">${esc(emptyMessages[state.taskFilter] || emptyMessages.all)}</div>`
          : `<ul class="task-list">${visible.map(taskRow).join("")}</ul>`
      }
    </div>`;
  }

  function taskRow(task) {
    return `
    <li class="task status-${esc(task.status)}" data-id="${esc(task.id)}">
      <div class="task-main">
        <div class="task-title-line">
          <span class="task-title">${esc(task.title)}</span>
          <span class="badge status-${esc(task.status)}">${esc(TASK_STATUS[task.status] || task.status)}</span>
        </div>
        ${task.detail ? `<p class="task-detail">${esc(task.detail)}</p>` : ""}
        <div class="task-meta">
          <code title="${esc(task.id)}">${esc(shortId(task.id))}</code>
          <span>rev ${task.revision}</span>
          <span>created ${esc(fmtDate(task.created_at))}</span>
        </div>
      </div>
      <div class="task-actions">
        <select class="select" data-action="task-status" data-id="${esc(task.id)}" data-revision="${task.revision}" aria-label="Task status ${esc(task.title)}">
          ${Object.entries(TASK_STATUS)
            .map(([value, label]) => `<option value="${value}" ${task.status === value ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
        <button class="btn btn-ghost btn-sm" data-action="edit-task" data-id="${esc(task.id)}">Edit</button>
      </div>
    </li>`;
  }

  // ------------------------------------------------------------- handoff

  async function loadHandoff(projectId) {
    const container = $("#handoff-body");
    if (container === null) return;
    try {
      state.handoff = await api("GET", `/api/projects/${encodeURIComponent(projectId)}/handoff`);
      container.innerHTML = renderHandoffHtml(state.handoff);
    } catch (error) {
      container.innerHTML = `<div class="error-banner">${esc(error.message)}</div>`;
    }
  }

  function renderHandoffHtml(report) {
    const summary = TASK_FILTERS.filter(([value]) => value !== "all")
      .map(
        ([value, label]) =>
          `<span class="badge status-${value}">${label} <b>${report.task_summary[value] ?? 0}</b></span>`
      )
      .join("");

    return `
    <dl class="handoff-rows">
      <div class="handoff-row">
        <dt>Stato corrente</dt>
        <dd>
          <span class="badge phase-${esc(report.project.phase)}">${esc(PROJECT_PHASE[report.project.phase] || report.project.phase)}</span>
          <span class="muted">${report.open_task_count} open tasks</span>
          <div class="handoff-badges">${summary}</div>
        </dd>
      </div>
      <div class="handoff-row">
        <dt>Blocchi</dt>
        <dd>${
          report.blocked_tasks.length === 0
            ? `<span class="muted">No tasks bloccata.</span>`
            : `<ul class="handoff-list">${report.blocked_tasks
                .map(
                  (task) =>
                    `<li><span class="badge status-blocked">Blocked</span> ${esc(task.title)}${
                      task.detail ? ` <span class="muted">— ${esc(task.detail)}</span>` : ""
                    }</li>`
                )
                .join("")}</ul>`
        }</dd>
      </div>
      <div class="handoff-row">
        <dt>Latest note</dt>
        <dd>${
          report.last_note === null
            ? `<span class="muted">No notes di handoff, per ora.</span>`
            : `<div class="handoff-note">
                 <div class="note-head"><span class="note-author">${esc(report.last_note.author)}</span><time>${esc(fmtDate(report.last_note.created_at))}</time></div>
                 <p>${esc(report.last_note.outcome)}</p>
                 ${report.last_note.next_step ? `<p class="muted"><strong>Next step:</strong> ${esc(report.last_note.next_step)}</p>` : ""}
               </div>`
        }</dd>
      </div>
      <div class="handoff-row">
        <dt>Next task</dt>
        <dd>${
          report.next_task === null
            ? `<span class="muted">No tasks to do. Add one or mark the project complete.</span>`
            : `<div><span class="badge status-${esc(report.next_task.status)}">${esc(TASK_STATUS[report.next_task.status] || report.next_task.status)}</span> <strong>${esc(report.next_task.title)}</strong><br/><code title="${esc(report.next_task.id)}">${esc(report.next_task.id)}</code></div>`
        }</dd>
      </div>
      <div class="handoff-row handoff-generated">
        <dt>Istantanea</dt>
        <dd>${esc(fmtDate(report.generated_at))}</dd>
      </div>
    </dl>`;
  }

  function handoffMarkdown(report) {
    const lines = [];
    lines.push(`# Handoff — ${report.project.title}`);
    lines.push("");
    lines.push(
      `Phase: ${PROJECT_PHASE[report.project.phase] || report.project.phase} · open tasks: ${report.open_task_count} ` +
        `(da fare ${report.task_summary.todo}, in corso ${report.task_summary.doing}, bloccate ${report.task_summary.blocked}, completate ${report.task_summary.done}).`
    );
    if (report.project.repo_path) lines.push(`Repository: ${report.project.repo_path}`);
    if (report.project.summary) lines.push(`Summary: ${report.project.summary}`);
    lines.push("");
    if (report.blocked_tasks.length === 0) {
      lines.push("Blocchi: nessuno.");
    } else {
      lines.push("Blocchi:");
      for (const task of report.blocked_tasks) {
        lines.push(`- [${task.id}] ${task.title}${task.detail ? ` — ${task.detail}` : ""}`);
      }
    }
    lines.push("");
    if (report.last_note === null) {
      lines.push("Latest note: none.");
    } else {
      lines.push(`Latest note (${fmtDate(report.last_note.created_at)}, autore ${report.last_note.author}):`);
      lines.push(`- Outcome: ${report.last_note.outcome}`);
      if (report.last_note.artifact_ref) lines.push(`- Artifact: ${report.last_note.artifact_ref}`);
      if (report.last_note.next_step) lines.push(`- Next step: ${report.last_note.next_step}`);
    }
    lines.push("");
    if (report.next_task === null) {
      lines.push("Prossimo task: nessuno.");
    } else {
      lines.push(
        `Prossimo task: [${report.next_task.id}] ${report.next_task.title} (${TASK_STATUS[report.next_task.status] || report.next_task.status})`
      );
      if (report.next_task.detail) lines.push(`Detailso: ${report.next_task.detail}`);
    }
    return lines.join("\n");
  }

  // --------------------------------------------------------------- note

  function noteEmptyHtml() {
    return `<div class="task-empty">No handoff notes yet. Add an outcome, artifact, and next step after a work session.</div>`;
  }

  function noteItem(note) {
    const task = state.detail?.tasks.find((item) => item.id === note.task_id);
    return `
    <li class="note">
      <div class="note-head">
        <span class="note-author" title="Author">${esc(note.author)}</span>
        <time title="${esc(note.created_at)}">${esc(fmtDate(note.created_at))}</time>
      </div>
      <p class="note-outcome">${esc(note.outcome)}</p>
      ${note.artifact_ref ? `<div class="note-artifact"><span class="faint">artifact</span> <code title="${esc(note.artifact_ref)}">${esc(note.artifact_ref)}</code></div>` : ""}
      ${note.next_step ? `<p class="note-next"><strong>Next step.</strong> ${esc(note.next_step)}</p>` : ""}
      ${task ? `<div class="note-task"><span class="badge status-${esc(task.status)}">${esc(TASK_STATUS[task.status] || task.status)}</span> ${esc(task.title)}</div>` : ""}
    </li>`;
  }

  function openNoteForm() {
    if (!state.detail) return;
    const options = state.detail.tasks
      .map((task) => `<option value="${esc(task.id)}">${esc(task.title)}</option>`)
      .join("");
    openModal(`
    <form id="form-note">
      <h3>New handoff note</h3>
      <div class="field">
        <label for="n-author">Author</label>
        <input class="input" id="n-author" name="author" required maxlength="100" placeholder="Es. codex, claude, opencode, oppure il tuo nome" />
      </div>
      <div class="field">
        <label for="n-outcome">Outcome</label>
        <textarea class="input" id="n-outcome" name="outcome" required rows="3" maxlength="8000" placeholder="What was accomplished in this work session?"></textarea>
      </div>
      <div class="field">
        <label for="n-artifact">Riferimento artifact</label>
        <input class="input" id="n-artifact" name="artifact_ref" maxlength="500" placeholder="Percorso relativo al repository, es. docs/handoff-3.md" />
        <p class="hint">Relative to the project repository. MyHub stores this as metadata and does not access the files.</p>
      </div>
      <div class="field">
        <label for="n-next">Next step</label>
        <textarea class="input" id="n-next" name="next_step" rows="2" maxlength="4000" placeholder="Da dove riprende chi segue?"></textarea>
      </div>
      <div class="field">
        <label for="n-task">Related task (optional)</label>
        <select class="input" id="n-task" name="task_id">
          <option value="">— none —</option>
          ${options}
        </select>
      </div>
      <div class="form-error" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn btn-primary">Add note</button>
      </div>
    </form>`);
  }

  function errorBanner(error) {
    return `<div class="error-banner" role="alert"><strong>The operation could not be completed.</strong><br/>${esc(error.message)}</div>`;
  }

  // ---------------------------------------------------------------- modali

  function openModal(html) {
    $("#modal-root").innerHTML = `
    <div class="modal-overlay" data-action="close-modal">
      <div class="modal" role="dialog" aria-modal="true">${html}</div>
    </div>`;
    const first = $("#modal-root input, #modal-root textarea, #modal-root select");
    first?.focus();
  }

  function closeModal() {
    $("#modal-root").innerHTML = "";
  }

  function showFormError(form, message) {
    const box = form.querySelector(".form-error");
    if (box) {
      box.textContent = message;
      box.hidden = false;
    }
  }

  function formData(form) {
    const data = {};
    for (const input of form.querySelectorAll("input, textarea, select")) {
      if (input.name) data[input.name] = input.value;
    }
    return data;
  }

  function openProjectForm(project = null) {
    const isEdit = project !== null;
    openModal(`
    <form id="form-project" data-id="${isEdit ? esc(project.id) : ""}" data-revision="${isEdit ? project.revision : ""}">
      <h3>${isEdit ? "Edit project" : "New project"}</h3>
      <div class="field">
        <label for="f-title">Title</label>
        <input class="input" id="f-title" name="title" required maxlength="200" value="${isEdit ? esc(project.title) : ""}" placeholder="Es. Prototype bridge MQTT" />
      </div>
      <div class="field">
        <label for="f-summary">Summary</label>
        <textarea class="input" id="f-summary" name="summary" rows="3" maxlength="4000" placeholder="Che cosa tiene insieme questo lavoro?">${isEdit ? esc(project.summary) : ""}</textarea>
      </div>
      <div class="field">
        <label for="f-repo">Percorso repository</label>
        <input class="input" id="f-repo" name="repo_path" maxlength="500" value="${isEdit ? esc(project.repo_path) : ""}" placeholder="e.g. ~/workspace/my-project" />
        <p class="hint">Metadato informativo: MyHub non accede al filesystem.</p>
      </div>
      <div class="field">
        <label for="f-phase">Phase</label>
        <select class="input" id="f-phase" name="phase">
          ${Object.entries(PROJECT_PHASE)
            .map(([value, label]) => `<option value="${value}" ${isEdit && project.phase === value ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
      </div>
      ${isEdit ? `<p class="hint">Current revision ${project.revision}: if the project changed elsewhere, saving will fail. Reload and retry.</p>` : ""}
      <div class="form-error" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Save changes" : "Create project"}</button>
      </div>
    </form>`);
  }

  function openTaskForm(task = null) {
    const isEdit = task !== null;
    openModal(`
    <form id="form-task" data-id="${isEdit ? esc(task.id) : ""}" data-revision="${isEdit ? task.revision : ""}">
      <h3>${isEdit ? "Edit task" : "New task"}</h3>
      <div class="field">
        <label for="t-title">Title</label>
        <input class="input" id="t-title" name="title" required maxlength="300" value="${isEdit ? esc(task.title) : ""}" placeholder="Es. Scrivi i test di integrazione" />
      </div>
      <div class="field">
        <label for="t-detail">Detailso</label>
        <textarea class="input" id="t-detail" name="detail" rows="4" maxlength="8000" placeholder="Contesto, criteri di completamento, note tecniche…">${isEdit ? esc(task.detail) : ""}</textarea>
      </div>
      <div class="field">
        <label for="t-status">Stato</label>
        <select class="input" id="t-status" name="status">
          ${Object.entries(TASK_STATUS)
            .map(([value, label]) => `<option value="${value}" ${isEdit && task.status === value ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
      </div>
      ${isEdit ? `<p class="hint">Current revision ${task.revision}: if the task changed elsewhere, saving will fail. Reload and retry.</p>` : ""}
      <div class="form-error" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Save changes" : "Create task"}</button>
      </div>
    </form>`);
  }

  // ----------------------------------------------------------------- toast

  function toast(message, kind = "info") {
    const root = $("#toast-root");
    const element = document.createElement("div");
    element.className = `toast toast-${kind}`;
    element.textContent = message;
    root.append(element);
    setTimeout(() => {
      element.classList.add("toast-out");
      setTimeout(() => element.remove(), 350);
    }, 4000);
  }

  // ------------------------------------------------------------- eventi UI

  document.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-action]");
    if (target === null) return;
    const action = target.dataset.action;

    switch (action) {
      case "new-project":
        openProjectForm();
        break;
      case "import-prototype":
        event.preventDefault();
        event.stopPropagation();
        void importPrototype();
        break;
      case "launch-game":
        event.preventDefault();
        event.stopPropagation();
        void launchSelectedProjects(target);
        break;
      case "open-project":
        window.location.hash = `#/p/${target.dataset.id}`;
        break;
      case "open-community": window.location.hash = "#/community"; break;
      case "open-mcp": window.location.hash = "#/mcp"; break;
      case "install-community": {
        const bridge = window.myhubDesktop;
        if (!bridge?.importCommunity) { toast("Community installation is available in the desktop app.", "error"); break; }
        target.disabled = true;
        try {
          const result = await bridge.importCommunity(target.dataset.url);
          toast(`Prototype imported: ${result.project.title}`, "success");
        } catch (error) { toast(error.message, "error"); }
        finally { target.disabled = false; }
        break;
      }
      case "edit-project":
        if (state.detail) openProjectForm(state.detail.project);
        break;
      case "new-task":
        openTaskForm();
        break;
      case "edit-task": {
        const task = state.detail?.tasks.find((item) => item.id === target.dataset.id);
        if (task) openTaskForm(task);
        break;
      }
      case "filter-tasks":
        if (state.detail) {
          state.taskFilter = target.dataset.filter;
          $("#view").innerHTML = renderProjectHtml(state.detail);
        }
        break;
      case "new-note":
        openNoteForm();
        break;
      case "refresh-handoff":
        if (state.projectId) void loadHandoff(state.projectId);
        break;
      case "copy-handoff":
        if (state.handoff) void copyHandoff();
        break;
      case "close-modal":
        if (event.target === target) closeModal();
        break;
      default:
        break;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeModal();
  });

  document.addEventListener("change", async (event) => {
    const select = event.target.closest('select[data-action="task-status"]');
    if (select === null) return;
    const id = select.dataset.id;
    const revision = Number(select.dataset.revision);
    const status = select.value;
    try {
      await api("PATCH", `/api/tasks/${encodeURIComponent(id)}`, { status, revision });
      toast("Task updated.", "success");
      await reloadDetail();
    } catch (error) {
      toast(error.message, "error");
      await reloadDetail();
    }
  });

  async function copyHandoff() {
    if (!state.handoff) return;
    const markdown = handoffMarkdown(state.handoff);
    try {
      await navigator.clipboard.writeText(markdown);
      toast("Riepilogo handoff copiato in Markdown.", "success");
    } catch {
      const area = document.createElement("textarea");
      area.value = markdown;
      document.body.append(area);
      area.select();
      try {
        document.execCommand("copy");
        toast("Riepilogo handoff copiato in Markdown.", "success");
      } catch {
        toast("Copy non riuscita: il browser ha negato l'accesso agli appunti.", "error");
      }
      area.remove();
    }
  }

  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("form");
    if (form === null) return;
    event.preventDefault();

    if (form.id === "community-form") {
      const repo = new FormData(form).get("repo").trim();
      const repos = JSON.parse(localStorage.getItem("myhub-community-repos") || "[]");
      if (!repos.includes(repo)) repos.push(repo);
      localStorage.setItem("myhub-community-repos", JSON.stringify(repos));
      await renderCommunity();
      await loadCommunityRepo(repo);
      return;
    }

    if (form.id === "form-project") {
      const data = formData(form);
      const id = form.dataset.id;
      try {
        if (id) {
          await api("PATCH", `/api/projects/${encodeURIComponent(id)}`, { ...data, revision: Number(form.dataset.revision) });
          toast("Project updated.", "success");
        } else {
          const { project } = await api("POST", "/api/projects", data);
          toast("Project created.", "success");
          window.location.hash = `#/p/${project.id}`;
        }
        closeModal();
        if (id) await reloadDetail();
        else await renderDashboard();
      } catch (error) {
        if (error.status === 409) {
          showFormError(form, "This project was changed by another process (UI or MCP client). Reload and retry.");
        } else {
          showFormError(form, error.message);
        }
      }
      return;
    }

    if (form.id === "form-task") {
      const data = formData(form);
      const id = form.dataset.id;
      try {
        if (id) {
          await api("PATCH", `/api/tasks/${encodeURIComponent(id)}`, { ...data, revision: Number(form.dataset.revision) });
          toast("Task updated.", "success");
        } else if (state.projectId) {
          await api("POST", `/api/projects/${encodeURIComponent(state.projectId)}/tasks`, data);
          toast("Task created.", "success");
        }
        closeModal();
        await reloadDetail();
      } catch (error) {
        if (error.status === 409) {
          showFormError(form, "This task was changed by another process (UI or MCP client). Reload and retry.");
        } else {
          showFormError(form, error.message);
        }
      }
      return;
    }

    if (form.id === "form-note") {
      const data = formData(form);
      if (state.projectId) {
        try {
          await api("POST", `/api/projects/${encodeURIComponent(state.projectId)}/notes`, data);
          toast("Nota di handoff aggiunta.", "success");
          closeModal();
          await reloadDetail();
        } catch (error) {
          showFormError(form, error.message);
        }
      }
    }
  });

  // -------------------------------------------------------------- avvio

  async function loadFooterMeta() {
    try {
      const health = await api("GET", "/api/health");
      $("#footer-meta").textContent = `MyHub ${health.version} · database: ${health.db_path}`;
    } catch {
      $("#footer-meta").textContent = "MyHub";
    }
  }

  route();
  loadFooterMeta();
})();
