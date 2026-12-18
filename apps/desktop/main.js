/* Sonora — application de bureau (Electron).
 * Charge l'interface Sonora depuis l'adresse fixe du serveur et ajoute une
 * fenêtre native, un icône de barre système et les touches média.
 */
"use strict";

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  shell,
  globalShortcut,
  ipcMain,
  dialog,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_URL = "http://127.0.0.1:8080/";
const ICON_PATH = path.join(__dirname, "build", "icon.png");
const CONFIG_PATH = path.join(app.getPath("userData"), "config.json");

let mainWindow = null;
let tray = null;
let isQuitting = false;
let saveBoundsTimer = 0;

function readConfig() {
  const defaults = {
    url: process.env.SONORA_URL || DEFAULT_URL,
    window: { width: 1180, height: 780, x: null, y: null, maximized: false },
  };
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return {
      ...defaults,
      ...raw,
      window: { ...defaults.window, ...(raw.window || {}) },
    };
  } catch (_) {
    return defaults;
  }
}

let config = readConfig();

function serverUrl() {
  try {
    const url = new URL(process.env.SONORA_URL || config.url || DEFAULT_URL);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("protocole non pris en charge");
    }
    return url.toString();
  } catch (_) {
    return DEFAULT_URL;
  }
}

function writeConfig() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  } catch (_) {
    /* disque plein / droits : sans gravité */
  }
}

function saveWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  config.window = {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    maximized: mainWindow.isMaximized(),
  };
  writeConfig();
}

function scheduleSaveBounds() {
  clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(saveWindowBounds, 400);
}

function sameServer(url) {
  try {
    return new URL(url).origin === new URL(serverUrl()).origin;
  } catch (_) {
    return false;
  }
}

/* ---------- Commandes média ---------- */

function clickInPage(selector) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const code = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return false;
    el.click();
    return true;
  })()`;
  mainWindow.webContents.executeJavaScript(code, true).catch(() => {});
}

const playerCommands = {
  playpause: () => clickInPage("#playBtn"),
  next: () => clickInPage("#nextBtn"),
  previous: () => clickInPage("#prevBtn"),
};

function registerMediaKeys() {
  const shortcuts = [
    ["MediaPlayPause", playerCommands.playpause],
    ["MediaNextTrack", playerCommands.next],
    ["MediaPreviousTrack", playerCommands.previous],
  ];
  for (const [accelerator, handler] of shortcuts) {
    try {
      globalShortcut.register(accelerator, handler);
    } catch (_) {
      /* touche déjà utilisée par le système */
    }
  }
}

/* ---------- Fenêtre ---------- */

function errorPage(message) {
  const safe = String(message || "Connexion impossible").replace(/[<>&"]/g, (c) => ({
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    '"': "&quot;",
  }[c]));
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Sonora</title><style>
  :root{color-scheme:dark}*{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#07060d;color:#f4f2fb;font:16px/1.5 system-ui,sans-serif;padding:24px}
  .card{max-width:520px;text-align:center;background:#12101c;border:1px solid #2a2540;border-radius:24px;padding:36px 30px}
  h1{margin:0 0 8px;font-size:24px}p{margin:0 0 24px;color:#b9b3cf;word-break:break-word}
  button{appearance:none;border:0;border-radius:999px;background:linear-gradient(120deg,#a78bfa,#d957f0,#ff5f8f);color:#fff;font:inherit;font-weight:600;padding:13px 24px;cursor:pointer}
  small{display:block;margin-top:20px;color:#77708f;font-size:12px;word-break:break-all}
  </style></head><body><main class="card"><h1>Sonora n'est pas joignable</h1>
  <p>${safe}</p><button id="retry">Réessayer</button>
  <small>${serverUrl()}</small></main>
  <script>document.getElementById("retry").onclick=()=>window.sonora.retry()</script>
  </body></html>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

function showConnectionError(message) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(errorPage(message)).catch(() => {});
}

function loadSonora() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(serverUrl()).catch((error) => {
    showConnectionError(error && error.message);
  });
}

function createWindow() {
  const bounds = config.window || {};
  mainWindow = new BrowserWindow({
    width: bounds.width || 1180,
    height: bounds.height || 780,
    ...(Number.isInteger(bounds.x) ? { x: bounds.x } : {}),
    ...(Number.isInteger(bounds.y) ? { y: bounds.y } : {}),
    minWidth: 780,
    minHeight: 560,
    title: "Sonora",
    icon: ICON_PATH,
    backgroundColor: "#07060d",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  if (bounds.maximized) mainWindow.maximize();

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("resize", scheduleSaveBounds);
  mainWindow.on("move", scheduleSaveBounds);
  mainWindow.on("maximize", scheduleSaveBounds);
  mainWindow.on("unmaximize", scheduleSaveBounds);

  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    if (process.platform !== "darwin" && tray) {
      try {
        tray.displayBalloon?.({
          title: "Sonora",
          content: "La musique continue en arrière-plan.",
        });
      } catch (_) {
        /* pas de notification native */
      }
    }
  });

  // Les liens externes s'ouvrent dans le navigateur, jamais dans l'app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (sameServer(url)) return { action: "allow" };
    shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!sameServer(url) && !url.startsWith("data:")) {
      event.preventDefault();
      shell.openExternal(url).catch(() => {});
    }
  });

  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      showConnectionError(
        `${errorDescription || "Impossible de joindre le serveur"} (${errorCode})`
      );
    }
  );

  loadSonora();
}

/* ---------- Icône de barre système ---------- */

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildTray() {
  let image = nativeImage.createFromPath(ICON_PATH);
  if (!image.isEmpty() && process.platform === "linux") {
    image = image.resize({ width: 22, height: 22 });
  }
  try {
    tray = new Tray(image);
  } catch (_) {
    tray = null;
    return;
  }
  const menu = Menu.buildFromTemplate([
    { label: "Ouvrir Sonora", click: showWindow },
    { type: "separator" },
    { label: "Lecture / pause", click: playerCommands.playpause },
    { label: "Titre précédent", click: playerCommands.previous },
    { label: "Titre suivant", click: playerCommands.next },
    { type: "separator" },
    {
      label: "Copier l'adresse",
      click: () => require("electron").clipboard.writeText(serverUrl()),
    },
    {
      label: "Ouvrir dans le navigateur",
      click: () => shell.openExternal(serverUrl()).catch(() => {}),
    },
    { type: "separator" },
    {
      label: "Quitter Sonora",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setToolTip("Sonora");
  tray.setContextMenu(menu);
  tray.on("click", showWindow);
}

/* ---------- Menu natif ---------- */

function buildMenu() {
  const template = [
    {
      label: "Sonora",
      submenu: [
        { label: "Ouvrir Sonora", accelerator: "CmdOrCtrl+O", click: showWindow },
        { label: "Recharger", accelerator: "CmdOrCtrl+R", click: loadSonora },
        { type: "separator" },
        {
          label: "Adresse du serveur…",
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "Adresse du serveur",
              message: "Adresse utilisée par l'application",
              detail:
                `${serverUrl()}\n\n` +
                `Modifie "url" dans :\n${CONFIG_PATH}\npuis redémarre Sonora.`,
              buttons: ["OK"],
            });
          },
        },
        { type: "separator" },
        {
          label: "Quitter",
          accelerator: process.platform === "darwin" ? "Cmd+Q" : "Ctrl+Q",
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: "Lecture",
      submenu: [
        { label: "Lecture / pause", click: playerCommands.playpause },
        { label: "Titre précédent", click: playerCommands.previous },
        { label: "Titre suivant", click: playerCommands.next },
      ],
    },
    {
      label: "Affichage",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Aide",
      submenu: [
        {
          label: "Ouvrir dans le navigateur",
          click: () => shell.openExternal(serverUrl()).catch(() => {}),
        },
      ],
    },
  ];
  if (process.platform === "darwin") {
    template.unshift({
      label: app.name,
      submenu: [{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "quit" }],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------- Démarrage ---------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
  if (process.platform === "linux") {
    app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
  }

  app.whenReady().then(() => {
    app.setName("Sonora");
    writeConfig();
    createWindow();
    buildMenu();
    buildTray();
    registerMediaKeys();

    app.on("activate", showWindow);
  });

  app.on("window-all-closed", () => {
    // On garde l'application vivante (barre système) pour la lecture.
  });

  app.on("before-quit", () => {
    isQuitting = true;
    saveWindowBounds();
    globalShortcut.unregisterAll();
  });

  ipcMain.on("sonora-retry", () => loadSonora());
}
