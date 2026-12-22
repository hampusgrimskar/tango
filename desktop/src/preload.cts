import electron = require("electron")

const { contextBridge, ipcRenderer } = electron

// Only present in the desktop app; the web UI checks for it (see directory-picker.tsx).
contextBridge.exposeInMainWorld("tangoDesktop", {
  /** Opens the system's folder dialog; resolves to the chosen path, or null if cancelled. */
  pickDirectory: (defaultPath: string | null): Promise<string | null> =>
    ipcRenderer.invoke("pick-directory", defaultPath),
  /** Opens a file with its default app; resolves to "" or the system's error message. */
  openPath: (file: string): Promise<string> => ipcRenderer.invoke("open-path", file),
  /** Shows a file in Finder (or the system's file manager). */
  showItemInFolder: (file: string): Promise<void> => ipcRenderer.invoke("show-item-in-folder", file),
  /** The system: macOS draws its traffic lights inside the page's title bar. */
  platform: process.platform,
  /** Windows and Linux: the colours of the window buttons drawn over the page's title bar. */
  setTitleBarColors: (colors: { color: string; symbolColor: string }): void =>
    ipcRenderer.send("set-title-bar-colors", colors),
  /** The theme's light or dark side, or "system": macOS draws the window's edge and menus to match. */
  setAppearance: (appearance: "light" | "dark" | "system"): void => ipcRenderer.send("set-appearance", appearance),
  /** How many sessions wait for the user (the dock icon's amber dot). */
  setAttention: (count: number): void => ipcRenderer.send("set-attention", count),
})
