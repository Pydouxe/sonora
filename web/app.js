/* ============================================================
   Sonora — application web
   ============================================================ */
(() => {
  "use strict";

  // ----------------------------------------------------------
  // Utilitaires
  // ----------------------------------------------------------

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const escapeMap = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  const esc = (value = "") => String(value).replace(/[&<>"']/g, (c) => escapeMap[c]);

  const icon = (name) =>
    `<svg class="ico" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  const norm = (value = "") =>
    String(value)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

  const hue = (value = "") => {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
    }
    return hash % 360;
  };

  const fmtTime = (seconds) => {
    let total = Number(seconds);
    if (!Number.isFinite(total) || total < 0) total = 0;
    total = Math.round(total);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${m}:${String(s).padStart(2, "0")}`;
  };

  const fmtLong = (seconds) => {
    const total = Number(seconds) || 0;
    const minutes = Math.round(total / 60);
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
  };

  const plural = (count, singular, pluralForm = `${singular}s`) =>
    `${count} ${count === 1 ? singular : pluralForm}`;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ----------------------------------------------------------
  // Paramètres et données locales
  // ----------------------------------------------------------

  const SETTINGS_KEY = "sonora.settings.v1";
  const STATS_KEY = "sonora.stats.v1";
  const STATS_PENDING_KEY = "sonora.stats.pending.v1";
  const STATS_SYNC_KEY = "sonora.stats-sync.v1";

  const DEFAULT_SETTINGS = {
    theme: "dark",
    accent: "violet",
    reducedMotion: false,
    animatedArt: true,
    compact: false,
    transition: 2,
    radio: true,
    sort: "artist",
    eqEnabled: false,
    eqPreset: "flat",
    eqGains: [0, 0, 0, 0, 0, 0, 0],
  };

  const EQ_BANDS = [60, 170, 350, 1000, 3500, 8000, 14000];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0, 0, 0],
    bass: [6, 4, 1, 0, -1, 0, 2],
    vocal: [-2, -1, 2, 4, 3, 1, -1],
    rock: [4, 2, -1, -2, 2, 4, 5],
    electro: [5, 4, 2, 0, 1, 3, 5],
    podcast: [-4, -2, 2, 4, 4, 2, -2],
    custom: [0, 0, 0, 0, 0, 0, 0],
  };

  const EQ_PRESET_LABELS = {
    flat: "Plat",
    bass: "Basses",
    vocal: "Voix",
    rock: "Rock",
    electro: "Électro",
    podcast: "Podcast",
    custom: "Perso",
  };

  const ACCENTS = {
    violet: { a: "#a78bfa", b: "#d957f0", c: "#ff5f8f" },
    rose: { a: "#ff8fb8", b: "#f05ea6", c: "#ff8a5c" },
    ocean: { a: "#6ea8ff", b: "#4fc3f7", c: "#7c6bff" },
    emerald: { a: "#5ee0b0", b: "#35c9a0", c: "#9be15d" },
    sunset: { a: "#ffb454", b: "#ff7a59", c: "#ff5f8f" },
    mono: { a: "#d8d8e8", b: "#a9a9c0", c: "#e8e8f4" },
  };

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }

  const savedSettings = readJson(SETTINGS_KEY, {});
  const settings = { ...DEFAULT_SETTINGS, ...savedSettings };
  if (
    !Array.isArray(settings.eqGains) ||
    settings.eqGains.length !== EQ_BANDS.length
  ) {
    settings.eqGains = [...DEFAULT_SETTINGS.eqGains];
  }
  if (!EQ_PRESETS[settings.eqPreset]) settings.eqPreset = "flat";
  if (!ACCENTS[settings.accent]) settings.accent = "violet";

  const savedStats = readJson(STATS_KEY, {});
  const stats = {
    seconds: Number(savedStats.seconds) || 0,
    plays: Number(savedStats.plays) || 0,
    tracks: savedStats.tracks && typeof savedStats.tracks === "object"
      ? savedStats.tracks
      : {},
    recent: Array.isArray(savedStats.recent) ? savedStats.recent : [],
  };

  // Statistiques d'écoute : les totaux viennent du serveur (partagés entre
  // tous les appareils) et `pendingStats` contient les deltas locaux pas encore
  // acquittés (lecture en cours, hors-ligne, première migration…).
  const savedPending = readJson(STATS_PENDING_KEY, {});
  const pendingStats = {
    seconds: Number(savedPending.seconds) || 0,
    plays: Number(savedPending.plays) || 0,
    tracks:
      savedPending.tracks && typeof savedPending.tracks === "object"
        ? savedPending.tracks
        : {},
    recent: Array.isArray(savedPending.recent) ? savedPending.recent : [],
  };

  let statsSaveTimer = 0;
  let statsFlushTimer = 0;
  let statsFlushInFlight = false;
  let statsFlushAgain = false;
  let statsMigrating = false;

  // ----------------------------------------------------------
  // État
  // ----------------------------------------------------------

  const STORAGE_KEY = "sonora.state.v1";
  const MIGRATION_KEY = "sonora.sync.v1";
  const VOLUME_FIX_KEY = "sonora.volume-fix.v1";

  const state = {
    lib: null,
    tracksById: new Map(),
    albumsById: new Map(),
    albumsByArtist: new Map(),
    loading: true,
    loadError: false,
    scanning: false,
    autotagging: false,
    autotagMessage: "",
    autotagDetails: null,
    view: "home",
    albumId: null,
    artist: null,
    query: "",
    queue: [],
    index: -1,
    shuffle: false,
    shuffleBag: [],
    shuffleHistory: [],
    repeat: "off",
    autoCount: 0,
    // Titres de la playlist d'origine : borne le shuffle et la lecture auto.
    queueScope: null,
    favorites: new Set(),
    playlists: [],
    playlistsById: new Map(),
    playlistId: null,
    userDataReady: false,
    volume: 1,
    playing: false,
    seeking: false,
    nowPlayingOpen: false,
    queueOpen: false,
    restoredTime: 0,
  };

  let contexts = new Map();
  let contextSeq = 0;
  let saveTimer = 0;
  let positionTimer = 0;
  let lastErrorTrack = null;

  let audioA = $("#audio");
  let audioB = $("#audioB");
  // Élément actif : il change au moment où le mix bascule sur le titre suivant.
  let audio = audioA;
  const main = $("#main");
  const topbar = $(".topbar");
  const searchInput = $("#searchInput");
  const searchClear = $("#searchClear");
  const nowPlaying = $("#nowplaying");
  const queueSheet = $("#queueSheet");
  const authGate = $("#authGate");

  // ----------------------------------------------------------
  // Préférences : application, audio, statistiques
  // ----------------------------------------------------------

  let audioGraph = null;
  let audioCtx = null;
  const audioChains = new Map();
  // Multiplicateur de mixage par lecteur (fondu, crossfade, pause…).
  // Le volume réel est toujours state.volume × mix.
  let elementMix = new Map([
    [audioA, 1],
    [audioB, 1],
  ]);
  let elementRamps = new Map();
  // Sur iOS le volume d'un <audio> est en lecture seule : sans Web Audio on
  // ne tente pas de fondu de volume, pour éviter deux titres superposés.
  let elementVolumeSupported = null;
  let sleepDeadline = 0;
  let installPrompt = null;

  function isStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
  }
  let sleepTicker = 0;
  let lastStatsTick = 0;
  let lastStatsSaved = 0;
  let lastMarkedTrack = null;
  let fadeTrack = null;
  let suppressPauseFadeUntil = 0;
  let lastPresenceAt = 0;
  let lastPresenceKey = "";

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {
      /* quota / mode privé */
    }
  }

  function normalizeStats(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const tracks = {};
    if (source.tracks && typeof source.tracks === "object") {
      for (const [id, count] of Object.entries(source.tracks)) {
        const value = Number(count);
        if (id && Number.isFinite(value) && value > 0) tracks[id] = value;
      }
    }
    return {
      seconds: Math.max(0, Number(source.seconds) || 0),
      plays: Math.max(0, Math.floor(Number(source.plays) || 0)),
      tracks,
      recent: Array.isArray(source.recent)
        ? source.recent.filter((id) => typeof id === "string" && id)
        : [],
    };
  }

  function cloneStats(source) {
    return {
      seconds: source.seconds,
      plays: source.plays,
      tracks: { ...source.tracks },
      recent: [...source.recent],
    };
  }

  function hasPendingStats() {
    return (
      pendingStats.seconds > 0.01 ||
      pendingStats.plays > 0 ||
      pendingStats.recent.length > 0 ||
      Object.keys(pendingStats.tracks).length > 0
    );
  }

  function addStatsTo(target, delta) {
    target.seconds += delta.seconds || 0;
    target.plays += delta.plays || 0;
    for (const [id, count] of Object.entries(delta.tracks || {})) {
      target.tracks[id] = (Number(target.tracks[id]) || 0) + (Number(count) || 0);
    }
    for (const id of delta.recent || []) {
      target.recent = [id, ...target.recent.filter((existing) => existing !== id)];
    }
    target.recent = target.recent.slice(0, 60);
  }

  function subtractStatsFrom(target, batch) {
    target.seconds = Math.max(0, target.seconds - (batch.seconds || 0));
    target.plays = Math.max(0, target.plays - (batch.plays || 0));
    for (const [id, count] of Object.entries(batch.tracks || {})) {
      const left = (Number(target.tracks[id]) || 0) - (Number(count) || 0);
      if (left > 0) target.tracks[id] = left;
      else delete target.tracks[id];
    }
    for (const id of batch.recent || []) {
      const index = target.recent.indexOf(id);
      if (index >= 0) target.recent.splice(index, 1);
    }
  }

  function savePendingStats() {
    try {
      localStorage.setItem(STATS_PENDING_KEY, JSON.stringify(pendingStats));
    } catch (_) {
      /* quota / mode privé */
    }
  }

  function saveStats() {
    window.clearTimeout(statsSaveTimer);
    try {
      localStorage.setItem(STATS_KEY, JSON.stringify(stats));
    } catch (_) {
      /* quota / mode privé */
    }
    savePendingStats();
  }

  function saveStatsSoon() {
    window.clearTimeout(statsSaveTimer);
    statsSaveTimer = window.setTimeout(saveStats, 800);
  }

  // Remplace les totaux affichés par ceux du serveur en gardant par-dessus les
  // deltas locaux pas encore envoyés (lecture en cours, hors-ligne…).
  function applyServerStats(raw) {
    const clean = normalizeStats(raw);
    const pending = cloneStats(pendingStats);
    stats.seconds = clean.seconds;
    stats.plays = clean.plays;
    stats.tracks = clean.tracks;
    stats.recent = clean.recent;
    addStatsTo(stats, pending);
  }

  function markStatsMigrated() {
    try {
      localStorage.setItem(STATS_SYNC_KEY, "1");
    } catch (_) {
      /* quota / mode privé */
    }
  }

  function queueStatsFlush(delay = 1200) {
    if (statsFlushTimer || statsMigrating) return;
    statsFlushTimer = window.setTimeout(() => {
      statsFlushTimer = 0;
      void flushStats();
    }, delay);
  }

  async function flushStats({ keepalive = false, migrate = false } = {}) {
    if (!state.userDataReady) return false;
    if (statsFlushInFlight) {
      statsFlushAgain = true;
      return false;
    }
    if (!hasPendingStats()) return true;

    const batch = cloneStats(pendingStats);
    statsFlushInFlight = true;
    let success = false;
    try {
      const data = await apiJson("/api/stats", {
        method: "POST",
        body: JSON.stringify(batch),
        keepalive,
      });
      if (data && data.stats) {
        subtractStatsFrom(pendingStats, batch);
        applyServerStats(data.stats);
        saveStats();
        success = true;
        if (migrate) markStatsMigrated();
      }
    } catch (_) {
      /* réseau coupé : les deltas restent en attente et seront renvoyés */
    } finally {
      statsFlushInFlight = false;
      if (hasPendingStats() && statsFlushAgain) {
        statsFlushAgain = false;
        queueStatsFlush(1500);
      } else {
        statsFlushAgain = false;
      }
    }
    return success;
  }

  // Appelé quand le serveur renvoie les statistiques partagées (chargement,
  // retour sur l'app). Première fois sur un appareil : les statistiques déjà
  // accumulées localement sont envoyées au serveur pour être réunies.
  async function syncStatsFromServer(serverStats) {
    if (statsMigrating || statsFlushInFlight) return;
    if (localStorage.getItem(STATS_SYNC_KEY) !== "1") {
      statsMigrating = true;
      const local = normalizeStats(stats);
      pendingStats.seconds = local.seconds;
      pendingStats.plays = local.plays;
      pendingStats.tracks = { ...local.tracks };
      pendingStats.recent = [...local.recent].reverse();
      savePendingStats();
      const ok = await flushStats({ migrate: true });
      statsMigrating = false;
      if (!ok) return;
      if (hasPendingStats()) queueStatsFlush(800);
      return;
    }
    applyServerStats(serverStats);
    saveStats();
    if (hasPendingStats()) queueStatsFlush(800);
  }

  function resolveTheme() {
    if (settings.theme === "auto") {
      return window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
    }
    return settings.theme === "light" ? "light" : "dark";
  }

  function applySettings() {
    const root = document.documentElement;
    root.dataset.theme = resolveTheme();

    const accent = ACCENTS[settings.accent] || ACCENTS.violet;
    root.style.setProperty("--accent", accent.a);
    root.style.setProperty("--accent-2", accent.b);
    root.style.setProperty("--accent-3", accent.c);
    root.style.setProperty(
      "--grad",
      `linear-gradient(120deg, ${accent.a} 0%, ${accent.b} 52%, ${accent.c} 100%)`
    );
    root.style.setProperty(
      "--grad-soft",
      `linear-gradient(120deg, ${hexAlpha(accent.a, 0.22)}, ${hexAlpha(
        accent.c,
        0.14
      )})`
    );

    document.body.classList.toggle("compact", Boolean(settings.compact));
    document.body.classList.toggle(
      "reduce-motion",
      Boolean(settings.reducedMotion)
    );
    document.body.classList.toggle(
      "animate-art",
      Boolean(settings.animatedArt)
    );

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        "content",
        resolveTheme() === "light" ? "#f4f2fb" : "#07060d"
      );
    }
    applyEq();
  }

  if (window.matchMedia) {
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const onScheme = () => {
      if (settings.theme === "auto") applySettings();
    };
    if (scheme.addEventListener) scheme.addEventListener("change", onScheme);
    else if (scheme.addListener) scheme.addListener(onScheme);
  }

  function hexAlpha(hex, alpha) {
    const value = hex.replace("#", "");
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  const dbToGain = (db) => Math.pow(10, Number(db) / 20);

  function setupAudioGraph() {
    // Web Audio n'est créé que pour l'égaliseur : sinon le <audio> reste
    // natif, ce qui permet à iOS de continuer la lecture écran verrouillé.
    if (!settings.eqEnabled) return null;
    if (audioChains.size) return audioGraph;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      audioCtx = new Ctx();
      const build = (element) => {
        const source = audioCtx.createMediaElementSource(element);
        const bands = EQ_BANDS.map((freq, index) => {
          const filter = audioCtx.createBiquadFilter();
          filter.type =
            index === 0
              ? "lowshelf"
              : index === EQ_BANDS.length - 1
              ? "highshelf"
              : "peaking";
          filter.frequency.value = freq;
          filter.Q.value = 1;
          return filter;
        });
        const fade = audioCtx.createGain();
        fade.gain.value = clamp(
          state.volume * (elementMix.get(element) ?? 1),
          0,
          1
        );

        let node = source;
        for (const band of bands) {
          node.connect(band);
          node = band;
        }
        node.connect(fade);
        fade.connect(audioCtx.destination);

        return { ctx: audioCtx, element, source, bands, fade };
      };

      audioChains.set(audioA, build(audioA));
      audioChains.set(audioB, build(audioB));
      audioGraph = audioChains.get(audio) || audioChains.get(audioA);
      // Le graphe gère le volume : les éléments restent à 100 %.
      audioA.volume = 1;
      audioB.volume = 1;
      applyEq();
    } catch (error) {
      console.warn("Égaliseur indisponible :", error);
      audioChains.clear();
      audioGraph = null;
      audioCtx = null;
    }
    return audioGraph;
  }

  function chainFor(element = audio) {
    return audioChains.get(element) || null;
  }

  function elementVolumeWorks() {
    if (elementVolumeSupported !== null) return elementVolumeSupported;
    try {
      const probe = audioA;
      const original = probe.volume;
      const target = original > 0.5 ? 0.4 : 0.6;
      probe.volume = target;
      elementVolumeSupported = Math.abs(probe.volume - target) < 0.01;
      probe.volume = original;
    } catch (_) {
      elementVolumeSupported = false;
    }
    return elementVolumeSupported;
  }

  // Recrée des <audio> natifs quand on coupe l'égaliseur, en reprenant la
  // lecture en cours au même endroit.
  function teardownAudioGraph() {
    if (!audioChains.size && !audioCtx) return;
    const currentElement = audio;
    const currentSrc = currentElement.getAttribute("src");
    const currentTime = currentElement.currentTime || 0;
    const wasPlaying = Boolean(currentSrc) && !currentElement.paused;
    if (crossfade) cancelCrossfade();

    for (const entry of elementRamps.values()) {
      cancelAnimationFrame(entry.raf);
    }
    elementRamps = new Map();

    for (const chain of audioChains.values()) {
      try {
        chain.source.disconnect();
      } catch (_) {}
      try {
        chain.fade.disconnect();
      } catch (_) {}
      for (const band of chain.bands) {
        try {
          band.disconnect();
        } catch (_) {}
      }
    }
    audioChains.clear();
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      ctx.close().catch(() => {});
    }
    audioGraph = null;

    const oldA = audioA;
    const oldB = audioB;
    const makeElement = (id) => {
      const el = document.createElement("audio");
      el.id = id;
      el.preload = "metadata";
      el.setAttribute("playsinline", "");
      return el;
    };
    const newA = makeElement("audio");
    const newB = makeElement("audioB");
    try {
      oldA.pause();
      oldB.pause();
      oldA.removeAttribute("src");
      oldB.removeAttribute("src");
      oldA.load();
      oldB.load();
    } catch (_) {}
    oldA.replaceWith(newA);
    oldB.replaceWith(newB);

    audioA = newA;
    audioB = newB;
    audio = currentElement === oldA ? newA : newB;
    elementMix = new Map([
      [newA, 1],
      [newB, 1],
    ]);
    elementVolumeSupported = null;
    bindAudioElement(newA);
    bindAudioElement(newB);
    newA.volume = state.volume;
    newB.volume = state.volume;

    if (currentSrc) {
      const restore = () => {
        try {
          if (currentTime > 0) {
            const limit = Math.max(0, (audio.duration || currentTime) - 0.05);
            audio.currentTime = Math.min(currentTime, limit);
          }
          if (wasPlaying) audio.play().catch(() => {});
        } catch (_) {}
      };
      audio.addEventListener("loadedmetadata", restore, { once: true });
      audio.src = currentSrc;
      audio.load();
    }
    state.playing = wasPlaying;
    lastMarkedTrack = null;
    fadeTrack = null;
    updateTransport();
  }

  function applyEq() {
    if (!settings.eqEnabled) {
      // Égaliseur désactivé : on repasse sur les éléments <audio> natifs
      // (un élément relié à Web Audio ne peut plus être détaché autrement).
      if (audioChains.size || audioCtx) teardownAudioGraph();
      return;
    }
    if (!audioChains.size) setupAudioGraph();
    if (!audioCtx) return;
    const time = audioCtx.currentTime;
    const gains = settings.eqGains;
    for (const chain of audioChains.values()) {
      chain.bands.forEach((band, index) => {
        band.gain.setTargetAtTime(Number(gains[index]) || 0, time, 0.04);
      });
    }
  }

  // Applique le volume effectif (volume utilisateur × mix) sur un lecteur.
  function applyElementGain(element) {
    const mix = elementMix.get(element) ?? 1;
    const value = clamp(state.volume * mix, 0, 1);
    const chain = chainFor(element);
    if (chain) {
      try {
        chain.fade.gain.value = value;
      } catch (_) {
        /* ignore */
      }
      if (element.volume !== 1) element.volume = 1;
    } else if (Math.abs(element.volume - value) > 0.0005) {
      element.volume = value;
    }
  }

  // Rampe le mixage d'un lecteur. En arrière-plan (écran verrouillé) on
  // applique directement la valeur finale pour ne jamais bloquer le son.
  function setElementGain(element, value, seconds = 0) {
    const target = clamp(value, 0, 1);
    const pending = elementRamps.get(element);
    if (pending) {
      cancelAnimationFrame(pending.raf);
      elementRamps.delete(element);
    }
    const from = elementMix.get(element) ?? 1;
    const instant =
      seconds <= 0 ||
      typeof requestAnimationFrame !== "function" ||
      document.hidden;
    if (instant || Math.abs(target - from) < 0.001) {
      elementMix.set(element, target);
      applyElementGain(element);
      return;
    }
    const start = performance.now();
    elementMix.set(element, from);
    const tick = (now) => {
      const progress = clamp((now - start) / (seconds * 1000), 0, 1);
      elementMix.set(element, from + (target - from) * progress);
      applyElementGain(element);
      if (progress < 1) {
        const entry = elementRamps.get(element);
        if (entry) entry.raf = requestAnimationFrame(tick);
      } else {
        elementRamps.delete(element);
      }
    };
    const raf = requestAnimationFrame(tick);
    elementRamps.set(element, { raf, target });
  }

  function finishElementRamps() {
    if (!elementRamps.size) return;
    const entries = [...elementRamps.entries()];
    elementRamps.clear();
    for (const [element, entry] of entries) {
      cancelAnimationFrame(entry.raf);
      elementMix.set(element, entry.target);
      applyElementGain(element);
    }
  }

  function fadeGain(value, seconds) {
    setElementGain(audio, value, seconds);
  }

  function updateSleepUi() {
    const el = $("#sleepStatus");
    if (!el) return;
    if (!sleepDeadline) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    const left = Math.max(0, sleepDeadline - Date.now());
    const minutes = Math.floor(left / 60000);
    const seconds = Math.floor((left % 60000) / 1000);
    el.hidden = false;
    el.textContent = `Actif · ${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function clearSleepTimer(notify = false) {
    window.clearInterval(sleepTicker);
    sleepTicker = 0;
    sleepDeadline = 0;
    updateSleepUi();
    if (notify) toast("Minuteur de sommeil arrêté");
  }

  function startSleepTimer(minutes) {
    clearSleepTimer(false);
    sleepDeadline = Date.now() + minutes * 60000;
    updateSleepUi();
    sleepTicker = window.setInterval(() => {
      if (!sleepDeadline) return;
      const left = sleepDeadline - Date.now();
      if (left > 0) {
        updateSleepUi();
        return;
      }
      window.clearInterval(sleepTicker);
      sleepTicker = 0;
      sleepDeadline = 0;
      updateSleepUi();
      sleepNow();
    }, 1000);
    toast(`Minuteur : ${minutes} min`);
  }

  function sleepNow() {
    const seconds = audioGraph ? 6 : 0;
    fadeGain(0, seconds);
    window.setTimeout(
      () => {
        audio.pause();
        fadeGain(1, 0.1);
        toast("Minuteur de sommeil : lecture en pause");
      },
      seconds ? seconds * 1000 : 0
    );
  }

  function markPlay(track) {
    if (!track) return;
    lastMarkedTrack = track.id;
    stats.plays += 1;
    stats.tracks[track.id] = (stats.tracks[track.id] || 0) + 1;
    stats.recent = [
      track.id,
      ...stats.recent.filter((id) => id !== track.id),
    ].slice(0, 60);
    pendingStats.plays += 1;
    pendingStats.tracks[track.id] = (Number(pendingStats.tracks[track.id]) || 0) + 1;
    pendingStats.recent.push(track.id);
    if (pendingStats.recent.length > 200) {
      pendingStats.recent = pendingStats.recent.slice(-200);
    }
    saveStatsSoon();
    queueStatsFlush(1500);
  }

  function topArtists(limit = 3) {
    const totals = new Map();
    for (const [id, count] of Object.entries(stats.tracks)) {
      const track = state.tracksById.get(id);
      if (!track || !track.artist) continue;
      totals.set(track.artist, (totals.get(track.artist) || 0) + (Number(count) || 0));
    }
    return [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, count]) => ({ name, count }));
  }

  function recentTracks(limit = 10) {
    const seen = new Set();
    const tracks = [];
    for (const id of stats.recent) {
      if (seen.has(id)) continue;
      const track = state.tracksById.get(id);
      if (!track) continue;
      seen.add(id);
      tracks.push(track);
      if (tracks.length >= limit) break;
    }
    return tracks;
  }

  function hashString(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function mulberry32(seed) {
    let stateValue = seed >>> 0;
    return () => {
      stateValue = (stateValue + 0x6d2b79f5) >>> 0;
      let t = stateValue;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function dailyMixTracks(limit = 20) {
    if (!state.lib || !state.lib.tracks.length) return [];
    const today = new Date();
    const seedKey = `${today.getFullYear()}-${
      today.getMonth() + 1
    }-${today.getDate()}`;
    const random = mulberry32(hashString(`sonora-mix-${seedKey}`));
    const recent = new Set(stats.recent.slice(0, 8));
    const pool = state.lib.tracks.map((track) => {
      let weight = 1;
      if (state.favorites.has(track.id)) weight += 4;
      if (recent.has(track.id)) weight += 2;
      weight += Math.min(3, Number(stats.tracks[track.id]) || 0);
      return { track, weight };
    });
    const picked = [];
    const target = Math.min(limit, pool.length);
    while (picked.length < target && pool.length) {
      let total = 0;
      for (const item of pool) total += item.weight;
      let ticket = random() * total;
      let index = 0;
      for (; index < pool.length; index += 1) {
        ticket -= pool[index].weight;
        if (ticket <= 0) break;
      }
      if (index >= pool.length) index = pool.length - 1;
      picked.push(pool[index].track);
      pool.splice(index, 1);
    }
    return picked;
  }

  function sortTracks(tracks) {
    const list = [...tracks];
    const byArtist = (a, b) =>
      (a.artist || "").localeCompare(b.artist || "", "fr", {
        sensitivity: "base",
      });
    const byAlbum = (a, b) =>
      (a.album || "").localeCompare(b.album || "", "fr", {
        sensitivity: "base",
      });
    const byTitle = (a, b) =>
      (a.title || "").localeCompare(b.title || "", "fr", {
        sensitivity: "base",
      });
    switch (settings.sort) {
      case "title":
        list.sort(byTitle);
        break;
      case "album":
        list.sort(
          (a, b) =>
            byAlbum(a, b) ||
            (a.discNumber || 0) - (b.discNumber || 0) ||
            (a.trackNumber || 0) - (b.trackNumber || 0)
        );
        break;
      case "year":
        list.sort(
          (a, b) => (b.year || 0) - (a.year || 0) || byArtist(a, b)
        );
        break;
      case "duration":
        list.sort((a, b) => (a.duration || 0) - (b.duration || 0));
        break;
      default:
        list.sort(
          (a, b) =>
            byArtist(a, b) ||
            byAlbum(a, b) ||
            (a.discNumber || 0) - (b.discNumber || 0) ||
            (a.trackNumber || 0) - (b.trackNumber || 0)
        );
    }
    return list;
  }

  // Lecture automatique (façon Apple Music) : quand la file touche à sa fin,
  // Sonora enchaîne des suggestions du même artiste / album / style, ajoutées
  // à la suite de la file et affichées sous « Lecture automatique » (∞).
  const AUTO_BATCH = 10;
  const AUTO_MIN_UPCOMING = 4;
  const AUTO_HISTORY_WINDOW = 30;

  const autoStartIndex = () => Math.max(0, state.queue.length - state.autoCount);

  function pickAutoTracks(count, seed = null) {
    const current = seed || currentTrack();
    if (!current) return [];
    const pool = state.lib ? state.lib.tracks : [];
    const picked = [];
    const pickedIds = new Set();
    // On évite de rejouer les derniers titres de la file.
    const recent = new Set(state.queue.slice(-AUTO_HISTORY_WINDOW));
    recent.add(current.id);

    const score = (track) => {
      let value = 0.4;
      if (track.artist && track.artist === current.artist) value += 7;
      if (track.album && track.album === current.album) value += 2;
      if (track.genre && current.genre && track.genre === current.genre) {
        value += 4;
      }
      if (track.year && current.year) {
        const diff = Math.abs(track.year - current.year);
        if (diff === 0) value += 1.5;
        else if (diff <= 5) value += 0.8;
      }
      if (state.favorites.has(track.id)) value += 1.2;
      // Variété : on évite de choisir dix fois le même artiste d'affilée.
      const sameArtistPicked = picked.filter(
        (item) => item.artist === track.artist
      ).length;
      if (sameArtistPicked) value /= 1 + sameArtistPicked * 1.6;
      return value;
    };

    for (let i = 0; i < count; i += 1) {
      let candidates = pool
        .filter((track) => !pickedIds.has(track.id) && !recent.has(track.id))
        .map((track) => ({ track, weight: score(track) }));
      if (!candidates.length) {
        // Bibliothèque épuisée : on relâche l'historique récent.
        candidates = pool
          .filter((track) => !pickedIds.has(track.id) && track.id !== current.id)
          .map((track) => ({ track, weight: score(track) }));
      }
      if (!candidates.length) break;
      const total = candidates.reduce((sum, item) => sum + item.weight, 0);
      let ticket = Math.random() * total;
      let chosen = candidates[candidates.length - 1];
      for (const item of candidates) {
        ticket -= item.weight;
        if (ticket <= 0) {
          chosen = item;
          break;
        }
      }
      picked.push(chosen.track);
      pickedIds.add(chosen.track.id);
      recent.add(chosen.track.id);
    }
    return picked;
  }

  function ensureAutoUpcoming(force = false) {
    if (!settings.radio) return 0;
    if (!state.lib || !state.lib.tracks.length || !state.queue.length) return 0;
    if (state.repeat === "all") return 0;
    // En aléatoire dans une playlist, on ne pioche jamais dehors.
    if (state.queueScope && state.shuffle) return 0;

    if (state.shuffle) {
      if (!force || state.shuffleBag.length) return 0;
      const picks = pickAutoTracks(AUTO_BATCH);
      if (!picks.length) return 0;
      const startIndex = state.queue.length;
      state.queue.push(...picks.map((track) => track.id));
      state.autoCount += picks.length;
      const newIndices = picks.map((_, i) => startIndex + i);
      state.shuffleBag.push(...shuffleArray(newIndices));
      return picks.length;
    }

    const start = autoStartIndex();
    const upcoming = Math.max(
      0,
      state.queue.length - Math.max(state.index + 1, start)
    );
    if (!force && upcoming >= AUTO_MIN_UPCOMING) return 0;
    const need = AUTO_BATCH - upcoming;
    if (need <= 0) return 0;
    const picks = pickAutoTracks(need);
    if (!picks.length) return 0;
    state.queue.push(...picks.map((track) => track.id));
    state.autoCount += picks.length;
    return picks.length;
  }

  function pruneAutoTracks() {
    if (!state.autoCount) return;
    const start = autoStartIndex();
    // On garde les suggestions déjà jouées jusqu'au titre en cours inclus.
    const keepUntil =
      state.index >= start
        ? Math.min(state.index, state.queue.length - 1)
        : start - 1;
    const newLength = Math.max(start, keepUntil + 1);
    if (newLength < state.queue.length) {
      state.queue.length = newLength;
    }
    state.autoCount = Math.max(0, newLength - start);
    if (state.shuffle) {
      resetShuffleState(state.index);
    }
  }

  function setAutoplay(value, opts = {}) {
    if (crossfade) cancelCrossfade();
    settings.radio = Boolean(value);
    saveSettings();
    if (settings.radio) {
      ensureAutoUpcoming(true);
    } else {
      pruneAutoTracks();
    }
    syncModes();
    renderQueue();
    if (state.queueOpen) renderQueueList();
    const toggle = $('[data-toggle="radio"]');
    if (toggle) {
      toggle.classList.toggle("on", settings.radio);
      toggle.setAttribute("aria-checked", String(settings.radio));
    }
    if (!opts.silent) {
      toast(
        settings.radio
          ? "Lecture automatique activée · titres similaires enchaînés"
          : "Lecture automatique désactivée"
      );
    }
  }

  function formatListening(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (hours > 0) return `${hours} h ${String(minutes).padStart(2, "0")}`;
    return `${minutes} min`;
  }

  function exportData() {
    const payload = {
      app: "sonora",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      favorites: [...state.favorites],
      playlists: state.playlists.map((playlist) => ({
        name: playlist.name,
        description: playlist.description,
        trackIds: playlist.trackIds,
      })),
      stats,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const link = document.createElement("a");
    const date = new Date().toISOString().slice(0, 10);
    link.href = URL.createObjectURL(blob);
    link.download = `sonora-sauvegarde-${date}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    toast("Sauvegarde exportée");
  }

  function importData(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const next = data && data.settings;
        if (next && typeof next === "object") {
          for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (key === "eqGains") continue;
            if (key in next) settings[key] = next[key];
          }
          if (
            Array.isArray(next.eqGains) &&
            next.eqGains.length === EQ_BANDS.length
          ) {
            settings.eqGains = next.eqGains.map((value) =>
              clamp(Number(value) || 0, -12, 12)
            );
          }
        }
        const importedFavorites = Array.isArray(data.favorites)
          ? data.favorites.filter((id) => typeof id === "string")
          : null;
        if (importedFavorites) {
          state.favorites = new Set(importedFavorites);
        }
        if (data.stats && typeof data.stats === "object") {
          const imported = normalizeStats(data.stats);
          stats.seconds = imported.seconds;
          stats.plays = imported.plays;
          stats.tracks = imported.tracks;
          stats.recent = imported.recent;
          // Les statistiques importées rejoignent les totaux partagés.
          pendingStats.seconds = imported.seconds;
          pendingStats.plays = imported.plays;
          pendingStats.tracks = { ...imported.tracks };
          pendingStats.recent = [...imported.recent].reverse();
          markStatsMigrated();
          queueStatsFlush(100);
        }
        saveSettings();
        saveStats();
        applySettings();
        renderMain();

        void (async () => {
          try {
            if (importedFavorites) {
              const saved = await apiJson("/api/favorites", {
                method: "PUT",
                body: JSON.stringify({ ids: importedFavorites }),
              });
              if (Array.isArray(saved?.favorites)) {
                state.favorites = new Set(saved.favorites);
              }
            }
            if (Array.isArray(data.playlists)) {
              for (const entry of data.playlists) {
                if (!entry || typeof entry.name !== "string") continue;
                const created = await createPlaylistRemote(
                  entry.name,
                  typeof entry.description === "string" ? entry.description : ""
                );
                const trackIds = Array.isArray(entry.trackIds)
                  ? entry.trackIds.filter((id) => typeof id === "string")
                  : [];
                if (trackIds.length) {
                  await updatePlaylistRemote(created.id, { trackIds });
                }
              }
            }
            syncHearts();
            renderMain();
            toast("Sauvegarde importée");
          } catch (error) {
            if (!error.unauthorized) toast("Sauvegarde partiellement importée");
          }
        })();
      } catch (error) {
        console.error(error);
        toast("Fichier de sauvegarde invalide");
      }
    };
    reader.readAsText(file);
  }


  // ----------------------------------------------------------
  // Données partagées : favoris et playlists (côté serveur)
  // ----------------------------------------------------------

  async function apiJson(path, options = {}) {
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
    if (response.status === 401) {
      showAuthGate();
      const error = new Error("Session expirée");
      error.unauthorized = true;
      throw error;
    }
    if (!response.ok) {
      let message = `Erreur HTTP ${response.status}`;
      try {
        const data = await response.json();
        message = data?.error || message;
      } catch (_) {
        /* ignore */
      }
      throw new Error(message);
    }
    try {
      return await response.json();
    } catch (_) {
      return null;
    }
  }

  function normalizePlaylist(playlist) {
    if (!playlist || typeof playlist !== "object" || !playlist.id) return null;
    return {
      id: String(playlist.id),
      name: String(playlist.name || "Playlist"),
      description: String(playlist.description || ""),
      trackIds: Array.isArray(playlist.trackIds)
        ? playlist.trackIds.map(String)
        : [],
      createdAt: Number(playlist.createdAt) || 0,
      updatedAt: Number(playlist.updatedAt) || 0,
    };
  }

  function applyUserData(data) {
    if (Array.isArray(data?.favorites)) {
      state.favorites = new Set(
        data.favorites.filter((id) => typeof id === "string")
      );
    }
    if (Array.isArray(data?.playlists)) {
      state.playlists = data.playlists
        .map(normalizePlaylist)
        .filter(Boolean);
      state.playlistsById = new Map(
        state.playlists.map((playlist) => [playlist.id, playlist])
      );
    }
    state.userDataReady = true;
    saveState();
    if (data && data.stats) {
      // Statistiques partagées : on les récupère à chaque ouverture / retour
      // sur l'app pour afficher les mêmes totaux que sur les autres appareils.
      void syncStatsFromServer(data.stats);
    }
  }

  async function loadUserData({ migrate = true } = {}) {
    const localFavorites = [...state.favorites];
    const data = await apiJson("/api/userdata");
    applyUserData(data);

    if (migrate && !localStorage.getItem(MIGRATION_KEY)) {
      // Première ouverture sur cet appareil : on réunit les favoris locaux
      // (ancienne version) et ceux déjà enregistrés sur le serveur.
      const merged = [...new Set([...(data.favorites || []), ...localFavorites])];
      if (merged.length) {
        const saved = await apiJson("/api/favorites", {
          method: "PUT",
          body: JSON.stringify({ ids: merged }),
        });
        if (Array.isArray(saved?.favorites)) {
          state.favorites = new Set(saved.favorites);
          saveState();
        }
      }
      try {
        localStorage.setItem(MIGRATION_KEY, "1");
      } catch (_) {
        /* mode privé */
      }
    }
    syncHearts();
    return data;
  }

  async function refreshUserData() {
    if (document.hidden || !state.lib) return;
    try {
      const data = await apiJson("/api/userdata");
      applyUserData(data);
      if (
        state.view === "favorites" ||
        state.view === "playlists" ||
        state.view === "playlist" ||
        state.view === "home" ||
        state.view === "settings"
      ) {
        renderMain();
      }
      syncHearts();
      syncPlayingRows();
    } catch (error) {
      if (!error.unauthorized) console.error(error);
    }
  }

  function upsertPlaylist(playlist) {
    const normalized = normalizePlaylist(playlist);
    if (!normalized) return;
    const index = state.playlists.findIndex((item) => item.id === normalized.id);
    if (index >= 0) state.playlists[index] = normalized;
    else state.playlists.unshift(normalized);
    state.playlistsById = new Map(
      state.playlists.map((item) => [item.id, item])
    );
  }

  function playlistTracks(playlist) {
    if (!playlist) return [];
    const seen = new Set();
    const tracks = [];
    for (const id of playlist.trackIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const track = state.tracksById.get(id);
      if (track) tracks.push(track);
    }
    return tracks;
  }

  function playlistDuration(playlist) {
    return playlistTracks(playlist).reduce(
      (total, track) => total + (track.duration || 0),
      0
    );
  }

  function playlistCover(playlist) {
    const covers = playlistTracks(playlist)
      .filter((track) => track.cover)
      .slice(0, 4);
    if (!covers.length) {
      return `<div class="pl-mosaic empty">${icon("playlist")}</div>`;
    }
    return `<div class="pl-mosaic n${covers.length}">${covers
      .map((track) => artwork(track.cover, playlist.name))
      .join("")}</div>`;
  }

  async function createPlaylistRemote(name, description = "") {
    const playlist = await apiJson("/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    });
    upsertPlaylist(playlist);
    return playlist;
  }

  async function updatePlaylistRemote(id, patch) {
    const playlist = await apiJson(`/api/playlists/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    upsertPlaylist(playlist);
    return playlist;
  }

  async function deletePlaylistRemote(id) {
    await apiJson(`/api/playlists/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    state.playlists = state.playlists.filter((item) => item.id !== id);
    state.playlistsById = new Map(
      state.playlists.map((item) => [item.id, item])
    );
  }

  async function togglePlaylistTrackRemote(playlistId, trackId) {
    const playlist = await apiJson(
      `/api/playlists/${encodeURIComponent(playlistId)}/toggle`,
      {
        method: "POST",
        body: JSON.stringify({ id: trackId }),
      }
    );
    upsertPlaylist(playlist);
    return playlist;
  }

  // ----------------------------------------------------------
  // Rendu : briques
  // ----------------------------------------------------------

  const artwork = (cover, seed = "") => {
    if (cover) {
      return `<img class="art" src="/api/cover/${encodeURIComponent(
        cover
      )}" alt="" loading="lazy" decoding="async" draggable="false" />`;
    }
    return `<div class="art art-ph" style="--h:${hue(seed)}" aria-hidden="true">${icon(
      "note"
    )}</div>`;
  };

  const registerContext = (ids) => {
    contextSeq += 1;
    const key = `ctx${contextSeq}`;
    contexts.set(key, ids);
    return key;
  };

  const trackRow = (track, ctxKey, options = {}) => {
    const number = options.number != null ? options.number : "";
    const showArt = options.art !== false;
    const subParts = [track.artist];
    if (options.showAlbum && track.album) subParts.push(track.album);
    return `<div class="track" data-track="${track.id}" data-ctx="${ctxKey}" role="button" tabindex="0">
      <div class="track-index">
        <span class="num">${esc(number)}</span>
        <span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>
      ${showArt ? `<div class="track-art">${artwork(track.cover, track.album + track.artist)}</div>` : ""}
      <div class="track-info">
        <div class="track-title">${esc(track.title)}</div>
        <div class="track-sub">${esc(subParts.join(" · "))}</div>
      </div>
      <div class="track-dur">${fmtTime(track.duration)}</div>
      ${
        options.hidePlaylistAdd
          ? ""
          : `<button class="track-add track-pl" data-pl-add="${track.id}" aria-label="Ajouter ${esc(
              track.title
            )} à une playlist" title="Ajouter à une playlist">${icon(
              "playlist-plus"
            )}</button>`
      }
      ${
        options.playlistId
          ? `<button class="track-add track-pl" data-pl-remove="${track.id}" data-playlist="${options.playlistId}" aria-label="Retirer ${esc(
              track.title
            )} de la playlist" title="Retirer de la playlist">${icon(
              "close"
            )}</button>`
          : ""
      }
      <button class="track-add" data-add="${track.id}" aria-label="Ajouter ${esc(
      track.title
    )} à la file" title="Ajouter à la file">${icon("plus")}</button>
    </div>`;
  };

  const albumCard = (album) => {
    return `<div class="album-card" data-album="${album.id}" role="button" tabindex="0" aria-label="Album ${esc(
      album.title
    )}, ${esc(album.artist)}">
      <div class="art-wrap">
        ${artwork(album.cover, album.title + album.artist)}
        <button class="play-fab" data-play-album="${album.id}" aria-label="Lire l'album">${icon(
      "play"
    )}</button>
      </div>
      <div class="album-title">${esc(album.title)}</div>
      <div class="album-sub">${esc(album.artist)}${
      album.year ? ` · ${album.year}` : ""
    }</div>
    </div>`;
  };

  const artistPortrait = (artist) => {
    if (artist && artist.image) {
      return `<img class="artist-avatar artist-photo" src="/api/artist-image/${encodeURIComponent(
        artist.image
      )}" alt="" loading="lazy" decoding="async" draggable="false" />`;
    }
    const initial = ((artist && artist.name) || "?").trim().charAt(0).toUpperCase();
    return `<span class="artist-avatar" style="--h:${hue(
      (artist && artist.name) || ""
    )}">${esc(initial)}</span>`;
  };

  const artistRow = (artist) => {
    return `<button class="artist-row" data-artist="${esc(artist.name)}">
      ${artistPortrait(artist)}
      <span class="artist-info">
        <span class="artist-name">${esc(artist.name)}</span>
        <span class="artist-sub">${plural(artist.albumCount, "album")} · ${plural(
      artist.trackCount,
      "titre"
    )}</span>
      </span>
    </button>`;
  };

  const albumDuration = (album) => {
    let total = 0;
    for (const id of album.trackIds) {
      const track = state.tracksById.get(id);
      if (track) total += track.duration || 0;
    }
    return total;
  };

  const emptyPanel = (options) => {
    return `<div class="empty">
      <div class="empty-icon">${icon(options.icon || "note")}</div>
      <h2>${esc(options.title)}</h2>
      <p>${options.text || ""}</p>
      ${options.extra || ""}
    </div>`;
  };

  // ----------------------------------------------------------
  // Rendu : vues
  // ----------------------------------------------------------

  function renderHome() {
    const lib = state.lib;
    if (!lib.tracks.length) return renderEmptyLibrary();

    const albums = lib.albums.slice(0, 12);
    const allCtx = registerContext(lib.tracks.map((t) => t.id));
    const history = recentTracks(10);
    const recent = history.length ? history : lib.tracks.slice(0, 10);
    const recentCtx = registerContext(recent.map((t) => t.id));
    const mix = dailyMixTracks(20);
    const mixCtx = registerContext(mix.map((t) => t.id));
    const mixArtists = [...new Set(mix.map((track) => track.artist))]
      .filter(Boolean)
      .slice(0, 3)
      .join(" · ");
    const mixCovers = mix.filter((track) => track.cover).slice(0, 3);
    const mixDate = new Date().toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });

    return `
      <section class="hero">
        <div class="hero-copy">
          <span class="eyebrow">Bibliothèque locale</span>
          <h1>Ta musique,<br /><span class="grad-text">sans limites.</span></h1>
          <p>${plural(lib.tracks.length, "titre")} · ${plural(
      lib.albums.length,
      "album"
    )} · ${fmtLong(lib.totalDuration)}</p>
          <div class="hero-actions">
            <button class="btn primary" data-shuffle-ctx="${allCtx}">${icon(
      "shuffle"
    )}Lecture aléatoire</button>
            <button class="btn ghost" data-play-ctx="${allCtx}">${icon(
      "play"
    )}Tout lire</button>
          </div>
        </div>
        <div class="hero-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
      </section>

      <section class="daily-mix">
        <div class="mix-glow" aria-hidden="true"></div>
        <div class="mix-copy">
          <span class="eyebrow">Pour toi · ${esc(mixDate)}</span>
          <h2>Mix du jour</h2>
          <p>${esc(mixArtists || "Ta bibliothèque")} · ${plural(
      mix.length,
      "titre"
    )}</p>
          <div class="mix-actions">
            <button class="btn primary" data-play-ctx="${mixCtx}">${icon(
      "play"
    )}Écouter</button>
            <button class="btn ghost" data-shuffle-ctx="${mixCtx}">${icon(
      "shuffle"
    )}Aléatoire</button>
          </div>
        </div>
        <div class="mix-art" aria-hidden="true">
          ${(mixCovers.length ? mixCovers : mix.slice(0, 3))
            .map(
              (track, index) =>
                `<div class="mix-cover" style="--i:${index}">${artwork(
                  track.cover,
                  track.album + track.artist
                )}</div>`
            )
            .join("")}
          <div class="mix-badge">${icon("note")}<span>20</span></div>
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>Albums</h2>
          <button class="link-btn" data-nav="albums">Tout voir</button>
        </div>
        <div class="album-grid">${albums.map(albumCard).join("")}</div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>${history.length ? "Récemment écoutés" : "Titres"}</h2>
          <button class="link-btn" data-nav="tracks">Tout voir</button>
        </div>
        <div class="track-list">${recent
          .map((track, i) => trackRow(track, recentCtx, { number: i + 1, showAlbum: true }))
          .join("")}</div>
      </section>`;
  }

  function renderEmptyLibrary() {
    return `<div class="page-head"><div><h1>Bibliothèque</h1><div class="sub">Aucun fichier détecté pour l'instant</div></div></div>
      ${emptyPanel({
        icon: "note",
        title: "Ta bibliothèque est vide",
        text: `Dépose tes fichiers audio (MP3, FLAC, M4A, AAC, WAV…) dans le dossier ci-dessous. Sonora les détecte automatiquement en quelques secondes.`,
        extra: `<code>${esc(state.lib ? state.lib.musicDir : "")}</code>
          <button class="btn primary" data-action="rescan">${icon("refresh")}Actualiser</button>`,
      })}`;
  }

  function renderTracks() {
    const tracks = sortTracks(state.lib.tracks);
    if (!tracks.length) return renderEmptyLibrary();
    const ctxKey = registerContext(tracks.map((t) => t.id));
    return `
      <div class="page-head">
        <div>
          <h1>Titres</h1>
          <div class="sub">${plural(tracks.length, "titre")} · ${fmtLong(
      state.lib.totalDuration
    )}</div>
        </div>
        <div class="detail-actions" style="margin:0">
          <button class="btn ghost" data-shuffle-ctx="${ctxKey}">${icon(
      "shuffle"
    )}Aléatoire</button>
          <button class="btn primary" data-play-ctx="${ctxKey}">${icon(
      "play"
    )}Tout lire</button>
        </div>
      </div>
      <div class="track-list">${tracks
        .map((track, i) => trackRow(track, ctxKey, { number: i + 1, showAlbum: true }))
        .join("")}</div>`;
  }

  function renderAlbums() {
    const albums = state.lib.albums;
    if (!albums.length) return renderEmptyLibrary();
    return `
      <div class="page-head">
        <div>
          <h1>Albums</h1>
          <div class="sub">${plural(albums.length, "album")} · ${plural(
      state.lib.tracks.length,
      "titre"
    )}</div>
        </div>
      </div>
      <div class="album-grid">${albums.map(albumCard).join("")}</div>`;
  }

  function renderArtists() {
    const artists = state.lib.artists;
    if (!artists.length) return renderEmptyLibrary();
    return `
      <div class="page-head">
        <div>
          <h1>Artistes</h1>
          <div class="sub">${plural(artists.length, "artiste")}</div>
        </div>
      </div>
      <div class="artist-grid">${artists.map(artistRow).join("")}</div>`;
  }

  function renderFavorites() {
    const ids = [...state.favorites].filter((id) => state.tracksById.has(id));
    if (!ids.length) {
      return `<div class="page-head"><div><h1>Favoris</h1><div class="sub">Tes titres préférés, en un seul endroit</div></div></div>
        ${emptyPanel({
          icon: "heart",
          title: "Aucun favori pour le moment",
          text: "Touche le cœur sur un titre en lecture pour le retrouver ici.",
        })}`;
    }
    const ctxKey = registerContext(ids);
    const tracks = ids.map((id) => state.tracksById.get(id));
    return `
      <div class="page-head">
        <div>
          <h1>Favoris</h1>
          <div class="sub">${plural(tracks.length, "titre")}</div>
        </div>
        <div class="detail-actions" style="margin:0">
          <button class="btn ghost" data-shuffle-ctx="${ctxKey}">${icon(
      "shuffle"
    )}Aléatoire</button>
          <button class="btn primary" data-play-ctx="${ctxKey}">${icon(
      "play"
    )}Tout lire</button>
        </div>
      </div>
      <div class="track-list">${tracks
        .map((track, i) => trackRow(track, ctxKey, { number: i + 1, showAlbum: true }))
        .join("")}</div>`;
  }

  const playlistCard = (playlist) => {
    const tracks = playlistTracks(playlist);
    return `<div class="playlist-card" data-playlist-open="${playlist.id}" role="button" tabindex="0" aria-label="Playlist ${esc(
      playlist.name
    )}">
      <div class="pl-cover">
        ${playlistCover(playlist)}
        <button class="play-fab" data-playlist-play="${playlist.id}" aria-label="Lire ${esc(
          playlist.name
        )}">${icon("play")}</button>
      </div>
      <div class="pl-name">${esc(playlist.name)}</div>
      <div class="pl-sub">${plural(tracks.length, "titre")}${
      playlist.description ? ` · ${esc(playlist.description)}` : ""
    }</div>
    </div>`;
  };

  function renderPlaylists() {
    const playlists = state.playlists;
    const totalTracks = playlists.reduce(
      (total, playlist) => total + playlistTracks(playlist).length,
      0
    );
    const head = `<div class="page-head">
      <div>
        <h1>Playlists</h1>
        <div class="sub">${plural(playlists.length, "playlist")} · ${plural(
      totalTracks,
      "titre"
    )} · synchronisées entre tes appareils</div>
      </div>
      <div class="detail-actions" style="margin:0">
        <button class="btn primary" data-action="new-playlist">${icon(
          "plus"
        )}Nouvelle playlist</button>
      </div>
    </div>`;

    if (!playlists.length) {
      return `${head}
        ${emptyPanel({
          icon: "playlist",
          title: "Aucune playlist",
          text: "Crée une playlist pour regrouper tes titres, la retrouver sur ton ordinateur et sur ton iPhone.",
          extra: `<button class="btn primary" data-action="new-playlist">${icon(
            "plus"
          )}Créer ma première playlist</button>`,
        })}`;
    }

    return `${head}<div class="playlist-grid">${playlists
      .map(playlistCard)
      .join("")}</div>`;
  }

  function renderPlaylistView() {
    const playlist = state.playlistsById.get(state.playlistId);
    if (!playlist) {
      return `<div class="page-head"><div><h1>Playlist</h1><div class="sub">Cette playlist n'existe plus</div></div></div>
        ${emptyPanel({
          icon: "playlist",
          title: "Playlist introuvable",
          text: "Elle a peut-être été supprimée depuis un autre appareil.",
          extra: `<button class="btn primary" data-nav="playlists">Voir mes playlists</button>`,
        })}`;
    }

    const tracks = playlistTracks(playlist);
    const ctxKey = registerContext(tracks.map((track) => track.id));
    const duration = playlistDuration(playlist);

    return `
      <div class="playlist-hero" data-playlist-scope="${playlist.id}">
        <div class="pl-hero-art">${playlistCover(playlist)}</div>
        <div class="pl-copy">
          <span class="eyebrow">Playlist</span>
          <h1>${esc(playlist.name)}</h1>
          ${
            playlist.description
              ? `<p class="pl-desc">${esc(playlist.description)}</p>`
              : ""
          }
          <div class="pl-meta">${plural(tracks.length, "titre")}${
      duration ? ` · ${fmtLong(duration)}` : ""
    }</div>
          <div class="detail-actions">
            ${
              tracks.length
                ? `<button class="btn ghost" data-shuffle-ctx="${ctxKey}">${icon(
                    "shuffle"
                  )}Aléatoire</button>
                   <button class="btn primary" data-play-ctx="${ctxKey}">${icon(
                     "play"
                   )}Écouter</button>`
                : ""
            }
            <button class="btn ghost" data-playlist-add-tracks="${
              playlist.id
            }">${icon("plus")}Ajouter des titres</button>
          </div>
          <div class="pl-edit-actions">
            <button class="pl-icon-btn" data-playlist-edit="${
              playlist.id
            }">${icon("pencil")}Renommer</button>
            <button class="pl-icon-btn danger" data-playlist-delete="${
              playlist.id
            }">${icon("trash")}Supprimer</button>
          </div>
        </div>
      </div>
      ${
        tracks.length
          ? `<div class="track-list" data-playlist-scope="${
              playlist.id
            }">${tracks
              .map((track, i) =>
                trackRow(track, ctxKey, {
                  number: i + 1,
                  showAlbum: true,
                  playlistId: playlist.id,
                  hidePlaylistAdd: true,
                })
              )
              .join("")}</div>`
          : emptyPanel({
              icon: "playlist",
              title: "Playlist vide",
              text: "Ajoute des titres depuis ta bibliothèque pour commencer.",
              extra: `<button class="btn primary" data-playlist-add-tracks="${playlist.id}">${icon(
                "plus"
              )}Parcourir les titres</button>`,
            })
      }`;
  }

  const sleepOptions = [
    [15, "15 min"],
    [30, "30 min"],
    [45, "45 min"],
    [60, "1 h"],
    [90, "1 h 30"],
  ];

  const settingSeg = (key, options, value) =>
    `<div class="seg" data-seg="${key}">${options
      .map(
        ([optionValue, label]) =>
          `<button type="button" class="${
            String(optionValue) === String(value) ? "active" : ""
          }" data-value="${optionValue}">${label}</button>`
      )
      .join("")}</div>`;

  const settingToggle = (key, name, description, checked) =>
    `<div class="setting">
      <div class="setting-copy">
        <div class="setting-name">${name}</div>
        <div class="setting-desc">${description}</div>
      </div>
      <button class="switch ${checked ? "on" : ""}" type="button" role="switch"
        aria-checked="${checked}" aria-label="${name}" data-toggle="${key}">
        <span></span>
      </button>
    </div>`;

  function renderSettings() {
    const accent = ACCENTS[settings.accent];
    const gains = settings.eqEnabled
      ? settings.eqGains
      : EQ_PRESETS[settings.eqPreset] || EQ_PRESETS.flat;
    const artists = topArtists(3);
    const sleepActive = Boolean(sleepDeadline);

    return `
      <div class="page-head settings-head">
        <div>
          <h1>Paramètres</h1>
          <div class="sub">Son, apparence et données d'écoute</div>
        </div>
      </div>

      <div class="settings">
        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Lecture</span>
            <h2>Comme tu écoutes</h2>
          </header>

          <div class="setting setting-col">
            <div class="setting-copy">
              <div class="setting-name">Mix entre les titres</div>
              <div class="setting-desc">Superpose la fin d'un titre et le début du suivant, comme un DJ (crossfade), au lieu d'un simple fondu.</div>
            </div>
            ${settingSeg(
              "transition",
              [
                [0, "Aucun"],
                [2, "2 s"],
                [4, "4 s"],
                [6, "6 s"],
                [8, "8 s"],
              ],
              settings.transition
            )}
          </div>

          ${settingToggle(
            "radio",
            "Lecture automatique",
            "À la fin de la file, enchaîne automatiquement des titres similaires (comme Apple Music), signalés par ∞ dans la file.",
            settings.radio
          )}

          <div class="setting setting-col">
            <div class="setting-copy">
              <div class="setting-name">Minuteur de sommeil</div>
              <div class="setting-desc">Met la lecture en pause en douceur après un délai.</div>
            </div>
            <div class="sleep-row">
              <div class="chips" data-sleep>
                ${sleepOptions
                  .map(
                    ([minutes, label]) =>
                      `<button type="button" class="chip" data-sleep-min="${minutes}">${label}</button>`
                  )
                  .join("")}
                <button type="button" class="chip danger" data-sleep-min="0">Arrêter</button>
              </div>
              <span class="sleep-status" id="sleepStatus" ${sleepActive ? "" : "hidden"}></span>
            </div>
          </div>

          <div class="setting">
            <div class="setting-copy">
              <div class="setting-name">Qualité de diffusion</div>
              <div class="setting-desc">Tes fichiers d'origine sont envoyés tels quels, sans réencodage ni compression.</div>
            </div>
            <span class="quality-badge">Original</span>
          </div>
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Audio</span>
            <h2>Égaliseur</h2>
          </header>

          ${settingToggle(
            "eqEnabled",
            "Activer l'égaliseur",
            "Ajuste les fréquences en temps réel, sans modifier les fichiers.",
            settings.eqEnabled
          )}

          <div class="eq-presets">
            ${Object.entries(EQ_PRESET_LABELS)
              .map(
                ([key, label]) =>
                  `<button type="button" class="chip ${
                    settings.eqEnabled && settings.eqPreset === key
                      ? "active"
                      : ""
                  }" data-eq-preset="${key}">${label}</button>`
              )
              .join("")}
          </div>

          <div class="eq-bands ${settings.eqEnabled ? "" : "disabled"}">
            ${EQ_BANDS.map((frequency, index) => {
              const value = Number(gains[index]) || 0;
              const label =
                frequency >= 1000
                  ? `${frequency / 1000} kHz`
                  : `${frequency} Hz`;
              return `<label class="eq-band">
                <span class="eq-freq">${label}</span>
                <input type="range" min="-12" max="12" step="1" value="${value}"
                  data-eq="${index}" aria-label="${label}"
                  style="--p:${((value + 12) / 24) * 100}%" />
                <em class="eq-value" id="eqVal${index}">${
                  value > 0 ? "+" : ""
                }${value} dB</em>
              </label>`;
            }).join("")}
          </div>
          <p class="setting-note">Conseil : baisse légèrement les basses si le son sature sur enceinte.</p>
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Apparence</span>
            <h2>À ton image</h2>
          </header>

          <div class="setting setting-col">
            <div class="setting-copy">
              <div class="setting-name">Thème</div>
              <div class="setting-desc">Le mode automatique suit le réglage de l'iPhone.</div>
            </div>
            ${settingSeg(
              "theme",
              [
                ["dark", "Sombre"],
                ["light", "Clair"],
                ["auto", "Auto"],
              ],
              settings.theme
            )}
          </div>

          <div class="setting setting-col">
            <div class="setting-copy">
              <div class="setting-name">Couleur d'accent</div>
              <div class="setting-desc">Change les dégradés, les boutons et les lumières.</div>
            </div>
            <div class="accents">
              ${Object.entries(ACCENTS)
                .map(
                  ([key, value]) =>
                    `<button type="button" class="accent-dot ${
                      settings.accent === key ? "active" : ""
                    }" data-accent="${key}" aria-label="${key}"
                      style="--dot-a:${value.a};--dot-b:${value.c}"></button>`
                )
                .join("")}
            </div>
          </div>

          ${settingToggle(
            "animatedArt",
            "Pochettes animées",
            "La pochette du titre en lecture respire doucement.",
            settings.animatedArt
          )}
          ${settingToggle(
            "compact",
            "Affichage compact",
            "Affiche plus de titres à l'écran, avec des lignes plus serrées.",
            settings.compact
          )}
          ${settingToggle(
            "reducedMotion",
            "Réduire les animations",
            "Supprime les transitions et les mouvements pour un rendu plus calme.",
            settings.reducedMotion
          )}
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Bibliothèque</span>
            <h2>Tri et organisation</h2>
          </header>

          <div class="setting setting-col">
            <div class="setting-copy">
              <div class="setting-name">Trier les titres par</div>
              <div class="setting-desc">S'applique à la page « Titres ».</div>
            </div>
            ${settingSeg(
              "sort",
              [
                ["artist", "Artiste"],
                ["title", "Titre"],
                ["album", "Album"],
                ["year", "Année"],
                ["duration", "Durée"],
              ],
              settings.sort
            )}
          </div>

          <div class="setting">
            <div class="setting-copy">
              <div class="setting-name">Mix du jour</div>
              <div class="setting-desc">Une sélection renouvelée chaque jour, selon tes favoris et tes écoutes.</div>
            </div>
            <span class="count-badge">${dailyMixTracks(20).length} titres</span>
          </div>

          <div class="setting">
            <div class="setting-copy">
              <div class="setting-name">Compléter les nouveaux titres</div>
              <div class="setting-desc">Cherche l'artiste, l'album, l'année, le genre et la pochette des titres arrivés sans informations, puis les enregistre dans les fichiers.</div>
            </div>
            <div class="settings-actions autotag-actions">
              <button class="btn ghost" type="button" data-settings-action="autotag" data-autotag-btn ${
                state.autotagging ? "disabled" : ""
              }><span data-autotag-label>${
                state.autotagging ? "Recherche en cours…" : "Compléter"
              }</span></button>
            </div>
          </div>
          ${
            state.autotagMessage || state.autotagDetails
              ? `<div class="autotag-report" aria-live="polite">
                  ${state.autotagMessage ? `<div class="autotag-summary">${esc(state.autotagMessage)}</div>` : ""}
                  ${
                    state.autotagDetails?.skippedTracks?.length
                      ? `<details class="autotag-details"><summary>${plural(
                          state.autotagDetails.skippedTracks.length,
                          "titre à vérifier"
                        )}</summary><ul>${state.autotagDetails.skippedTracks
                          .map((item) => `<li>${esc(item)}</li>`)
                          .join("")}</ul></details>`
                      : ""
                  }
                  ${
                    state.autotagDetails?.errors?.length
                      ? `<details class="autotag-details"><summary>${plural(
                          state.autotagDetails.errors.length,
                          "erreur"
                        )}</summary><ul>${state.autotagDetails.errors
                          .map((item) => `<li>${esc(item)}</li>`)
                          .join("")}</ul></details>`
                      : ""
                  }
                </div>`
              : ""
          }
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Statistiques</span>
            <h2>Ton écoute</h2>
          </header>

          <div class="stats-row">
            <div class="stat-tile"><span>Temps d'écoute</span><strong>${formatListening(
              stats.seconds
            )}</strong></div>
            <div class="stat-tile"><span>Titres lancés</span><strong>${
              stats.plays
            }</strong></div>
            <div class="stat-tile"><span>Favoris</span><strong>${
              state.favorites.size
            }</strong></div>
          </div>

          <div class="top-artists">
            <div class="setting-name">Tes artistes les plus écoutés</div>
            ${
              artists.length
                ? artists
                    .map(
                      (artist, index) =>
                        `<div class="top-artist-row"><span class="rank">${
                          index + 1
                        }</span><span class="top-artist-name">${esc(
                          artist.name
                        )}</span><span class="top-artist-count">${plural(
                          artist.count,
                          "écoute"
                        )}</span></div>`
                    )
                    .join("")
                : `<p class="setting-desc">Lance quelques titres pour voir apparaître tes artistes préférés.</p>`
            }
          </div>

          <div class="settings-actions">
            <button class="btn ghost" type="button" data-settings-action="reset-stats">Effacer les statistiques</button>
          </div>
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Application</span>
            <h2>Installer Sonora</h2>
          </header>
          ${
            isStandalone()
              ? `<p class="setting-desc settings-intro">Sonora est déjà installé sur cet appareil. Il s'ouvre en plein écran et garde la musique en arrière-plan, même écran verrouillé.</p>`
              : installPrompt
                ? `<p class="setting-desc settings-intro">Installe Sonora sur cet appareil pour l'ouvrir en plein écran depuis son icône et écouter la musique en arrière-plan, même écran verrouillé.</p>
                   <div class="settings-actions">
                     <button class="btn primary" type="button" data-settings-action="install">Installer Sonora</button>
                   </div>`
                : isIosDevice()
                  ? `<p class="setting-desc settings-intro">Sur iPhone : touche <strong>Partager</strong> en bas de Safari, puis <strong>Sur l'écran d'accueil</strong>. Sonora s'ouvrira en plein écran depuis son icône et continuera la lecture écran verrouillé.</p>`
                  : `<p class="setting-desc settings-intro">Dans le menu de ton navigateur, choisis <strong>Installer l'application</strong> (ou <strong>Ajouter à l'écran d'accueil</strong>) pour ouvrir Sonora en plein écran.</p>`
          }
        </section>

        <section class="settings-card">
          <header class="settings-card-head">
            <span class="settings-kicker">Données</span>
            <h2>Sauvegarde</h2>
          </header>
          <p class="setting-desc settings-intro">
            Tes favoris, réglages et statistiques restent sur cet appareil. Exporte-les pour les
            retrouver sur un autre iPhone ou après un nettoyage du navigateur.
          </p>
          <div class="settings-actions">
            <button class="btn primary" type="button" data-settings-action="export">Exporter</button>
            <button class="btn ghost" type="button" data-settings-action="import">Importer</button>
            <button class="btn ghost danger" type="button" data-settings-action="reset-settings">Réinitialiser les paramètres</button>
          </div>
          <input type="file" id="importFile" accept="application/json,.json" hidden />
        </section>
      </div>`;
  }

  function renderAlbumView() {
    const album = state.albumsById.get(state.albumId);
    if (!album) {
      return `${backButton("albums")}${emptyPanel({
        icon: "disc",
        title: "Album introuvable",
        text: "Cet album n'est plus présent dans la bibliothèque.",
      })}`;
    }

    const tracks = album.trackIds
      .map((id) => state.tracksById.get(id))
      .filter(Boolean);
    const ctxKey = registerContext(tracks.map((t) => t.id));
    const discs = new Set(tracks.map((t) => t.discNumber).filter((d) => d > 1));
    const multipleDiscs = discs.size > 1;

    let rows = "";
    let lastDisc = null;
    tracks.forEach((track, i) => {
      if (multipleDiscs) {
        const disc = track.discNumber || 1;
        if (disc !== lastDisc) {
          rows += `<div class="disc-heading">Disque ${disc}</div>`;
          lastDisc = disc;
        }
      }
      rows += trackRow(track, ctxKey, {
        number: track.trackNumber || i + 1,
        showAlbum: false,
      });
    });

    return `
      ${backButton("albums")}
      <div class="detail-head">
        <div class="detail-cover">${artwork(album.cover, album.title + album.artist)}</div>
        <div class="detail-info">
          <div class="detail-eyebrow">Album</div>
          <h1 class="detail-title">${esc(album.title)}</h1>
          <div class="detail-sub">${esc(album.artist)}${
      album.year ? ` · ${album.year}` : ""
    } · ${plural(tracks.length, "titre")} · ${fmtLong(albumDuration(album))}</div>
          <div class="detail-actions">
            <button class="play-fab" data-play-ctx="${ctxKey}" aria-label="Lire l'album">${icon(
      "play"
    )}</button>
            <button class="btn ghost small" data-shuffle-ctx="${ctxKey}">${icon(
      "shuffle"
    )}Aléatoire</button>
            <button class="btn ghost small" data-artist="${esc(album.artist)}">${icon(
      "mic"
    )}Voir l'artiste</button>
          </div>
        </div>
      </div>
      <div class="track-list">${rows}</div>`;
  }

  function renderArtistView() {
    const name = state.artist;
    const albums = state.albumsByArtist.get(name) || [];
    const tracks = state.lib.tracks.filter(
      (t) => t.albumArtist === name || t.artist === name
    );

    if (!albums.length && !tracks.length) {
      return `${backButton("artists")}${emptyPanel({
        icon: "mic",
        title: "Artiste introuvable",
        text: "Cet artiste n'est plus présent dans la bibliothèque.",
      })}`;
    }

    const ctxKey = registerContext(tracks.map((t) => t.id));
    const initial = name.trim().charAt(0).toUpperCase();
    const artist = (state.lib.artists || []).find((a) => a.name === name);
    const portrait =
      artist && artist.image
        ? `<div class="detail-cover artist-photo"><img src="/api/artist-image/${encodeURIComponent(
            artist.image
          )}" alt="" decoding="async" draggable="false" /></div>`
        : `<div class="detail-cover artist-avatar" style="--h:${hue(
            name
          )};font-size:clamp(48px,9vw,92px)">${esc(initial)}</div>`;
    const albumKeys = albums.length
      ? `<div class="section">
          <div class="section-head"><h2>Albums</h2></div>
          <div class="album-grid compact">${albums.map(albumCard).join("")}</div>
        </div>`
      : "";

    return `
      ${backButton("artists")}
      <div class="detail-head">
        ${portrait}
        <div class="detail-info">
          <div class="detail-eyebrow">Artiste</div>
          <h1 class="detail-title">${esc(name)}</h1>
          <div class="detail-sub">${plural(albums.length, "album")} · ${plural(
      tracks.length,
      "titre"
    )}</div>
          <div class="detail-actions">
            <button class="play-fab" data-play-ctx="${ctxKey}" aria-label="Lire l'artiste">${icon(
      "play"
    )}</button>
            <button class="btn ghost small" data-shuffle-ctx="${ctxKey}">${icon(
      "shuffle"
    )}Aléatoire</button>
          </div>
        </div>
      </div>
      ${albumKeys}
      <div class="section">
        <div class="section-head"><h2>Titres</h2><span class="sub">${plural(
          tracks.length,
          "titre"
        )}</span></div>
        <div class="track-list">${tracks
          .map((track, i) => trackRow(track, ctxKey, { number: i + 1, showAlbum: true }))
          .join("")}</div>
      </div>`;
  }

  function renderSearch() {
    const query = norm(state.query);
    const allTracks = state.lib.tracks;
    const tracks = allTracks
      .filter(
        (t) =>
          norm(t.title).includes(query) ||
          norm(t.artist).includes(query) ||
          norm(t.album).includes(query)
      )
      .slice(0, 80);
    const albums = state.lib.albums
      .filter(
        (a) => norm(a.title).includes(query) || norm(a.artist).includes(query)
      )
      .slice(0, 12);

    if (!tracks.length && !albums.length) {
      return `<div class="page-head"><div><h1>Recherche</h1><div class="sub">« ${esc(
        state.query
      )} »</div></div></div>
        ${emptyPanel({
          icon: "search",
          title: "Aucun résultat",
          text: "Essaie avec un autre titre, album ou artiste.",
        })}`;
    }

    const ctxKey = registerContext(tracks.map((t) => t.id));
    return `
      <div class="page-head">
        <div>
          <h1>Recherche</h1>
          <div class="sub">${plural(tracks.length, "titre")} · ${plural(
      albums.length,
      "album"
    )} pour « ${esc(state.query)} »</div>
        </div>
        <button class="btn primary" data-play-ctx="${ctxKey}">${icon(
      "play"
    )}Lire</button>
      </div>
      ${
        albums.length
          ? `<div class="section">
              <div class="section-head"><h2>Albums</h2></div>
              <div class="album-grid compact">${albums.map(albumCard).join("")}</div>
            </div>`
          : ""
      }
      ${
        tracks.length
          ? `<div class="section">
              <div class="section-head"><h2>Titres</h2></div>
              <div class="track-list">${tracks
                .map((track, i) =>
                  trackRow(track, ctxKey, { number: i + 1, showAlbum: true })
                )
                .join("")}</div>
            </div>`
          : ""
      }`;
  }

  const backButton = (target) =>
    `<button class="back-btn" data-nav="${target}">${icon(
      "chevron-left"
    )}Retour</button>`;

  function renderSkeleton() {
    return `<div class="skeleton-grid">${'<div class="skeleton-block"></div>'.repeat(
      12
    )}</div>`;
  }

  function renderLoadError() {
    return emptyPanel({
      icon: "refresh",
      title: "Connexion impossible",
      text: "Le serveur Sonora ne répond pas. Vérifie que le serveur est bien lancé et que tu es sur le même réseau.",
      extra: `<button class="btn primary" data-action="reload">Réessayer</button>`,
    });
  }

  function renderMain() {
    contexts = new Map();
    contextSeq = 0;

    if (state.loading) {
      main.innerHTML = renderSkeleton();
      return;
    }
    if (state.loadError || !state.lib) {
      main.innerHTML = renderLoadError();
      return;
    }

    let html = "";
    if (state.query.trim()) {
      html = renderSearch();
    } else {
      switch (state.view) {
        case "tracks":
          html = renderTracks();
          break;
        case "albums":
          html = renderAlbums();
          break;
        case "artists":
          html = renderArtists();
          break;
        case "favorites":
          html = renderFavorites();
          break;
        case "playlists":
          html = renderPlaylists();
          break;
        case "playlist":
          html = renderPlaylistView();
          break;
        case "settings":
          html = renderSettings();
          break;
        case "album":
          html = renderAlbumView();
          break;
        case "artist":
          html = renderArtistView();
          break;
        default:
          html = renderHome();
      }
    }

    main.innerHTML = html;
    updateNavActive();
    syncPlayingRows();
    if (state.view === "settings" && !state.query.trim()) bindSettings();
  }

  function updateNavActive() {
    let active = state.view;
    if (state.query.trim()) active = "";
    if (active === "album") active = "albums";
    if (active === "artist") active = "artists";
    if (active === "playlist") active = "playlists";

    $$("[data-nav]").forEach((el) => {
      if (!el.classList.contains("nav-item") && !el.classList.contains("tab")) return;
      el.classList.toggle("active", el.dataset.nav === active);
    });
  }

  // ----------------------------------------------------------
  // Navigation
  // ----------------------------------------------------------

  function clearSearch() {
    state.query = "";
    searchInput.value = "";
    searchClear.hidden = true;
    topbar.classList.remove("search-open");
  }

  function navigate(view) {
    clearSearch();
    state.albumId = null;
    state.artist = null;
    state.playlistId = null;
    state.view = view;
    const hash = view === "home" ? "" : view;
    if (location.hash.replace(/^#\/?/, "") !== hash) {
      location.hash = hash;
    } else {
      renderMain();
    }
    main.scrollTop = 0;
  }

  function openAlbum(id) {
    clearSearch();
    state.view = "album";
    state.albumId = id;
    state.artist = null;
    state.playlistId = null;
    const hash = `album/${id}`;
    if (location.hash.replace(/^#\/?/, "") !== hash) {
      location.hash = hash;
    } else {
      renderMain();
    }
    main.scrollTop = 0;
  }

  function openArtist(name) {
    clearSearch();
    state.view = "artist";
    state.artist = name;
    state.albumId = null;
    state.playlistId = null;
    const hash = `artist/${encodeURIComponent(name)}`;
    if (location.hash.replace(/^#\/?/, "") !== hash) {
      location.hash = hash;
    } else {
      renderMain();
    }
    main.scrollTop = 0;
  }

  function openPlaylist(id) {
    clearSearch();
    state.view = "playlist";
    state.playlistId = id;
    state.albumId = null;
    state.artist = null;
    const hash = `playlist/${id}`;
    if (location.hash.replace(/^#\/?/, "") !== hash) {
      location.hash = hash;
    } else {
      renderMain();
    }
    main.scrollTop = 0;
  }

  function applyHash() {
    const raw = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
    if (raw.startsWith("album/")) {
      state.view = "album";
      state.albumId = raw.slice(6);
      state.artist = null;
      state.playlistId = null;
    } else if (raw.startsWith("artist/")) {
      state.view = "artist";
      state.artist = raw.slice(7);
      state.albumId = null;
      state.playlistId = null;
    } else if (raw.startsWith("playlist/")) {
      state.view = "playlist";
      state.playlistId = raw.slice(9);
      state.albumId = null;
      state.artist = null;
    } else if (["tracks", "albums", "artists", "favorites", "playlists", "settings"].includes(raw)) {
      state.view = raw;
      state.albumId = null;
      state.artist = null;
      state.playlistId = null;
    } else {
      state.view = "home";
      state.albumId = null;
      state.artist = null;
      state.playlistId = null;
    }
  }

  // ----------------------------------------------------------
  // État d'écoute partagé (Discord Rich Presence)
  // ----------------------------------------------------------

  function presencePayload() {
    const track = currentTrack();
    if (!track) {
      return { trackId: "", title: "", playing: false };
    }
    return {
      trackId: track.id,
      title: track.title || "",
      artist: track.artist || "",
      album: track.album || "",
      duration: Number(durationNow()) || 0,
      position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
      playing: !audio.paused && !audio.ended,
      cover: track.cover || "",
    };
  }

  function sendPresence(force = false) {
    const now = Date.now();
    if (!force && now - lastPresenceAt < 5000) return;
    const payload = presencePayload();
    const key = `${payload.trackId}|${payload.playing ? 1 : 0}|${Math.floor(payload.position)}`;
    if (!force && key === lastPresenceKey) return;
    lastPresenceAt = now;
    lastPresenceKey = key;
    try {
      fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
        cache: "no-store",
      }).catch(() => {});
    } catch (_) {
      /* réseau indisponible : sans gravité */
    }
  }

  function clearPresence() {
    lastPresenceAt = 0;
    lastPresenceKey = "";
    try {
      fetch("/api/presence", {
        method: "DELETE",
        keepalive: true,
        cache: "no-store",
      }).catch(() => {});
    } catch (_) {
      /* ignore */
    }
  }

  // ----------------------------------------------------------
  // Lecteur
  // ----------------------------------------------------------

  const currentTrack = () =>
    state.index >= 0 ? state.tracksById.get(state.queue[state.index]) : null;

  const currentId = () => state.queue[state.index] || null;

  // ----------------------------------------------------------
  // Mix entre titres (crossfade sur deux lecteurs)
  // ----------------------------------------------------------

  let crossfade = null;
  let crossfadeTimer = 0;

  // Index du titre qui suivra naturellement, sans modifier la file.
  function peekNextIndex() {
    if (!state.queue.length || state.repeat === "one") return -1;
    if (state.shuffle && state.queue.length > 1) {
      if (!state.shuffleBag.length) {
        if (
          state.repeat === "all" ||
          (state.queueScope && settings.radio)
        ) {
          refillShuffleBag(state.index);
        } else if (settings.radio) {
          ensureAutoUpcoming(true);
        }
      }
      return state.shuffleBag.length ? state.shuffleBag[0] : -1;
    }
    const nextIndex = state.index + 1;
    if (nextIndex < state.queue.length) return nextIndex;
    if (state.repeat === "all") return 0;
    return -1;
  }

  function cancelCrossfade() {
    if (!crossfade) return;
    const { from, to } = crossfade;
    window.clearTimeout(crossfadeTimer);
    crossfadeTimer = 0;
    crossfade = null;
    audio = from;
    audioGraph = chainFor(from) || audioGraph;
    setElementGain(from, 1, 0);
    try {
      to.pause();
      to.removeAttribute("src");
      to.load();
    } catch (_) {
      /* ignore */
    }
    setElementGain(to, 0, 0);
  }

  function startCrossfade(mixSeconds, remaining) {
    if (crossfade || state.repeat === "one") return false;
    ensureAutoUpcoming();
    const nextIndex = peekNextIndex();
    if (nextIndex < 0 || nextIndex === state.index) return false;
    const nextTrack = state.tracksById.get(state.queue[nextIndex]);
    if (!nextTrack) return false;
    setupAudioGraph();
    // Sans Web Audio et sans contrôle du volume (iOS), pas de fondu : on
    // enchaîne proprement à la fin du titre.
    if (!audioChains.size && !elementVolumeWorks()) return false;
    const from = audio;
    const to = from === audioA ? audioB : audioA;
    const seconds = Math.max(0.15, Math.min(mixSeconds, remaining));

    try {
      to.pause();
      to.src = `/api/stream/${encodeURIComponent(nextTrack.id)}`;
      to.volume = state.volume;
      to.playbackRate = from.playbackRate || 1;
      setElementGain(to, 0, 0);
      setElementGain(from, 1, 0);
    } catch (_) {
      return false;
    }

    crossfade = { from, to, nextIndex, seconds };
    const playPromise = to.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch(() => {
        if (crossfade && crossfade.to === to) cancelCrossfade();
      });
    }
    // Les deux titres se superposent : l'ancien descend, le nouveau monte.
    setElementGain(from, 0, seconds);
    setElementGain(to, 1, seconds);
    // Filet de sécurité si l'événement « ended » n'arrive pas à temps.
    crossfadeTimer = window.setTimeout(
      () => commitCrossfade(),
      Math.max(0, remaining + 0.35) * 1000
    );
    return true;
  }

  function commitCrossfade() {
    const current = crossfade;
    if (!current) return;
    window.clearTimeout(crossfadeTimer);
    crossfadeTimer = 0;
    crossfade = null;
    const { from, to, nextIndex } = current;
    audio = to;
    audioGraph = chainFor(to) || audioGraph;
    try {
      from.pause();
      from.removeAttribute("src");
      from.load();
    } catch (_) {
      /* ignore */
    }
    setElementGain(from, 0, 0);
    setElementGain(to, 1, 0);
    state.index = clamp(nextIndex, 0, state.queue.length - 1);
    rememberShuffleIndex(state.index);
    ensureAutoUpcoming();
    lastMarkedTrack = null;
    fadeTrack = null;
    pendingSeek = null;
    state.playing = true;
    updatePlayerInfo();
    syncPlayingRows();
    renderQueue();
    if (state.queueOpen) renderQueueList();
    updateTransport();
    updatePositionState();
    sendPresence(true);
    saveState();
  }

  function ensureQueue() {
    if (state.queue.length) return true;
    if (!state.lib || !state.lib.tracks.length) return false;
    state.queue = state.lib.tracks.map((t) => t.id);
    state.autoCount = 0;
    state.queueScope = null;
    state.index = 0;
    setIndex(0, false);
    if (state.shuffle) resetShuffleState(0);
    renderQueue();
    return true;
  }

  function setIndex(index, autoplay = true, startTime = 0) {
    if (!state.queue.length) return;
    cancelCrossfade();
    state.index = clamp(index, 0, state.queue.length - 1);
    rememberShuffleIndex(state.index);
    const track = currentTrack();
    if (!track) return;

    ensureAutoUpcoming();
    audio.src = `/api/stream/${encodeURIComponent(track.id)}`;
    if (startTime > 0.5) {
      pendingSeek = startTime;
    } else {
      pendingSeek = null;
    }
    lastMarkedTrack = null;
    fadeTrack = null;
    suppressPauseFadeUntil = performance.now() + 1200;

    updatePlayerInfo();
    syncPlayingRows();
    renderQueue();
    if (state.queueOpen) renderQueueList();

    if (autoplay) {
      setupAudioGraph();
      if (audioGraph) audioGraph.ctx.resume().catch(() => {});
      if (settings.transition > 0) {
        fadeGain(0, 0.01);
        fadeGain(1, Math.min(settings.transition, 4));
      } else {
        fadeGain(1, 0.08);
      }
      audio.play().catch(() => {
        toast("Lecture impossible sur cet appareil");
      });
    } else {
      state.playing = false;
      fadeGain(1, 0.1);
      updateTransport();
    }
    saveState();
    sendPresence(true);
  }

  let pendingSeek = null;

  function playContext(ids, startId = null, options = {}) {
    let list = (ids || []).filter((id) => state.tracksById.has(id));
    if (!list.length) return;

    const scopeIds = Array.isArray(options.scopeIds)
      ? options.scopeIds.filter((id) => state.tracksById.has(id))
      : null;
    if (options.shuffle) {
      state.shuffle = true;
      list = shuffleArray(list);
      startId = null;
    }

    state.queue = list;
    state.autoCount = 0;
    state.queueScope = scopeIds && scopeIds.length ? scopeIds : null;
    let index = startId ? list.indexOf(startId) : 0;
    if (index < 0) index = 0;
    setIndex(index, true);
    if (state.shuffle) resetShuffleState(index);
    syncModes();
    openNowPlayingIfCompact();
  }

  function playAlbum(albumId) {
    const album = state.albumsById.get(albumId);
    if (!album) return;
    playContext(album.trackIds);
  }

  function shuffleArray(items) {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // File aléatoire : chaque titre est joué une fois avant de recommencer.
  // `shuffleBag` contient les index pas encore joués, `shuffleHistory` les
  // titres réellement joués (pour que « Précédent » revienne en arrière).
  // Index de la file autorisés pour le shuffle : tout sauf si la file vient
  // d'une playlist, auquel cas uniquement les titres de cette playlist.
  function shufflePoolIndices() {
    if (!state.queueScope || !state.queueScope.length) {
      return state.queue.map((_, index) => index);
    }
    const allowed = new Set(state.queueScope);
    return state.queue
      .map((id, index) => (allowed.has(id) ? index : -1))
      .filter((index) => index >= 0);
  }

  function resetShuffleState(startIndex = state.index) {
    state.shuffleBag = [];
    state.shuffleHistory = [];
    if (!state.shuffle || !state.queue.length) return;
    const start = clamp(startIndex, 0, state.queue.length - 1);
    state.shuffleHistory = [start];
    state.shuffleBag = shuffleArray(
      shufflePoolIndices().filter((index) => index !== start)
    );
  }

  function refillShuffleBag(exclude) {
    state.shuffleBag = shuffleArray(
      shufflePoolIndices().filter((index) => index !== exclude)
    );
  }

  function rememberShuffleIndex(index) {
    if (!state.shuffle) return;
    state.shuffleBag = state.shuffleBag.filter((value) => value !== index);
    if (state.shuffleHistory[state.shuffleHistory.length - 1] !== index) {
      state.shuffleHistory.push(index);
      if (state.shuffleHistory.length > 500) state.shuffleHistory.shift();
    }
  }

  function adjustShuffleAfterRemoval(index) {
    if (!state.shuffle) return;
    const adjust = (value) => (value > index ? value - 1 : value);
    state.shuffleBag = state.shuffleBag.filter((value) => value !== index).map(adjust);
    state.shuffleHistory = state.shuffleHistory
      .filter((value) => value !== index)
      .map(adjust);
  }

  function shuffleStateValid() {
    const limit = state.queue.length;
    const valid = (value) => Number.isInteger(value) && value >= 0 && value < limit;
    return (
      state.shuffleBag.every(valid) &&
      state.shuffleHistory.every(valid) &&
      state.shuffleHistory[state.shuffleHistory.length - 1] === state.index
    );
  }

  function togglePlay() {
    if (!currentTrack()) {
      if (!ensureQueue()) return;
    }
    if (audio.paused) {
      setupAudioGraph();
      if (audioGraph) audioGraph.ctx.resume().catch(() => {});
      audio.play().catch(() => toast("Lecture impossible sur cet appareil"));
    } else {
      audio.pause();
    }
  }

  function stopPlayback() {
    cancelCrossfade();
    audio.pause();
    audio.currentTime = 0;
    state.playing = false;
    updateTransport();
  }

  function next(auto = false) {
    if (!state.queue.length) return;
    if (crossfade) cancelCrossfade();

    if (auto && state.repeat === "one") {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }

    if (state.shuffle && state.queue.length > 1) {
      if (!state.shuffleBag.length) {
        if (
          state.repeat === "all" ||
          (state.queueScope && settings.radio)
        ) {
          refillShuffleBag(state.index);
        } else if (auto && settings.radio) {
          ensureAutoUpcoming(true);
        }
        if (!state.shuffleBag.length) {
          if (auto) stopPlayback();
          return;
        }
      }
      setIndex(state.shuffleBag[0], true);
      return;
    }

    if (state.index < state.queue.length - 1) {
      setIndex(state.index + 1, true);
    } else if (state.repeat === "all") {
      setIndex(0, true);
    } else if (auto) {
      if (ensureAutoUpcoming(true) && state.index < state.queue.length - 1) {
        setIndex(state.index + 1, true);
        return;
      }
      stopPlayback();
    }
  }

  function prev() {
    if (!state.queue.length) return;
    if (crossfade) cancelCrossfade();
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }

    if (state.shuffle && state.queue.length > 1) {
      // Revenir au titre réellement joué juste avant, puis le remettre dans
      // la pioche pour qu'il puisse revenir plus tard.
      if (state.shuffleHistory.length > 1) {
        const current = state.shuffleHistory.pop();
        const target = state.shuffleHistory[state.shuffleHistory.length - 1];
        if (!state.shuffleBag.includes(current)) {
          state.shuffleBag.splice(
            Math.floor(Math.random() * (state.shuffleBag.length + 1)),
            0,
            current
          );
        }
        setIndex(target, true);
      } else {
        audio.currentTime = 0;
      }
      return;
    }

    if (state.index > 0) {
      setIndex(state.index - 1, true);
    } else if (state.repeat === "all") {
      setIndex(state.queue.length - 1, true);
    } else {
      audio.currentTime = 0;
    }
  }

  function enqueue(id) {
    if (!state.tracksById.has(id)) return;
    if (crossfade) cancelCrossfade();
    const wasEmpty = state.queue.length === 0;
    // Les titres ajoutés à la main passent avant la section « Lecture automatique ».
    const insertAt = state.queue.length - state.autoCount;
    state.queue.splice(insertAt, 0, id);
    if (wasEmpty) {
      state.index = 0;
      state.autoCount = 0;
      state.queueScope = null;
    }
    if (state.shuffle && !wasEmpty) {
      const shift = (index) => (index >= insertAt ? index + 1 : index);
      state.shuffleBag = state.shuffleBag.map(shift);
      state.shuffleHistory = state.shuffleHistory.map(shift);
      state.shuffleBag.splice(
        Math.floor(Math.random() * (state.shuffleBag.length + 1)),
        0,
        insertAt
      );
    }
    ensureAutoUpcoming();
    renderQueue();
    renderQueueList();
    saveState();
    toast("Ajouté à la file d'attente");
  }

  function removeFromQueue(index) {
    if (index < 0 || index >= state.queue.length) return;
    if (crossfade) cancelCrossfade();
    const wasCurrent = index === state.index;
    const wasAuto = index >= autoStartIndex();
    state.queue.splice(index, 1);
    if (wasAuto) state.autoCount = Math.max(0, state.autoCount - 1);
    adjustShuffleAfterRemoval(index);

    if (!state.queue.length) {
      state.index = -1;
      state.autoCount = 0;
      state.queueScope = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      updatePlayerInfo();
      syncPlayingRows();
      renderQueue();
      saveState();
      return;
    }

    if (index < state.index) {
      state.index -= 1;
    } else if (wasCurrent) {
      state.index = Math.min(state.index, state.queue.length - 1);
      setIndex(state.index, state.playing);
      return;
    }
    if (state.index >= state.queue.length) state.index = state.queue.length - 1;

    ensureAutoUpcoming();
    syncPlayingRows();
    renderQueue();
    saveState();
  }

  async function toggleFavorite(id = currentId()) {
    if (!id) return;
    const wasFavorite = state.favorites.has(id);
    if (wasFavorite) {
      state.favorites.delete(id);
      toast("Retiré des favoris");
    } else {
      state.favorites.add(id);
      toast("Ajouté aux favoris");
    }
    syncHearts();
    saveState();
    if (state.view === "favorites" && !state.query.trim()) renderMain();
    syncPlayingRows();

    try {
      const data = await apiJson("/api/favorites/toggle", {
        method: "POST",
        body: JSON.stringify({ id, favorite: !wasFavorite }),
      });
      if (Array.isArray(data?.favorites)) {
        state.favorites = new Set(data.favorites);
        syncHearts();
        saveState();
        if (state.view === "favorites" && !state.query.trim()) renderMain();
        syncPlayingRows();
      }
    } catch (error) {
      if (error.unauthorized) return;
      // On annule le changement local si le serveur refuse.
      if (wasFavorite) state.favorites.add(id);
      else state.favorites.delete(id);
      syncHearts();
      saveState();
      syncPlayingRows();
      toast("Impossible de synchroniser le favori");
    }
  }

  function setShuffle(value) {
    state.shuffle = value;
    if (value) {
      if (state.queueScope) pruneAutoTracks();
      resetShuffleState(state.index);
    } else {
      state.shuffleBag = [];
      state.shuffleHistory = [];
    }
    syncModes();
    saveState();
    toast(
      value
        ? state.queueScope
          ? "Aléatoire activé · uniquement dans cette playlist"
          : "Aléatoire activé · chaque titre passe une fois"
        : "Aléatoire désactivé"
    );
  }

  function cycleRepeat() {
    if (crossfade) cancelCrossfade();
    state.repeat =
      state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off";
    if (state.repeat === "all") {
      pruneAutoTracks();
    } else if (state.repeat === "off") {
      ensureAutoUpcoming();
    }
    syncModes();
    renderQueue();
    if (state.queueOpen) renderQueueList();
    saveState();
    toast(
      state.repeat === "off"
        ? "Répétition désactivée"
        : state.repeat === "all"
        ? "Répéter la file"
        : "Répéter le titre"
    );
  }

  // ----------------------------------------------------------
  // Mise à jour de l'interface du lecteur
  // ----------------------------------------------------------

  function updatePlayerInfo() {
    const track = currentTrack();
    const playerTitle = $("#playerTitle");
    const playerArtist = $("#playerArtist");
    const playerArt = $("#playerArt");
    const npTitle = $("#npTitle");
    const npArtist = $("#npArtist");
    const npAlbum = $("#npAlbum");
    const npSource = $("#npSource");
    const npCover = $("#npCover");
    const npBackdrop = $("#npBackdrop");

    if (!track) {
      playerTitle.textContent = "Rien en lecture";
      playerArtist.textContent = "Choisis un titre pour commencer";
      playerArt.innerHTML = `<span class="art art-ph" style="--h:270" aria-hidden="true">${icon(
        "note"
      )}</span>`;
      npTitle.textContent = "Aucun titre";
      npArtist.textContent = "—";
      npAlbum.textContent = "";
      npSource.textContent = "Ma bibliothèque";
      npCover.innerHTML = `<div class="art art-ph" style="--h:270" aria-hidden="true">${icon(
        "note"
      )}</div>`;
      npBackdrop.style.backgroundImage = "none";
      document.title = "Sonora";
      syncHearts();
      syncModes();
      updateTransport();
      clearMediaSession();
      return;
    }

    playerTitle.textContent = track.title;
    playerArtist.textContent = track.artist;
    playerArt.innerHTML = artwork(track.cover, track.album + track.artist);

    npTitle.textContent = track.title;
    npArtist.textContent = track.artist;
    npAlbum.textContent = [track.album, track.year].filter(Boolean).join(" · ");
    npSource.textContent = track.album || "Ma bibliothèque";
    npCover.innerHTML = artwork(track.cover, track.album + track.artist);
    if (track.cover) {
      npBackdrop.style.backgroundImage = `url("/api/cover/${encodeURIComponent(
        track.cover
      )}")`;
    } else {
      npBackdrop.style.backgroundImage = `linear-gradient(145deg, hsl(${hue(
        track.album + track.artist
      )} 45% 24%), hsl(${hue(track.album + track.artist) + 50} 40% 8%))`;
    }

    document.title = `${track.title} · ${track.artist} — Sonora`;
    syncHearts();
    syncModes();
    updateTransport();
    updateMediaSession(track);
  }

  function syncHearts() {
    const track = currentTrack();
    const liked = Boolean(track && state.favorites.has(track.id));
    ["#playerHeart", "#npHeart"].forEach((selector) => {
      const button = $(selector);
      if (!button) return;
      button.classList.toggle("liked", liked);
      button.setAttribute("aria-pressed", liked ? "true" : "false");
      const use = button.querySelector("use");
      if (use) use.setAttribute("href", liked ? "#icon-heart-fill" : "#icon-heart");
    });
  }

  function syncModes() {
    ["#shuffleBtn", "#npShuffle"].forEach((selector) => {
      const el = $(selector);
      if (!el) return;
      el.classList.toggle("active", state.shuffle);
      el.setAttribute("aria-pressed", state.shuffle ? "true" : "false");
      const label = state.shuffle ? "Aléatoire activé" : "Aléatoire désactivé";
      el.setAttribute("aria-label", label);
      el.setAttribute("title", label);
    });
    ["#repeatBtn", "#npRepeat"].forEach((selector) => {
      const el = $(selector);
      if (!el) return;
      const active = state.repeat !== "off";
      el.classList.toggle("active", active);
      el.classList.toggle("mode-one", state.repeat === "one");
      el.setAttribute("aria-pressed", active ? "true" : "false");
      el.setAttribute(
        "aria-label",
        state.repeat === "one" ? "Répéter le titre" : "Répéter la file"
      );
    });
    const autoBtn = $("#queueAuto");
    if (autoBtn) {
      autoBtn.classList.toggle("active", settings.radio);
      autoBtn.setAttribute("aria-pressed", settings.radio ? "true" : "false");
      const label = settings.radio
        ? "Lecture automatique activée"
        : "Lecture automatique désactivée";
      autoBtn.setAttribute("aria-label", label);
      autoBtn.setAttribute("title", label);
    }
  }

  function durationNow() {
    if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    const track = currentTrack();
    return track && track.duration ? track.duration : 0;
  }

  function setRangeFill(input, ratio) {
    if (!input) return;
    const percent = clamp(ratio, 0, 1) * 100;
    input.style.setProperty("--p", `${percent}%`);
    input.value = String(Math.round(percent * 10));
  }

  function updateTransport() {
    if (state.seeking) return;
    const duration = durationNow();
    const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const ratio = duration > 0 ? current / duration : 0;

    setRangeFill($("#seek"), ratio);
    setRangeFill($("#npSeek"), ratio);

    $("#curTime").textContent = fmtTime(current);
    $("#npCur").textContent = fmtTime(current);
    $("#durTime").textContent = fmtTime(duration);
    $("#npDur").textContent = fmtTime(duration);
    $("#miniProgress").style.width = `${clamp(ratio, 0, 1) * 100}%`;

    $$(".track").forEach((el) => {
      el.classList.toggle("playing", el.dataset.track === currentId() && state.playing);
    });

    $("#playBtn").classList.toggle("playing", state.playing);
    $("#npPlay").classList.toggle("playing", state.playing);
    $("#playBtn").setAttribute("aria-label", state.playing ? "Pause" : "Lecture");
    $("#npPlay").setAttribute("aria-label", state.playing ? "Pause" : "Lecture");
    const hasQueue = state.queue.length > 0;
    ["#prevBtn", "#npPrev", "#nextBtn", "#npNext"].forEach((selector) => {
      const button = $(selector);
      if (button) button.disabled = !hasQueue;
    });
    nowPlaying.classList.toggle("paused", !state.playing);
    $(".player")?.classList.toggle("is-playing", state.playing);

    updatePositionState();
  }

  function syncPlayingRows() {
    const id = currentId();
    $$(".track").forEach((el) => {
      const active = el.dataset.track === id;
      el.classList.toggle("active", active);
      el.classList.toggle("playing", active && state.playing);
    });
    $$(".queue-item").forEach((el) => {
      el.classList.toggle("current", Number(el.dataset.queueIndex) === state.index);
    });
    $$(".album-card").forEach((el) => {
      el.classList.remove("playing-now");
    });
  }

  // ----------------------------------------------------------
  // Media Session (écran verrouillé iPhone)
  // ----------------------------------------------------------

  function mediaArtwork(track) {
    if (track.cover) {
      return [
        {
          src: new URL(`/public/cover/${encodeURIComponent(track.cover)}`, location.href).href,
        },
      ];
    }
    return [
      {
        src: new URL("/apple-touch-icon.png", location.href).href,
      },
    ];
  }

  function updateMediaSession(track) {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || "",
        artwork: mediaArtwork(track),
      });
      navigator.mediaSession.playbackState = state.playing ? "playing" : "paused";
    } catch (_) {
      /* ignore */
    }
  }

  function clearMediaSession() {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
    } catch (_) {
      /* ignore */
    }
  }

  function updatePositionState() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState)
      return;
    const duration = durationNow();
    if (!duration || !Number.isFinite(duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: audio.playbackRate || 1,
        position: clamp(audio.currentTime || 0, 0, duration),
      });
    } catch (_) {
      /* ignore */
    }
  }

  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const handlers = {
      play: () => {
        if (audio.paused) togglePlay();
      },
      pause: () => {
        if (!audio.paused) audio.pause();
      },
      stop: () => stopPlayback(),
      previoustrack: prev,
      nexttrack: () => next(),
      seekbackward: () => {
        audio.currentTime = Math.max(0, audio.currentTime - 10);
      },
      seekforward: () => {
        audio.currentTime = Math.min(durationNow(), audio.currentTime + 10);
      },
      seekto: (details) => {
        if (details && Number.isFinite(details.seekTime)) {
          audio.currentTime = details.seekTime;
        }
      },
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (_) {
        /* action non supportée */
      }
    });
  }

  // ----------------------------------------------------------
  // File d'attente
  // ----------------------------------------------------------

  function renderQueue() {
    let total = 0;
    for (const id of state.queue) {
      const track = state.tracksById.get(id);
      if (track) total += track.duration || 0;
    }
    $("#queueCount").textContent = state.queue.length
      ? `${plural(state.queue.length, "titre")} · ${fmtLong(total)}${
          state.autoCount ? ` · ${state.autoCount} en lecture auto` : ""
        }`
      : "Aucun titre";
    if (state.queueOpen) renderQueueList();
  }

  function renderQueueList() {
    const list = $("#queueList");
    if (!state.queue.length) {
      list.innerHTML = `<div class="queue-empty">Ta file d'attente est vide.<br />Ajoute des titres avec le bouton +.</div>`;
      return;
    }
    const autoStart = autoStartIndex();
    const hasAuto = state.autoCount > 0;
    let html = "";
    for (let index = 0; index < state.queue.length; index += 1) {
      const track = state.tracksById.get(state.queue[index]);
      if (!track) continue;
      const isAuto = hasAuto && index >= autoStart;
      if (hasAuto && index === autoStart) {
        html += `<div class="queue-auto-head">
          ${icon("infinity")}
          <span>Lecture automatique</span>
          <button type="button" class="text-btn" data-auto-toggle>Désactiver</button>
        </div>`;
      }
      html += `<div class="queue-item ${
        index === state.index ? "current" : ""
      } ${isAuto ? "auto" : ""}" data-queue-index="${index}" role="button" tabindex="0">
          <div class="track-art">${artwork(track.cover, track.album + track.artist)}</div>
          <div class="track-info">
            <div class="track-title">${esc(track.title)}</div>
            <div class="track-sub">${esc(track.artist)}${
              isAuto
                ? `<span class="queue-auto-mark" title="Lecture automatique">${icon(
                    "infinity"
                  )}</span>`
                : ""
            }</div>
          </div>
          <button class="queue-remove" data-queue-remove="${index}" aria-label="Retirer de la file">${icon(
          "close"
        )}</button>
        </div>`;
    }
    list.innerHTML = html;
  }

  function openQueue() {
    state.queueOpen = true;
    renderQueueList();
    queueSheet.classList.add("open");
    queueSheet.setAttribute("aria-hidden", "false");
  }

  function closeQueue() {
    state.queueOpen = false;
    queueSheet.classList.remove("open");
    queueSheet.setAttribute("aria-hidden", "true");
  }

  // ----------------------------------------------------------
  // Panneau « En lecture »
  // ----------------------------------------------------------

  function openNowPlaying() {
    state.nowPlayingOpen = true;
    document.body.classList.add("np-open");
    nowPlaying.classList.add("open");
    nowPlaying.setAttribute("aria-hidden", "false");
    updatePlayerInfo();
    updateTransport();
  }

  function closeNowPlaying() {
    state.nowPlayingOpen = false;
    document.body.classList.remove("np-open");
    closeQueue();
    nowPlaying.classList.remove("open");
    nowPlaying.setAttribute("aria-hidden", "true");
  }

  function openNowPlayingIfCompact() {
    if (window.matchMedia("(max-width: 879px)").matches && !state.nowPlayingOpen) {
      // Ouvre le grand lecteur sur téléphone pour une lecture immersive.
      openNowPlaying();
    }
  }

  // ----------------------------------------------------------
  // Actions DOM
  // ----------------------------------------------------------

  function onMainClick(event) {
    const target = event.target;
    // Une lecture lancée depuis une playlist garde ses titres comme scope.
    const playlistScopeFor = (element) => {
      const holder = element.closest("[data-playlist-scope]");
      if (!holder) return null;
      const playlist = state.playlistsById.get(holder.dataset.playlistScope);
      if (!playlist) return null;
      return playlistTracks(playlist).map((track) => track.id);
    };

    const rescan = target.closest('[data-action="rescan"]');
    if (rescan) {
      rescanLibrary();
      return;
    }
    const reload = target.closest('[data-action="reload"]');
    if (reload) {
      loadLibrary();
      return;
    }

    const playAlbumBtn = target.closest("[data-play-album]");
    if (playAlbumBtn) {
      event.preventDefault();
      event.stopPropagation();
      playAlbum(playAlbumBtn.dataset.playAlbum);
      return;
    }

    const playCtx = target.closest("[data-play-ctx]");
    if (playCtx) {
      const scopeIds = playlistScopeFor(playCtx);
      playContext(
        contexts.get(playCtx.dataset.playCtx),
        null,
        scopeIds ? { scopeIds } : {}
      );
      return;
    }

    const shuffleCtx = target.closest("[data-shuffle-ctx]");
    if (shuffleCtx) {
      const scopeIds = playlistScopeFor(shuffleCtx);
      playContext(contexts.get(shuffleCtx.dataset.shuffleCtx), null, {
        shuffle: true,
        ...(scopeIds ? { scopeIds } : {}),
      });
      return;
    }

    const newPlaylist = target.closest('[data-action="new-playlist"]');
    if (newPlaylist) {
      openPlaylistDialog();
      return;
    }

    const playlistPlay = target.closest("[data-playlist-play]");
    if (playlistPlay) {
      event.preventDefault();
      event.stopPropagation();
      const playlist = state.playlistsById.get(playlistPlay.dataset.playlistPlay);
      const tracks = playlistTracks(playlist);
      if (!tracks.length) {
        toast("Cette playlist est vide");
        return;
      }
      playContext(
        tracks.map((track) => track.id),
        null,
        { scopeIds: tracks.map((track) => track.id) }
      );
      return;
    }

    const playlistAddTracks = target.closest("[data-playlist-add-tracks]");
    if (playlistAddTracks) {
      openAddTracksModal(playlistAddTracks.dataset.playlistAddTracks);
      return;
    }

    const playlistEdit = target.closest("[data-playlist-edit]");
    if (playlistEdit) {
      const playlist = state.playlistsById.get(playlistEdit.dataset.playlistEdit);
      if (playlist) openPlaylistDialog(playlist);
      return;
    }

    const playlistDelete = target.closest("[data-playlist-delete]");
    if (playlistDelete) {
      const playlist = state.playlistsById.get(playlistDelete.dataset.playlistDelete);
      if (!playlist) return;
      if (!window.confirm(`Supprimer la playlist « ${playlist.name} » ?`)) return;
      deletePlaylistRemote(playlist.id)
        .then(() => {
          toast("Playlist supprimée");
          navigate("playlists");
        })
        .catch((error) => {
          if (!error.unauthorized) toast(error.message);
        });
      return;
    }

    const playlistOpen = target.closest("[data-playlist-open]");
    if (playlistOpen) {
      openPlaylist(playlistOpen.dataset.playlistOpen);
      return;
    }

    const plRemove = target.closest("[data-pl-remove]");
    if (plRemove) {
      event.preventDefault();
      event.stopPropagation();
      const playlistId = plRemove.dataset.playlist;
      togglePlaylistTrackRemote(playlistId, plRemove.dataset.plRemove)
        .then(() => {
          toast("Retiré de la playlist");
          renderMain();
        })
        .catch((error) => {
          if (!error.unauthorized) toast(error.message);
        });
      return;
    }

    const plAdd = target.closest("[data-pl-add]");
    if (plAdd) {
      event.preventDefault();
      event.stopPropagation();
      openPlaylistPicker(plAdd.dataset.plAdd);
      return;
    }

    const addBtn = target.closest("[data-add]");
    if (addBtn) {
      enqueue(addBtn.dataset.add);
      return;
    }

    const album = target.closest("[data-album]");
    if (album) {
      openAlbum(album.dataset.album);
      return;
    }

    const artist = target.closest("[data-artist]");
    if (artist) {
      openArtist(artist.dataset.artist);
      return;
    }

    const track = target.closest("[data-track]");
    if (track) {
      const ids = contexts.get(track.dataset.ctx) || [];
      const scopeIds = playlistScopeFor(track);
      playContext(
        ids,
        track.dataset.track,
        scopeIds ? { scopeIds } : {}
      );
      return;
    }
  }

  function onMainKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (
      !target.matches(
        "[data-track], [data-album], [data-artist], .queue-item, [data-play-album], [data-playlist-open]"
      )
    ) {
      return;
    }
    if (target.tagName === "BUTTON" && event.key === " ") return;
    event.preventDefault();
    target.click();
  }

  // ----------------------------------------------------------
  // Chargement et actualisation de la bibliothèque
  // ----------------------------------------------------------

  function restoreState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.favorites)) state.favorites = new Set(saved.favorites);
      if (typeof saved.volume === "number") state.volume = clamp(saved.volume, 0, 1);
      state.shuffle = Boolean(saved.shuffle);
      state.shuffleBag = Array.isArray(saved.shuffleBag)
        ? saved.shuffleBag.filter((value) => Number.isInteger(value))
        : [];
      state.shuffleHistory = Array.isArray(saved.shuffleHistory)
        ? saved.shuffleHistory.filter((value) => Number.isInteger(value))
        : [];
      state.repeat = ["off", "all", "one"].includes(saved.repeat)
        ? saved.repeat
        : "off";
      state.savedQueue = Array.isArray(saved.queue) ? saved.queue : [];
      state.savedIndex = Number.isInteger(saved.index) ? saved.index : -1;
      state.savedAutoCount = Number.isInteger(saved.autoCount)
        ? Math.max(0, saved.autoCount)
        : 0;
      state.savedQueueScope = Array.isArray(saved.queueScope)
        ? saved.queueScope.map(String)
        : null;
      state.savedTime = typeof saved.time === "number" ? saved.time : 0;
      state.savedCurrentId = saved.currentId || null;
    } catch (_) {
      /* état corrompu, on ignore */
    }

    // Un ancien bug de crossfade enregistrait un volume à 0 après chaque
    // titre. On le restaure une seule fois pour ne pas rester muet.
    try {
      if (!localStorage.getItem(VOLUME_FIX_KEY)) {
        localStorage.setItem(VOLUME_FIX_KEY, "1");
        if (state.volume < 0.05) state.volume = 1;
      }
    } catch (_) {
      /* mode privé */
    }

    applyElementGain(audioA);
    applyElementGain(audioB);
    const volumeInput = $("#volume");
    const npVolumeInput = $("#npVolume");
    if (volumeInput) {
      volumeInput.value = String(Math.round(state.volume * 100));
      volumeInput.style.setProperty("--p", `${state.volume * 100}%`);
    }
    if (npVolumeInput) {
      npVolumeInput.value = String(Math.round(state.volume * 100));
      npVolumeInput.style.setProperty("--p", `${state.volume * 100}%`);
    }
  }

  function restoreQueue() {
    const savedQueue = (state.savedQueue || []).filter((id) =>
      state.tracksById.has(id)
    );
    state.favorites = new Set(
      [...state.favorites].filter((id) => state.tracksById.has(id))
    );

    if (!savedQueue.length) {
      syncModes();
      updatePlayerInfo();
      return;
    }

    state.queue = savedQueue;
    state.queueScope =
      Array.isArray(state.savedQueueScope) && state.savedQueueScope.length
        ? state.savedQueueScope.filter((id) => state.tracksById.has(id))
        : null;
    if (state.queueScope && !state.queueScope.length) state.queueScope = null;
    const fullQueue = state.savedQueue || [];
    const autoStartFull = Math.max(0, fullQueue.length - state.savedAutoCount);
    const autoKept = fullQueue.filter(
      (id, index) => index >= autoStartFull && state.tracksById.has(id)
    ).length;
    state.autoCount = clamp(autoKept, 0, savedQueue.length);
    let index = -1;
    if (state.savedCurrentId) {
      index = savedQueue.indexOf(state.savedCurrentId);
    }
    if (index < 0 && state.savedIndex >= 0) {
      index = clamp(state.savedIndex, 0, savedQueue.length - 1);
    }
    if (index < 0) index = 0;
    state.index = index;

    updatePlayerInfo();
    const startTime =
      state.savedCurrentId === savedQueue[index] ? state.savedTime : 0;
    setIndex(index, false, startTime);
    if (state.shuffle && !shuffleStateValid()) resetShuffleState(index);
    renderQueueList();
    syncModes();
  }

  function saveState() {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            favorites: [...state.favorites],
            volume: state.volume,
            shuffle: state.shuffle,
            shuffleBag: state.shuffleBag,
            shuffleHistory: state.shuffleHistory,
            repeat: state.repeat,
            queue: state.queue,
            autoCount: state.autoCount,
            queueScope: state.queueScope,
            index: state.index,
            currentId: currentId(),
            time: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
          })
        );
      } catch (_) {
        /* quota / mode privé */
      }
    }, 250);
  }

  function syncLibraryView() {
    if (!state.lib) return;
    const tracks = state.lib.tracks;

    $("#libCount").textContent = plural(tracks.length, "titre");
    $("#libDuration").textContent = `${plural(
      state.lib.albums.length,
      "album"
    )} · ${fmtLong(state.lib.totalDuration)}`;

    if (state.view === "album" && !state.albumsById.has(state.albumId)) {
      state.view = "albums";
      state.albumId = null;
    }
    if (state.view === "artist" && !state.albumsByArtist.has(state.artist)) {
      state.view = "artists";
      state.artist = null;
    }

    const current = currentId();
    if (current && !state.tracksById.has(current)) {
      state.queue = state.queue.filter((id) => state.tracksById.has(id));
      state.index = -1;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      updatePlayerInfo();
    }
  }

  async function loadLibrary() {
    state.loading = !state.lib;
    if (state.loading) renderMain();

    try {
      const response = await fetch("/api/library", { cache: "no-store" });
      if (response.status === 401) {
        state.loading = false;
        showAuthGate();
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();

      state.lib = data;
      state.tracksById = new Map(data.tracks.map((t) => [t.id, t]));
      state.albumsById = new Map(data.albums.map((a) => [a.id, a]));
      state.albumsByArtist = new Map();
      for (const album of data.albums) {
        if (!state.albumsByArtist.has(album.artist)) {
          state.albumsByArtist.set(album.artist, []);
        }
        state.albumsByArtist.get(album.artist).push(album);
      }

      state.loading = false;
      state.loadError = false;
      syncLibraryView();

      try {
        await loadUserData();
      } catch (error) {
        if (error.unauthorized) return;
        console.error(error);
      }

      if (!state.queue.length && state.savedQueue) {
        restoreQueue();
      } else {
        syncModes();
        updatePlayerInfo();
      }

      if (!state.query.trim()) applyHash();
      renderMain();
      renderQueue();
    } catch (error) {
      console.error(error);
      state.loading = false;
      state.loadError = true;
      renderMain();
    }
  }

  async function rescanLibrary() {
    if (state.scanning) return;
    state.scanning = true;
    $("#rescanBtn").classList.add("loading");
    $("#sidebarRescan")?.classList.add("loading");
    toast("Analyse de la bibliothèque…");

    try {
      const response = await fetch("/api/rescan", { method: "POST" });
      if (response.status === 401) {
        showAuthGate();
        return;
      }
      if (!response.ok) throw new Error(await response.text());
      await loadLibrary();
      toast("Bibliothèque actualisée");
    } catch (error) {
      console.error(error);
      toast("Impossible d'actualiser la bibliothèque");
    } finally {
      state.scanning = false;
      $("#rescanBtn").classList.remove("loading");
      $("#sidebarRescan")?.classList.remove("loading");
    }
  }

  function updateAutotagUi() {
    $$("[data-autotag-btn]").forEach((button) => {
      button.disabled = state.autotagging;
      button.classList.toggle("loading", state.autotagging);
    });
    $$("[data-autotag-label]").forEach((label) => {
      label.textContent = state.autotagging
        ? "Recherche en cours…"
        : label.closest("#sidebarAutotag")
          ? "Compléter les nouveaux titres"
          : "Compléter";
    });
  }

  async function autotagLibrary() {
    if (state.autotagging) return;
    state.autotagging = true;
    state.autotagMessage = "";
    state.autotagDetails = null;
    updateAutotagUi();
    if (state.view === "settings") {
      const scroll = main.scrollTop;
      renderMain();
      main.scrollTop = scroll;
    }
    toast("Recherche des artistes, albums et pochettes…");

    try {
      const data = await apiJson("/api/autotag", { method: "POST" });
      if (!data) throw new Error("Réponse vide");
      if (data.updated > 0) await loadLibrary();
      const parts = [];
      if (data.candidates === 0) {
        parts.push("Tous les titres sont déjà complets");
      } else {
        if (data.updated > 0) {
          parts.push(plural(data.updated, "titre complété", "titres complétés"));
        }
        if (data.skipped > 0) parts.push(`${data.skipped} à vérifier`);
        if (data.failed > 0) parts.push(`${plural(data.failed, "erreur")}`);
        if (!parts.length) parts.push("Aucun titre modifié");
      }
      state.autotagMessage = parts.join(" · ");
      state.autotagDetails = {
        updatedTracks: data.updatedTracks || [],
        skippedTracks: data.skippedTracks || [],
        errors: data.errors || [],
      };
      toast(state.autotagMessage);
    } catch (error) {
      if (error.unauthorized) return;
      console.error(error);
      state.autotagMessage = error.message || "Recherche impossible";
      state.autotagDetails = null;
      toast(state.autotagMessage);
    } finally {
      state.autotagging = false;
      updateAutotagUi();
      if (state.view === "settings") {
        const scroll = main.scrollTop;
        renderMain();
        main.scrollTop = scroll;
      }
    }
  }

  // ----------------------------------------------------------
  // Toasts
  // ----------------------------------------------------------

  function toast(message) {
    const container = $("#toasts");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    container.appendChild(el);
    while (container.children.length > 3) {
      container.firstElementChild.remove();
    }
    window.setTimeout(() => {
      el.classList.add("out");
      window.setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  // ----------------------------------------------------------
  // Écouteurs
  // ----------------------------------------------------------

  function bindPlayer() {
    $("#playBtn").addEventListener("click", togglePlay);
    $("#npPlay").addEventListener("click", togglePlay);
    $("#prevBtn").addEventListener("click", prev);
    $("#npPrev").addEventListener("click", prev);
    $("#nextBtn").addEventListener("click", () => next());
    $("#npNext").addEventListener("click", () => next());

    ["#shuffleBtn", "#npShuffle"].forEach((selector) =>
      $(selector).addEventListener("click", () => setShuffle(!state.shuffle))
    );
    ["#repeatBtn", "#npRepeat"].forEach((selector) =>
      $(selector).addEventListener("click", cycleRepeat)
    );

    ["#playerHeart", "#npHeart"].forEach((selector) =>
      $(selector).addEventListener("click", () => toggleFavorite())
    );

    $("#playerArt").addEventListener("click", openNowPlaying);
    $("#playerMeta").addEventListener("click", openNowPlaying);

    $("#npClose").addEventListener("click", closeNowPlaying);
    $("#queueBtn").addEventListener("click", () => {
      openNowPlaying();
      openQueue();
    });
    ["#npQueueBtn", "#npQueueBtn2"].forEach((selector) =>
      $(selector).addEventListener("click", openQueue)
    );
    $("#queueClose").addEventListener("click", closeQueue);
    $("#queueClear").addEventListener("click", () => {
      if (!state.queue.length) return;
      if (crossfade) cancelCrossfade();
      state.queue = [];
      state.index = -1;
      state.autoCount = 0;
      state.queueScope = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      updatePlayerInfo();
      syncPlayingRows();
      renderQueue();
      saveState();
      toast("File d'attente vidée");
    });
    $("#queueShuffle").addEventListener("click", () => {
      if (state.queue.length < 2) return;
      if (crossfade) cancelCrossfade();
      const current = currentId();
      state.queue = shuffleArray(state.queue);
      state.autoCount = 0;
      ensureAutoUpcoming();
      if (current) {
        const index = state.queue.indexOf(current);
        if (index >= 0) state.index = index;
      }
      if (state.shuffle) resetShuffleState(state.index);
      renderQueue();
      syncPlayingRows();
      saveState();
      toast("File mélangée");
    });
    $("#queueAuto").addEventListener("click", () => {
      setAutoplay(!settings.radio);
    });

    const seekInputs = [$("#seek"), $("#npSeek")];
    seekInputs.forEach((input) => {
      if (!input) return;
      input.addEventListener("pointerdown", () => {
        state.seeking = true;
      });
      input.addEventListener("input", () => {
        state.seeking = true;
        const ratio = Number(input.value) / 1000;
        const duration = durationNow();
        $("#curTime").textContent = fmtTime(ratio * duration);
        $("#npCur").textContent = fmtTime(ratio * duration);
        seekInputs.forEach((other) => {
          if (other && other !== input) {
            other.value = input.value;
            other.style.setProperty("--p", `${ratio * 100}%`);
          }
        });
        input.style.setProperty("--p", `${ratio * 100}%`);
      });
      const commit = () => {
        if (crossfade) cancelCrossfade();
        const duration = durationNow();
        const ratio = Number(input.value) / 1000;
        if (duration > 0) {
          audio.currentTime = clamp(ratio * duration, 0, duration);
        }
        state.seeking = false;
        updateTransport();
        saveState();
      };
      input.addEventListener("change", commit);
      input.addEventListener("pointerup", () => {
        if (state.seeking) commit();
      });
    });

    const volumeInputs = [$("#volume"), $("#npVolume")];
    volumeInputs.forEach((input) => {
      if (!input) return;
      input.addEventListener("input", () => {
        const value = Number(input.value) / 100;
        state.volume = clamp(value, 0, 1);
        applyElementGain(audioA);
        applyElementGain(audioB);
        volumeInputs.forEach((other) => {
          if (!other) return;
          other.value = String(Math.round(state.volume * 100));
          other.style.setProperty("--p", `${state.volume * 100}%`);
        });
        saveState();
      });
    });

    // Swipe vers le bas pour fermer le grand lecteur
    let touchStartY = 0;
    let touchStartTime = 0;
    $("#npTop").addEventListener(
      "touchstart",
      (event) => {
        touchStartY = event.touches[0].clientY;
        touchStartTime = Date.now();
      },
      { passive: true }
    );
    $("#npTop").addEventListener(
      "touchend",
      (event) => {
        const delta = event.changedTouches[0].clientY - touchStartY;
        if (delta > 70 || (delta > 40 && Date.now() - touchStartTime < 250)) {
          closeNowPlaying();
        }
      },
      { passive: true }
    );

    document.addEventListener("keydown", (event) => {
      const target = event.target;
      if (target.closest("input, textarea, select")) return;
      if (event.key === "MediaTrackNext") {
        event.preventDefault();
        next();
        return;
      }
      if (event.key === "MediaTrackPrevious") {
        event.preventDefault();
        prev();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "ArrowRight") {
        event.preventDefault();
        next();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "ArrowLeft") {
        event.preventDefault();
        prev();
        return;
      }
      if (event.key === "Escape") {
        if (state.queueOpen) closeQueue();
        else if (state.nowPlayingOpen) closeNowPlaying();
        return;
      }
      if (event.key === " " && !target.closest("button, [role='button']")) {
        event.preventDefault();
        togglePlay();
        return;
      }
      if (event.key === "ArrowRight" && state.nowPlayingOpen) {
        audio.currentTime = Math.min(durationNow(), audio.currentTime + 5);
      }
      if (event.key === "ArrowLeft" && state.nowPlayingOpen) {
        audio.currentTime = Math.max(0, audio.currentTime - 5);
      }
    });
  }

  function bindAudio() {
    [audioA, audioB].forEach((element) => bindAudioElement(element));
  }

  function bindAudioElement(el) {
    const isActive = () => el === audio;

    el.addEventListener("timeupdate", () => {
      if (!isActive()) return;
      updateTransport();
      positionTimer += 1;
      if (positionTimer % 8 === 0) updatePositionState();
      if (positionTimer % 12 === 0) saveState();
      sendPresence(false);

      const track = currentTrack();
      const nowMs = Date.now();
      if (!el.paused) {
        if (lastStatsTick) {
          const delta = Math.min(5, (nowMs - lastStatsTick) / 1000);
          stats.seconds += delta;
          pendingStats.seconds += delta;
        }
        lastStatsTick = nowMs;
        if (track && el.currentTime > 2 && lastMarkedTrack !== track.id) {
          markPlay(track);
        }
        if (stats.seconds - lastStatsSaved > 10) {
          lastStatsSaved = stats.seconds;
          saveStats();
          if (hasPendingStats()) queueStatsFlush(400);
        }

        const duration = el.duration || 0;
        const remaining = duration - el.currentTime;
        const mixSeconds = clamp(Number(settings.transition) || 0, 0, 12);
        if (
          mixSeconds > 0 &&
          track &&
          Number.isFinite(duration) &&
          duration > mixSeconds + 2 &&
          !crossfade &&
          remaining > 0.05 &&
          remaining <= mixSeconds
        ) {
          startCrossfade(mixSeconds, remaining);
        }
      } else {
        lastStatsTick = 0;
      }
    });
    el.addEventListener("durationchange", () => {
      if (isActive()) updateTransport();
    });
    el.addEventListener("loadedmetadata", () => {
      if (!isActive()) return;
      if (pendingSeek != null && Number.isFinite(el.duration)) {
        el.currentTime = Math.min(pendingSeek, Math.max(0, el.duration - 0.25));
        pendingSeek = null;
      }
      updateTransport();
    });
    el.addEventListener("play", () => {
      if (!isActive()) return;
      state.playing = true;
      lastErrorTrack = null;
      suppressPauseFadeUntil = 0;
      setupAudioGraph();
      if (audioCtx) audioCtx.resume().catch(() => {});
      updateTransport();
      updatePositionState();
      if ("mediaSession" in navigator) {
        try {
          navigator.mediaSession.playbackState = "playing";
        } catch (_) {}
      }
      sendPresence(true);
    });
    el.addEventListener("pause", () => {
      if (!isActive()) return;
      if (crossfade) {
        const nearEnd =
          el.ended ||
          (Number.isFinite(el.duration) &&
            el.duration > 0 &&
            el.currentTime >= el.duration - 0.25);
        // Fin naturelle pendant un mix : « ended » va basculer sur le suivant.
        if (nearEnd) return;
        cancelCrossfade();
      }
      state.playing = false;
      lastStatsTick = 0;
      if (!el.ended && performance.now() > suppressPauseFadeUntil) {
        setElementGain(el, 1, 0.12);
      }
      sendPresence(true);
      updateTransport();
      saveState();
      if ("mediaSession" in navigator) {
        try {
          navigator.mediaSession.playbackState = "paused";
        } catch (_) {}
      }
    });
    el.addEventListener("ended", () => {
      if (crossfade && crossfade.from === el) {
        commitCrossfade();
        return;
      }
      if (!isActive()) return;
      state.playing = false;
      sendPresence(true);
      if (state.repeat === "one") {
        el.currentTime = 0;
        el.play().catch(() => {});
      } else {
        next(true);
      }
    });
    el.addEventListener("error", () => {
      if (!isActive()) return;
      if (crossfade) cancelCrossfade();
      const track = currentTrack();
      if (!track || lastErrorTrack === track.id) return;
      lastErrorTrack = track.id;
      const ext = (track.mime || "").split("/")[1] || "format";
      toast(`Lecture impossible (${ext.toUpperCase()} non pris en charge ?)`);
    });
    el.addEventListener("seeking", () => {
      if (!isActive()) return;
      if (crossfade) cancelCrossfade();
    });
    el.addEventListener("seeked", () => {
      if (!isActive()) return;
      sendPresence(true);
    });
    // Ne jamais recopier el.volume dans state.volume : les fondus et le
    // crossfade modifient el.volume (jusqu'à 0), et cela remettait le volume
    // général à zéro au titre suivant. Le volume utilisateur est géré par le
    // curseur et appliqué via applyElementGain().
  }

  function bindChrome() {
    document.addEventListener("click", (event) => {
      const nav = event.target.closest("[data-nav]");
      if (nav) {
        event.preventDefault();
        navigate(nav.dataset.nav);
      }
    });

    main.addEventListener("click", onMainClick);
    main.addEventListener("keydown", onMainKeydown);

    $("#rescanBtn").addEventListener("click", rescanLibrary);
    $("#sidebarRescan").addEventListener("click", rescanLibrary);
    $("#sidebarAutotag")?.addEventListener("click", autotagLibrary);

    $("#searchToggle").addEventListener("click", () => {
      const open = topbar.classList.toggle("search-open");
      if (open) {
        window.setTimeout(() => searchInput.focus(), 60);
      } else {
        searchInput.blur();
      }
    });

    let searchTimer = 0;
    searchInput.addEventListener("input", () => {
      const value = searchInput.value;
      searchClear.hidden = !value;
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.query = value;
        if (!value.trim()) applyHash();
        renderMain();
        if (value.trim()) main.scrollTop = 0;
      }, 110);
    });

    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        searchInput.value = "";
        searchClear.hidden = true;
        state.query = "";
        topbar.classList.remove("search-open");
        applyHash();
        renderMain();
      }
    });

    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      searchClear.hidden = true;
      state.query = "";
      searchInput.focus();
      applyHash();
      renderMain();
    });

    $("#queueList").addEventListener("click", (event) => {
      if (event.target.closest("[data-auto-toggle]")) {
        setAutoplay(false);
        return;
      }
      const remove = event.target.closest("[data-queue-remove]");
      if (remove) {
        removeFromQueue(Number(remove.dataset.queueRemove));
        return;
      }
      const item = event.target.closest("[data-queue-index]");
      if (item) {
        const index = Number(item.dataset.queueIndex);
        if (index >= 0 && index < state.queue.length) setIndex(index, true);
      }
    });

    $("#queueList").addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const item = event.target.closest("[data-queue-index]");
      if (!item || event.target.closest("button")) return;
      event.preventDefault();
      item.click();
    });

    window.addEventListener("hashchange", () => {
      state.query = "";
      searchInput.value = "";
      searchClear.hidden = true;
      applyHash();
      renderMain();
      main.scrollTop = 0;
    });

    window.addEventListener("pagehide", saveState);

    window.addEventListener("beforeunload", () => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            favorites: [...state.favorites],
            volume: state.volume,
            shuffle: state.shuffle,
            shuffleBag: state.shuffleBag,
            shuffleHistory: state.shuffleHistory,
            repeat: state.repeat,
            queue: state.queue,
            autoCount: state.autoCount,
            queueScope: state.queueScope,
            index: state.index,
            currentId: currentId(),
            time: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
          })
        );
      } catch (_) {}
    });
  }

  // ----------------------------------------------------------
  // Connexion
  // ----------------------------------------------------------

  function showAuthGate() {
    if (!authGate) return;
    authGate.hidden = false;
    document.body.classList.add("auth-locked");
    window.setTimeout(() => $("#authPassword")?.focus(), 80);
  }

  function bindAuth() {
    const form = $("#authForm");
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = $("#authPassword");
      const errorBox = $("#authError");
      const button = form.querySelector("button[type=submit]");
      errorBox.textContent = "";
      button.disabled = true;
      try {
        const response = await fetch("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: input.value }),
        });
        if (!response.ok) {
          errorBox.textContent = "Mot de passe incorrect.";
          input.select();
          return;
        }
        location.reload();
      } catch (_) {
        errorBox.textContent = "Connexion impossible. Vérifie le réseau.";
      } finally {
        button.disabled = false;
      }
    });
  }

  function bindSettings() {
    const root = $(".settings");
    if (!root) return;
    updateSleepUi();

    const rerender = () => {
      const scroll = main.scrollTop;
      renderMain();
      main.scrollTop = scroll;
    };

    root.addEventListener("click", (event) => {
      const segButton = event.target.closest("[data-seg] button");
      if (segButton) {
        const key = segButton.parentElement.dataset.seg;
        const raw = segButton.dataset.value;
        settings[key] =
          key === "transition" ? Number(raw) : raw;
        if (key === "transition") settings.transition = clamp(settings.transition, 0, 12);
        saveSettings();
        applySettings();
        [...segButton.parentElement.children].forEach((button) =>
          button.classList.toggle("active", button === segButton)
        );
        if (key === "sort" && state.view === "tracks") rerender();
        return;
      }

      const toggle = event.target.closest("[data-toggle]");
      if (toggle) {
        const key = toggle.dataset.toggle;
        if (key === "radio") {
          setAutoplay(!settings.radio);
          return;
        }
        settings[key] = !settings[key];
        saveSettings();
        applySettings();
        if (key === "eqEnabled") {
          rerender();
          return;
        }
        toggle.classList.toggle("on", Boolean(settings[key]));
        toggle.setAttribute("aria-checked", String(Boolean(settings[key])));
        return;
      }

      const accentButton = event.target.closest("[data-accent]");
      if (accentButton) {
        settings.accent = accentButton.dataset.accent;
        saveSettings();
        applySettings();
        $$(".accent-dot").forEach((dot) =>
          dot.classList.toggle("active", dot === accentButton)
        );
        return;
      }

      const preset = event.target.closest("[data-eq-preset]");
      if (preset) {
        const key = preset.dataset.eqPreset;
        settings.eqEnabled = true;
        settings.eqPreset = key;
        if (key !== "custom" && EQ_PRESETS[key]) {
          settings.eqGains = [...EQ_PRESETS[key]];
        }
        saveSettings();
        applySettings();
        rerender();
        return;
      }

      const sleepButton = event.target.closest("[data-sleep-min]");
      if (sleepButton) {
        const minutes = Number(sleepButton.dataset.sleepMin);
        if (minutes > 0) startSleepTimer(minutes);
        else clearSleepTimer(true);
        updateSleepUi();
        return;
      }

      const action = event.target.closest("[data-settings-action]");
      if (action) {
        const name = action.dataset.settingsAction;
        if (name === "export") {
          exportData();
        } else if (name === "autotag") {
          void autotagLibrary();
        } else if (name === "install") {
          if (!installPrompt) {
            toast("Utilise le menu du navigateur pour installer Sonora");
            return;
          }
          const prompt = installPrompt;
          installPrompt = null;
          prompt.prompt();
          prompt.userChoice.finally(() => rerender());
        } else if (name === "import") {
          $("#importFile")?.click();
        } else if (name === "reset-stats") {
          if (
            window.confirm(
              "Effacer l'historique et les statistiques d'écoute de cet appareil ?"
            )
          ) {
            stats.seconds = 0;
            stats.plays = 0;
            stats.tracks = {};
            stats.recent = [];
            pendingStats.seconds = 0;
            pendingStats.plays = 0;
            pendingStats.tracks = {};
            pendingStats.recent = [];
            markStatsMigrated();
            saveStats();
            rerender();
            void (async () => {
              try {
                const data = await apiJson("/api/stats", { method: "DELETE" });
                if (data && data.stats) {
                  applyServerStats(data.stats);
                  saveStats();
                }
                toast("Statistiques effacées");
              } catch (error) {
                if (error.unauthorized) return;
                toast("Statistiques effacées sur cet appareil seulement");
              }
            })();
          }
        } else if (name === "reset-settings") {
          if (
            window.confirm(
              "Rétablir tous les paramètres par défaut ? Tes favoris et ton historique sont conservés."
            )
          ) {
            Object.assign(settings, DEFAULT_SETTINGS, {
              eqGains: [...DEFAULT_SETTINGS.eqGains],
            });
            saveSettings();
            applySettings();
            rerender();
            toast("Paramètres réinitialisés");
          }
        }
        return;
      }
    });

    root.addEventListener("input", (event) => {
      const slider = event.target.closest("[data-eq]");
      if (!slider) return;
      const index = Number(slider.dataset.eq);
      const value = clamp(Number(slider.value) || 0, -12, 12);
      settings.eqEnabled = true;
      settings.eqPreset = "custom";
      settings.eqGains[index] = value;
      saveSettings();
      applyEq();
      slider.style.setProperty("--p", `${((value + 12) / 24) * 100}%`);
      const label = $(`#eqVal${index}`);
      if (label) label.textContent = `${value > 0 ? "+" : ""}${value} dB`;
      $$("[data-eq-preset]").forEach((chip) =>
        chip.classList.toggle("active", chip.dataset.eqPreset === "custom")
      );
    });

    $("#importFile")?.addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      importData(file);
      event.target.value = "";
    });
  }

  // ----------------------------------------------------------
  // Playlists : modales et interactions
  // ----------------------------------------------------------

  const playlistModal = $("#playlistModal");
  const playlistModalTitle = $("#playlistModalTitle");
  const playlistModalSub = $("#playlistModalSub");
  const playlistModalBody = $("#playlistModalBody");
  const playlistDialog = $("#playlistDialog");
  const playlistForm = $("#playlistForm");
  const playlistNameInput = $("#playlistName");
  const playlistDescriptionInput = $("#playlistDescription");
  const playlistDialogTitle = $("#playlistDialogTitle");
  const playlistSaveBtn = $("#playlistSaveBtn");

  let pickerTrackId = null;
  let addTracksPlaylistId = null;
  let dialogPlaylistId = null;
  let dialogPendingTrackId = null;

  function closePlaylistModal() {
    if (playlistModal) playlistModal.hidden = true;
    pickerTrackId = null;
    addTracksPlaylistId = null;
  }

  function closePlaylistDialog() {
    if (playlistDialog) playlistDialog.hidden = true;
    dialogPlaylistId = null;
    dialogPendingTrackId = null;
  }

  function openPlaylistDialog(playlist = null, pendingTrackId = null) {
    if (!playlistDialog) return;
    dialogPlaylistId = playlist ? playlist.id : null;
    dialogPendingTrackId = pendingTrackId;
    playlistDialogTitle.textContent = playlist
      ? "Modifier la playlist"
      : "Nouvelle playlist";
    playlistSaveBtn.textContent = playlist ? "Enregistrer" : "Créer";
    playlistNameInput.value = playlist ? playlist.name : "";
    playlistDescriptionInput.value = playlist ? playlist.description : "";
    playlistDialog.hidden = false;
    window.setTimeout(() => {
      playlistNameInput.focus();
      playlistNameInput.select();
    }, 40);
  }

  function renderPlaylistPicker() {
    if (!playlistModalBody) return;
    const track = state.tracksById.get(pickerTrackId);
    playlistModalTitle.textContent = "Ajouter à une playlist";
    playlistModalSub.textContent = track ? `${track.title} · ${track.artist}` : "";
    if (!state.playlists.length) {
      playlistModalBody.innerHTML = `<div class="modal-empty">Aucune playlist pour le moment.</div>
        <div class="modal-new"><button class="btn primary" data-picker-new>${icon(
          "plus"
        )}Créer une playlist</button></div>`;
      return;
    }
    playlistModalBody.innerHTML = `<div class="modal-body-inner">${state.playlists
      .map((playlist) => {
        const on = playlist.trackIds.includes(pickerTrackId);
        return `<button class="picker-row${on ? " current" : ""}" data-picker-playlist="${
          playlist.id
        }">
          <div class="picker-cover">${playlistCover(playlist)}</div>
          <div class="picker-info">
            <div class="picker-name">${esc(playlist.name)}</div>
            <div class="picker-sub">${plural(
              playlist.trackIds.length,
              "titre"
            )}</div>
          </div>
          <span class="picker-check${on ? " on" : ""}">${icon("check")}</span>
        </button>`;
      })
      .join("")}</div>
      <div class="modal-new"><button class="btn ghost" data-picker-new>${icon(
        "plus"
      )}Nouvelle playlist</button></div>`;
  }

  function openPlaylistPicker(trackId) {
    if (!playlistModal || !state.tracksById.has(trackId)) return;
    pickerTrackId = trackId;
    addTracksPlaylistId = null;
    renderPlaylistPicker();
    playlistModal.hidden = false;
  }

  function renderAddTracks() {
    if (!playlistModalBody) return;
    const playlist = state.playlistsById.get(addTracksPlaylistId);
    if (!playlist) {
      closePlaylistModal();
      return;
    }
    playlistModalTitle.textContent = "Ajouter des titres";
    playlistModalSub.textContent = playlist.name;
    const query = (renderAddTracks.query || "").trim().toLowerCase();
    const tracks = state.lib.tracks.filter((track) => {
      if (!query) return true;
      return `${track.title} ${track.artist} ${track.album || ""}`
        .toLowerCase()
        .includes(query);
    });
    playlistModalBody.innerHTML = `<div class="picker-search"><input id="plTrackSearch" type="search" placeholder="Rechercher un titre, un artiste…" value="${esc(
      renderAddTracks.query || ""
    )}" autocomplete="off" /></div>
      <div class="modal-body-inner">${
        tracks.length
          ? tracks
              .map((track) => {
                const on = playlist.trackIds.includes(track.id);
                return `<button class="picker-row${on ? " current" : ""}" data-picker-track="${
                  track.id
                }">
                <div class="picker-cover">${artwork(track.cover, track.title)}</div>
                <div class="picker-info">
                  <div class="picker-name">${esc(track.title)}</div>
                  <div class="picker-sub">${esc(track.artist)}${
                  track.album ? ` · ${esc(track.album)}` : ""
                }</div>
                </div>
                <span class="picker-check${on ? " on" : ""}">${icon(
                  "check"
                )}</span>
              </button>`;
              })
              .join("")
          : `<div class="modal-empty">Aucun titre ne correspond.</div>`
      }</div>`;
    const input = $("#plTrackSearch");
    if (input) {
      input.addEventListener("input", () => {
        renderAddTracks.query = input.value;
        const caret = input.selectionStart;
        renderAddTracks();
        const next = $("#plTrackSearch");
        if (next) {
          next.focus();
          next.setSelectionRange(caret, caret);
        }
      });
    }
  }

  function openAddTracksModal(playlistId) {
    if (!playlistModal || !state.playlistsById.has(playlistId)) return;
    addTracksPlaylistId = playlistId;
    pickerTrackId = null;
    renderAddTracks.query = "";
    renderAddTracks();
    playlistModal.hidden = false;
  }

  function bindPlaylistModals() {
    if (!playlistModal) return;

    playlistModal.addEventListener("click", async (event) => {
      if (event.target.closest("[data-modal-close]")) {
        closePlaylistModal();
        return;
      }
      const newBtn = event.target.closest("[data-picker-new]");
      if (newBtn) {
        const pending = pickerTrackId;
        closePlaylistModal();
        openPlaylistDialog(null, pending);
        return;
      }
      const playlistBtn = event.target.closest("[data-picker-playlist]");
      if (playlistBtn && pickerTrackId) {
        const playlistId = playlistBtn.dataset.pickerPlaylist;
        const playlist = state.playlistsById.get(playlistId);
        if (!playlist) return;
        const on = playlist.trackIds.includes(pickerTrackId);
        try {
          await togglePlaylistTrackRemote(playlistId, pickerTrackId);
          toast(on ? "Retiré de la playlist" : "Ajouté à la playlist");
          renderPlaylistPicker();
          if (state.view === "playlist") renderMain();
        } catch (error) {
          if (!error.unauthorized) toast(error.message);
        }
        return;
      }
      const trackBtn = event.target.closest("[data-picker-track]");
      if (trackBtn && addTracksPlaylistId) {
        const trackId = trackBtn.dataset.pickerTrack;
        const playlist = state.playlistsById.get(addTracksPlaylistId);
        if (!playlist) return;
        const on = playlist.trackIds.includes(trackId);
        try {
          await togglePlaylistTrackRemote(addTracksPlaylistId, trackId);
          if (!on) toast("Titre ajouté");
          renderAddTracks();
          if (state.view === "playlist") renderMain();
        } catch (error) {
          if (!error.unauthorized) toast(error.message);
        }
      }
    });

    if (playlistDialog) {
      playlistDialog.addEventListener("click", (event) => {
        if (event.target.closest("[data-dialog-close]")) {
          closePlaylistDialog();
        }
      });
    }

    if (playlistForm) {
      playlistForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const name = playlistNameInput.value.trim();
        if (!name) {
          playlistNameInput.focus();
          return;
        }
        const description = playlistDescriptionInput.value.trim();
        playlistSaveBtn.disabled = true;
        try {
          let playlist;
          if (dialogPlaylistId) {
            playlist = await updatePlaylistRemote(dialogPlaylistId, {
              name,
              description,
            });
            toast("Playlist modifiée");
          } else {
            playlist = await createPlaylistRemote(name, description);
            toast("Playlist créée");
          }
          const pending = dialogPendingTrackId;
          closePlaylistDialog();
          if (pending && playlist) {
            await togglePlaylistTrackRemote(playlist.id, pending);
            toast("Titre ajouté à la playlist");
          }
          if (state.view === "playlists" || state.view === "playlist") {
            renderMain();
          }
          if (pending) openPlaylist(playlist.id);
        } catch (error) {
          if (!error.unauthorized) toast(error.message);
        } finally {
          playlistSaveBtn.disabled = false;
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (playlistDialog && !playlistDialog.hidden) {
        closePlaylistDialog();
      } else if (playlistModal && !playlistModal.hidden) {
        closePlaylistModal();
      }
    });
  }

  // ----------------------------------------------------------
  // Init
  // ----------------------------------------------------------

  function init() {
    restoreState();
    applySettings();
    bindPlayer();
    bindAudio();
    bindChrome();
    bindPlaylistModals();
    bindAuth();
    setupMediaSession();
    syncModes();
    renderMain();
    loadLibrary();

    document.addEventListener("visibilitychange", () => {
      // Les requestAnimationFrame sont suspendus écran verrouillé : on
      // applique immédiatement les volumes finaux pour ne pas rester à 0.
      finishElementRamps();
      if (!document.hidden) {
        refreshUserData();
      } else {
        saveStats();
        void flushStats({ keepalive: true });
      }
    });
    window.addEventListener("pagehide", () => {
      finishElementRamps();
      saveStats();
      void flushStats({ keepalive: true });
    });
    window.addEventListener("focus", refreshUserData);
    window.addEventListener("online", () => {
      if (document.hidden) return;
      if (hasPendingStats()) queueStatsFlush(300);
      refreshUserData();
    });

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      if (state.view === "settings") renderMain();
    });
    window.addEventListener("appinstalled", () => {
      installPrompt = null;
      if (state.view === "settings") renderMain();
      toast("Sonora installé");
    });

    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
      });
    }
  }

  init();
})();
