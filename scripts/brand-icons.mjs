// Builds the favicons (the symbol on the dark tile, as the brand asks below 32px) and the
// "needs you" variants with an amber dot, from the kit in brand/kit-teal-amber. Renders with
// Playwright's Chromium. Run from the repo root: node scripts/brand-icons.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { chromium } from "playwright"

const kit = "brand/kit-teal-amber"
const TILE = "#121216" // --tg-brand-tile
const ATTENTION = "#F2A541" // --tg-attention (dark): the dot sits on the dark tile

const fav = readFileSync(`${kit}/icons/web/favicon.svg`, "utf8")
const arcs = [...fav.matchAll(/<path[^>]*\/>/g)].map((m) => m[0]).join("")
const appSvg = readFileSync(`${kit}/icons/app/tango-app-icon.svg`, "utf8")

// The tile fills the square (a favicon has no margin); the symbol sits at 80% in the middle.
function tile({ dot }) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><title>Tango</title>` +
    `<rect width="256" height="256" rx="56" fill="${TILE}"/>` +
    `<g transform="translate(25.6 25.6) scale(0.8)">${arcs}</g>` +
    (dot ? `<circle cx="204" cy="52" r="52" fill="${ATTENTION}" stroke="${TILE}" stroke-width="16"/>` : "") +
    `</svg>`
  )
}
// The app icon (its tile has the macOS margin) with the dot at the tile's top right corner.
function appWithDot() {
  return appSvg.replace(
    "</svg>",
    `<circle cx="850" cy="174" r="128" fill="${ATTENTION}" stroke="${TILE}" stroke-width="28"/></svg>`
  )
}

const browser = await chromium.launch()
const page = await browser.newPage()
async function png(svg, size, file) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`
  )
  writeFileSync(file, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }))
}

mkdirSync("web/public", { recursive: true })
writeFileSync("web/public/favicon.svg", tile({ dot: false }))
writeFileSync("web/public/favicon-attention.svg", tile({ dot: true }))
const icoParts = []
for (const size of [16, 32, 48]) {
  const file = `.agent/fav-${size}.png` // scratch, git-ignored
  await png(tile({ dot: false }), size, file)
  icoParts.push({ size, data: readFileSync(file) })
}
await png(appWithDot(), 1024, "desktop/assets/icon-attention.png")
await browser.close()

// An .ico of PNG images (Vista and later read PNG entries).
const header = Buffer.alloc(6 + 16 * icoParts.length)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(icoParts.length, 4)
let offset = header.length
icoParts.forEach(({ size, data }, i) => {
  const at = 6 + 16 * i
  header.writeUInt8(size, at)
  header.writeUInt8(size, at + 1)
  header.writeUInt16LE(1, at + 4)
  header.writeUInt16LE(32, at + 6)
  header.writeUInt32LE(data.length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += data.length
})
writeFileSync("web/public/favicon.ico", Buffer.concat([header, ...icoParts.map((p) => p.data)]))
console.log("done")
