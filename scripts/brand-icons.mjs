// Builds every icon of the app and the README header from the kit in brand/kit-embrace. Renders
// with Playwright's Chromium; the .icns needs macOS (iconutil). Run from the repo root:
// node scripts/brand-icons.mjs
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { chromium } from "playwright"

const kit = "brand/kit-embrace"
const INK = "#17171B"
const TILE = "#FFFFFF" // --tg-brand-tile
const EDGE = `stroke="#000" stroke-opacity="0.12"` // keeps the white tile visible on white
const ATTENTION = "#F2A541" // --tg-attention (dark)

const paths = (file) =>
  [...readFileSync(`${kit}/${file}`, "utf8").matchAll(/<path[^>]*\/>/g)].map((m) => m[0]).join("")
const symbol = paths("tango-symbol-color.svg")
const small = paths("favicon.svg").replace('class="a"', `fill="${INK}"`)

const svg = (size, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><title>Tango</title>${body}</svg>`
// A favicon: the tile fills the square, the symbol has the small sizes' wider gap.
const favicon = (dot) =>
  svg(256, `<rect x="4" y="4" width="248" height="248" rx="54" fill="${TILE}" ${EDGE} stroke-width="8"/>` +
    `<g transform="translate(16 16) scale(0.875)">${small}</g>` +
    (dot ? `<circle cx="204" cy="52" r="52" fill="${ATTENTION}" stroke="${TILE}" stroke-width="16"/>` : ""))
// The app icon: an 824px tile with the macOS margin.
const appIcon = (dot) =>
  svg(1024, `<rect x="102" y="102" width="820" height="820" rx="184" fill="${TILE}" ${EDGE} stroke-width="4"/>` +
    `<g transform="translate(207.36 207.36) scale(2.38)">${symbol}</g>` +
    (dot ? `<circle cx="850" cy="174" r="128" fill="${ATTENTION}" stroke="${TILE}" stroke-width="28"/>` : ""))
// Installed web app and iOS: a full square, the system rounds it.
const square = svg(256, `<rect width="256" height="256" fill="${TILE}"/><g transform="translate(38.4 38.4) scale(0.7)">${symbol}</g>`)

const browser = await chromium.launch()
const page = await browser.newPage()
async function png(svg, size, file) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`
  )
  writeFileSync(file, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }))
}

const scratch = ".agent/icons" // git-ignored
mkdirSync(`${scratch}/tango.iconset`, { recursive: true })

async function ico(markup, sizes, file) {
  const icoParts = []
  for (const size of sizes) {
    const part = `${scratch}/ico-${size}.png`
    await png(markup(size), size, part)
    icoParts.push({ size, data: readFileSync(part) })
  }
  // An .ico of PNG images (Vista and later read PNG entries).
  const header = Buffer.alloc(6 + 16 * icoParts.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(icoParts.length, 4)
  let offset = header.length
  icoParts.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i
    header.writeUInt8(size % 256, at)
    header.writeUInt8(size % 256, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(data.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  writeFileSync(file, Buffer.concat([header, ...icoParts.map((p) => p.data)]))
}

writeFileSync("web/public/favicon.svg", favicon(false))
writeFileSync("web/public/favicon-attention.svg", favicon(true))
await ico(() => favicon(false), [16, 32, 48], "web/public/favicon.ico")
await png(square, 180, "web/public/apple-touch-icon.png")
await png(square, 192, "web/public/icon-192.png")
await png(square, 512, "web/public/icon-512.png")

const app = (size) => (size < 48 ? favicon(false) : appIcon(false))
writeFileSync("desktop/assets/icon.svg", appIcon(false))
await png(appIcon(false), 1024, "desktop/assets/icon.png")
await png(appIcon(true), 1024, "desktop/assets/icon-attention.png")
await ico(app, [16, 32, 48, 64, 128, 256], "desktop/assets/icon.ico")
for (const size of [16, 32, 48, 64, 128, 256, 512]) await png(app(size), size, `desktop/assets/linux/${size}x${size}.png`)
if (process.platform === "darwin") {
  for (const size of [16, 32, 128, 256, 512]) {
    await png(app(size), size, `${scratch}/tango.iconset/icon_${size}x${size}.png`)
    await png(app(size * 2), size * 2, `${scratch}/tango.iconset/icon_${size}x${size}@2x.png`)
  }
  execFileSync("iconutil", ["-c", "icns", `${scratch}/tango.iconset`, "-o", "desktop/assets/icon.icns"])
}

for (const [name, source] of [["light", "color"], ["dark", "color-dark"]]) {
  await page.setViewportSize({ width: 2560, height: 800 })
  await page.setContent(
    `<body style="margin:0;height:800px;display:grid;place-items:center;background:transparent">` +
      readFileSync(`${kit}/tango-horizontal-${source}.svg`, "utf8").replace("<svg ", `<svg height="480" `)
  )
  writeFileSync(`${kit}/readme-header-${name}.png`, await page.screenshot({ omitBackground: true }))
}
await browser.close()
console.log("done")
