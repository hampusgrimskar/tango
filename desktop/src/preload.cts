import electron = require("electron")

const { contextBridge, ipcRenderer, webFrame } = electron

// Only present in the desktop app; the web UI checks for it (see directory-picker.tsx).
contextBridge.exposeInMainWorld("tangoDesktop", {
  /** Opens the system's folder dialog; resolves to the chosen path, or null if cancelled. */
  pickDirectory: (defaultPath: string | null): Promise<string | null> =>
    ipcRenderer.invoke("pick-directory", defaultPath),
  /** The system: macOS draws its traffic lights inside the page's title bar. */
  platform: process.platform,
  /** Windows and Linux: the colours of the window buttons drawn over the page's title bar. */
  setTitleBarColors: (colors: { color: string; symbolColor: string }): void =>
    ipcRenderer.send("set-title-bar-colors", colors),
  /** macOS: the middle of the page's title bar, in the page's px, for the traffic lights. */
  setTrafficLightsCentre: (y: number): void =>
    ipcRenderer.send("set-traffic-lights-centre", y * webFrame.getZoomFactor()),
  /** The page's zoom, 1 at 100%. */
  zoomFactor: (): number => webFrame.getZoomFactor(),
  /** The theme's light or dark side, or "system": macOS draws the window's edge and menus to match. */
  setAppearance: (appearance: "light" | "dark" | "system"): void => ipcRenderer.send("set-appearance", appearance),
  /** How many sessions wait for the user (the dock icon's amber dot). */
  setAttention: (count: number): void => ipcRenderer.send("set-attention", count),
})
