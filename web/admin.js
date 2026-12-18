/* Sonora — panneau d'administration */
(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const esc = (value = "") =>
    String(value).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);

  const fmtBytes = (bytes) => {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} o`;
    const units = ["Ko", "Mo", "Go", "To"];
    let size = value / 1024;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
  };

  const state = {
    library: null,
    stats: null,
    pending: [],
    filter: "",
    visible: 140,
    uploading: false,
  };

  const loginView = $("#loginView");
  const adminView = $("#adminView");

  function showLogin() {
    loginView.hidden = false;
    adminView.hidden = true;
    setTimeout(() => $("#loginPassword")?.focus(), 80);
  }

  function showAdmin() {
    loginView.hidden = true;
    adminView.hidden = false;
  }

  function toast(message, kind = "") {
    const box = $("#toasts");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = message;
    box.appendChild(el);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity .2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3600);
  }

  class AuthError extends Error {}

  async function api(path, options = {}) {
    const response = await fetch(path, {
      cache: "no-store",
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = text;
    }
    if (response.status === 401) {
      throw new AuthError((data && data.error) || "Authentification requise");
    }
    if (!response.ok) {
      const message =
        (data && (data.error || data.message)) || `Erreur HTTP ${response.status}`;
      throw new Error(message);
    }
    return data;
  }

  function handleError(error) {
    if (error instanceof AuthError) {
      showLogin();
      return;
    }
    console.error(error);
    toast(error.message || "Une erreur est survenue", "err");
  }

  // ----------------------------------------------------------
  // Chargement
  // ----------------------------------------------------------

  async function refresh() {
    const [library, stats] = await Promise.all([
      api("/api/library"),
      api("/api/admin/stats"),
    ]);
    state.library = library;
    state.stats = stats;
    showAdmin();
    renderStats();
    renderTracks();
  }

  function renderStats() {
    const stats = state.stats;
    if (!stats) return;
    $("#statTracks").textContent = stats.tracks;
    $("#statAlbums").textContent = stats.albums;
    $("#statArtists").textContent = stats.artists;
    $("#statSize").textContent = fmtBytes(stats.totalBytes);
    $("#statScan").textContent = stats.scannedAt
      ? new Date(Number(stats.scannedAt) * 1000).toLocaleTimeString("fr-FR", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : "—";
    const ffmpeg = $("#statFfmpeg");
    ffmpeg.textContent = stats.ffmpeg ? "Prêt" : "Absent";
    ffmpeg.classList.toggle("ok", Boolean(stats.ffmpeg));
    ffmpeg.classList.toggle("bad", !stats.ffmpeg);
    const badge = $("#ffmpegBadge");
    badge.hidden = false;
    badge.textContent = stats.ffmpeg ? "MP3 320 kbps prêt" : "FFmpeg absent";
    badge.classList.toggle("ok", Boolean(stats.ffmpeg));
    badge.classList.toggle("bad", !stats.ffmpeg);
    $("#musicDir").textContent = stats.musicDir;
    $("#trackCount").textContent = `${stats.tracks} titre${
      stats.tracks === 1 ? "" : "s"
    } · ${stats.albums} album${stats.albums === 1 ? "" : "s"} · ${fmtBytes(
      stats.totalBytes
    )}${stats.scanErrors ? ` · ${stats.scanErrors} illisible(s)` : ""}`;
  }

  function filteredTracks() {
    const tracks = state.library?.tracks || [];
    const query = state.filter
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (!query) return tracks;
    return tracks.filter((track) =>
      [track.title, track.artist, track.album, track.albumArtist, track.genre]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .includes(query)
    );
  }

  function coverMarkup(track) {
    if (track.cover) {
      return `<img class="track-cover" loading="lazy" src="/api/cover/${encodeURIComponent(
        track.cover
      )}" alt="" />`;
    }
    return `<span class="track-cover" aria-hidden="true">♪</span>`;
  }

  function renderTracks() {
    const list = $("#trackList");
    if (!state.library) return;
    const tracks = filteredTracks();
    const shown = tracks.slice(0, state.visible);

    if (!shown.length) {
      list.innerHTML = state.filter
        ? `<p class="track-dim" style="padding:22px 4px">Aucun titre ne correspond à « ${esc(
            state.filter
          )} ».</p>`
        : `<p class="track-dim" style="padding:22px 4px">Aucun titre. Ajoute des fichiers ci-dessus.</p>`;
      $("#moreBtn").hidden = true;
      return;
    }

    list.innerHTML = shown
      .map(
        (track) => `<div class="track-row">
          ${coverMarkup(track)}
          <span class="track-title" title="${esc(track.title)}">${esc(
          track.title
        )}</span>
          <span class="track-dim" title="${esc(track.artist)}">${esc(
          track.artist
        )}</span>
          <span class="track-dim track-album" title="${esc(track.album)}">${esc(
          track.album
        )}</span>
          <span class="track-format">${esc(
            (track.mime || "").split("/")[1] || "audio"
          )}</span>
          <span class="track-size track-size">${fmtBytes(track.size)}</span>
          <button class="delete-btn" type="button" title="Supprimer" aria-label="Supprimer ${esc(
            track.title
          )}" data-delete="${esc(track.id)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/></svg>
          </button>
        </div>`
      )
      .join("");

    $("#moreBtn").hidden = tracks.length <= state.visible;
    $("#trackCount").textContent = state.filter
      ? `${tracks.length} résultat${tracks.length === 1 ? "" : "s"} sur ${
          state.library.tracks.length
        } titres`
      : `${state.library.tracks.length} titre${
          state.library.tracks.length === 1 ? "" : "s"
        } · ${state.library.albums.length} album${
          state.library.albums.length === 1 ? "" : "s"
        } · ${fmtBytes(state.stats?.totalBytes)}`;
  }

  // ----------------------------------------------------------
  // File d'envoi
  // ----------------------------------------------------------

  function addFiles(fileList) {
    const existing = new Set(state.pending.map((item) => item.key));
    for (const file of fileList) {
      const relative = file.webkitRelativePath || file.name;
      const key = `${relative}:${file.size}:${file.lastModified}`;
      if (existing.has(key)) continue;
      existing.add(key);
      state.pending.push({ file, path: relative, key });
    }
    renderQueue();
  }

  function renderQueue() {
    const queue = $("#queue");
    const list = $("#queueList");
    queue.hidden = state.pending.length === 0;
    $("#uploadBtn").disabled = state.pending.length === 0 || state.uploading;
    const total = state.pending.reduce((sum, item) => sum + item.file.size, 0);
    $("#queueSummary").textContent = `${state.pending.length} fichier${
      state.pending.length === 1 ? "" : "s"
    } · ${fmtBytes(total)}`;
    list.innerHTML = state.pending
      .map(
        (item, index) => `<li>
          <span class="q-name" title="${esc(item.path)}">${esc(item.path)}</span>
          <span class="q-size">${fmtBytes(item.file.size)}</span>
          <button type="button" data-remove="${index}" aria-label="Retirer">✕</button>
        </li>`
      )
      .join("");
  }

  function clearQueue() {
    state.pending = [];
    renderQueue();
  }

  async function upload() {
    if (state.uploading || !state.pending.length) return;
    state.uploading = true;
    renderQueue();

    const destination = $("#folderInput").value
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");

    const form = new FormData();
    if (destination) form.append("folder", destination);
    form.append("convert", $("#convertToggle").checked ? "1" : "0");
    for (const item of state.pending) {
      const relative = destination
        ? `${destination}/${item.path}`
        : item.path;
      form.append("paths", relative);
      form.append("file", item.file, item.file.name);
    }

    $("#progressWrap").hidden = false;
    $("#progressBar").style.width = "0%";
    $("#progressText").textContent = `Envoi de ${state.pending.length} fichier${
      state.pending.length === 1 ? "" : "s"
    }…`;

    try {
      const result = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/admin/upload");
        xhr.responseType = "text";
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable) return;
          const percent = Math.min(100, (event.loaded / event.total) * 100);
          $("#progressBar").style.width = `${percent.toFixed(1)}%`;
          $("#progressText").textContent = `${percent.toFixed(0)} % · ${fmtBytes(
            event.loaded
          )} / ${fmtBytes(event.total)}`;
        };
        xhr.onload = () => {
          let data = null;
          try {
            data = JSON.parse(xhr.responseText);
          } catch (_) {
            data = null;
          }
          if (xhr.status === 401) return reject(new AuthError("auth"));
          if (xhr.status < 200 || xhr.status >= 300) {
            return reject(
              new Error(
                (data && data.error) || `Échec de l'envoi (HTTP ${xhr.status})`
              )
            );
          }
          resolve(data || {});
        };
        xhr.onerror = () =>
          reject(new Error("Connexion interrompue pendant l'envoi"));
        xhr.onabort = () => reject(new Error("Envoi annulé"));
        xhr.send(form);
      });

      const saved = result.saved || 0;
      const failed = result.failed || 0;
      const errors = (result.files || []).filter((file) => file.status !== "ok");
      if (saved) {
        const converted = (result.files || []).filter(
          (file) => file.status === "ok" && /converti/.test(file.message || "")
        ).length;
        toast(
          `${saved} fichier${saved === 1 ? "" : "s"} ajouté${
            saved === 1 ? "" : "s"
          }${converted ? ` · ${converted} converti${converted === 1 ? "" : "s"} en MP3 320` : ""}`,
          "ok"
        );
      }
      if (failed) {
        const detail = errors
          .slice(0, 2)
          .map((file) => `${file.name} : ${file.message || "refusé"}`)
          .join(" · ");
        toast(
          `${failed} fichier${failed === 1 ? "" : "s"} refusé${
            failed === 1 ? "" : "s"
          }${detail ? ` — ${detail}` : ""}`,
          "err"
        );
      }
      if (result.scanError) {
        toast(`Scan impossible : ${result.scanError}`, "err");
      }
      clearQueue();
      await refresh();
    } catch (error) {
      if (error instanceof AuthError) {
        showLogin();
      } else {
        toast(error.message || "Échec de l'envoi", "err");
      }
    } finally {
      state.uploading = false;
      $("#progressWrap").hidden = true;
      renderQueue();
    }
  }

  async function importUrl() {
    const button = $("#importUrlBtn");
    if (button.disabled) return;
    const url = $("#urlInput").value.trim();
    if (!url) {
      toast("Colle d'abord un lien", "err");
      $("#urlInput").focus();
      return;
    }
    button.disabled = true;
    const label = button.textContent;
    button.textContent = "Import en cours…";
    try {
      const result = await api("/api/admin/import-url", {
        method: "POST",
        body: JSON.stringify({
          url,
          convert: $("#urlConvert").checked,
          folder: $("#urlFolder").value.trim(),
        }),
      });
      const file = (result.files || [])[0];
      const detail = file?.message ? ` · ${file.message}` : "";
      toast(
        `${file?.name || "Fichier"} importé${detail}`,
        "ok"
      );
      if (result.scanError) toast(`Scan impossible : ${result.scanError}`, "err");
      $("#urlInput").value = "";
      await refresh();
    } catch (error) {
      handleError(error);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  // ----------------------------------------------------------
  // Actions
  // ----------------------------------------------------------

  async function removeTrack(id) {
    const track = state.library?.tracks.find((item) => item.id === id);
    if (!track) return;
    const ok = window.confirm(
      `Supprimer « ${track.title} » ?\n\nLe fichier sera effacé du disque et ne pourra pas être récupéré.`
    );
    if (!ok) return;
    try {
      await api("/api/admin/delete", {
        method: "POST",
        body: JSON.stringify({ id }),
      });
      toast("Titre supprimé", "ok");
      await refresh();
    } catch (error) {
      handleError(error);
    }
  }

  async function rescan() {
    const button = $("#rescanBtn");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Scan en cours…";
    try {
      await api("/api/rescan", { method: "POST" });
      await refresh();
      toast("Bibliothèque actualisée", "ok");
    } catch (error) {
      handleError(error);
    } finally {
      button.disabled = false;
      button.textContent = "Actualiser le scan";
    }
  }

  function bind() {
    $("#loginForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorBox = $("#loginError");
      errorBox.textContent = "";
      const button = event.submitter;
      if (button) button.disabled = true;
      try {
        await api("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({ password: $("#loginPassword").value }),
        });
        $("#loginPassword").value = "";
        await refresh();
      } catch (error) {
        errorBox.textContent =
          error instanceof AuthError
            ? error.message || "Mot de passe d'administration incorrect."
            : error.message || "Connexion impossible.";
      } finally {
        if (button) button.disabled = false;
      }
    });

    $("#logoutBtn").addEventListener("click", async () => {
      try {
        await api("/api/logout", { method: "POST" });
      } catch (_) {}
      location.href = "/";
    });

    $("#rescanBtn").addEventListener("click", rescan);

    const dropZone = $("#dropZone");
    const fileInput = $("#fileInput");
    const folderPicker = $("#folderInputPicker");

    dropZone.addEventListener("click", () => fileInput.click());
    dropZone.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        fileInput.click();
      }
    });
    $("#pickFilesBtn").addEventListener("click", () => fileInput.click());
    $("#pickFolderBtn").addEventListener("click", () => folderPicker.click());

    fileInput.addEventListener("change", () => {
      addFiles(fileInput.files);
      fileInput.value = "";
    });
    folderPicker.addEventListener("change", () => {
      addFiles(folderPicker.files);
      folderPicker.value = "";
    });

    for (const type of ["dragenter", "dragover"]) {
      dropZone.addEventListener(type, (event) => {
        event.preventDefault();
        dropZone.classList.add("over");
      });
    }
    for (const type of ["dragleave", "drop"]) {
      dropZone.addEventListener(type, (event) => {
        event.preventDefault();
        dropZone.classList.remove("over");
      });
    }
    dropZone.addEventListener("drop", (event) => {
      if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
    });

    $("#queueList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove]");
      if (!button) return;
      state.pending.splice(Number(button.dataset.remove), 1);
      renderQueue();
    });
    $("#clearQueueBtn").addEventListener("click", clearQueue);
    $("#uploadBtn").addEventListener("click", upload);
    $("#importUrlBtn").addEventListener("click", importUrl);
    $("#urlInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        importUrl();
      }
    });

    let filterTimer = 0;
    $("#filterInput").addEventListener("input", () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => {
        state.filter = $("#filterInput").value;
        state.visible = 140;
        renderTracks();
      }, 120);
    });

    $("#trackList").addEventListener("click", (event) => {
      const button = event.target.closest("[data-delete]");
      if (button) removeTrack(button.dataset.delete);
    });

    $("#moreBtn").addEventListener("click", () => {
      state.visible += 200;
      renderTracks();
    });
  }

  async function start() {
    bind();
    try {
      await refresh();
    } catch (error) {
      if (error instanceof AuthError) {
        showLogin();
      } else {
        handleError(error);
        showLogin();
      }
    }
  }

  start();
})();
