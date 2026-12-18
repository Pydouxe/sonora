"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sonora", {
  retry: () => ipcRenderer.send("sonora-retry"),
});
