"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("videoDownloader", {
  downloadVideo: (url) => ipcRenderer.invoke("download-video", { url })
});
