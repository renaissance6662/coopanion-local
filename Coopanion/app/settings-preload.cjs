/**
 * Preload of the settings window: the page reads its language from localStorage
 * (`cortico.console.language`) when it loads (console/base/language.ts); here that is the app
 * language, written before each page load.
 *
 * window.coopanionWindow supplies the platform, sends the page palette to the native window controls and,
 * in a packaged app, reads and sets the start at login.
 *
 * This offline build has no updater, so `window.coopanionUpdate` is never exposed.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("coopanionWindow", {
  platform: process.platform,
  setTheme: (theme) => ipcRenderer.send("settings:theme", theme),
  ...(ipcRenderer.sendSync("settings:login-item") === null
    ? {}
    : {
        loginItem: {
          get: () => ipcRenderer.sendSync("settings:login-item"),
          set: (on) => ipcRenderer.send("settings:login-item", on === true),
        },
      }),
});

try {
  localStorage.setItem(
    "cortico.console.language",
    ipcRenderer.sendSync("settings:language"),
  );
} catch {
  /* a page without storage (the starting page) */
}

// Updates are removed in this offline build; no updater bridge is exposed.
