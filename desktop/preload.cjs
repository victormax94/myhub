const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("myhubDesktop", Object.freeze({
  importPrototype: () => ipcRenderer.invoke("myhub:import-prototype"),
  importCommunity: (url) => ipcRenderer.invoke("myhub:import-community", url),
}));
