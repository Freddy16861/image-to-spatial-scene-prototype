// Fixture I/O for the real-photograph regression suite.
//
// A fixture is a directory under verification/fixtures/<name>/ holding:
//
//   photo.png    the working-resolution RGBA photograph
//   depth.f32    raw Depth Anything output, Float32, width*height, row major
//   meta.json    { width, height, note, capturedWith }
//
// The DEPTH IS CACHED ON PURPOSE. Running the model in the suite would mean a
// 100MB download, several seconds per fixture, and — worse — a moving target:
// a model or dtype change would silently alter every baseline at once and hide
// whatever the run was supposed to catch. Caching pins the model's answer so
// the suite measures what the pipeline does WITH that answer. Replacing the
// depth model is then a deliberate act: recapture, review the diffs, commit.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const here = dirname(fileURLToPath(import.meta.url))
export const FIXTURE_ROOT = join(here, '..', 'fixtures')
export const BASELINE_ROOT = join(here, '..', 'baseline')
export const OUTPUT_ROOT = join(here, '..', 'outputs')

// A fixture directory may also hold depth-<model>.f32 files: the same photo
// with depth from several models (depth-service/export_fixtures.py writes
// them). Each one is listed as its own fixture `<dir>@<model>`, so the suite
// runs the identical pipeline per model and the only variable is the depth.
// Baselines and outputs are keyed by that full name.
export function listFixtures() {
  if (!existsSync(FIXTURE_ROOT)) return []
  const names = []
  for (const entry of readdirSync(FIXTURE_ROOT, { withFileTypes: true })) {
    const dir = join(FIXTURE_ROOT, entry.name)
    if (!entry.isDirectory() || !existsSync(join(dir, 'meta.json'))) continue
    if (existsSync(join(dir, 'depth.f32'))) names.push(entry.name)
    for (const file of readdirSync(dir)) {
      const match = /^depth-(.+)\.f32$/.exec(file)
      if (match) names.push(`${entry.name}@${match[1]}`)
    }
  }
  return names.sort()
}

export function loadFixture(name) {
  const [folder, variant] = name.split('@')
  const dir = join(FIXTURE_ROOT, folder)
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  const png = PNG.sync.read(readFileSync(join(dir, 'photo.png')))
  if (png.width !== meta.width || png.height !== meta.height) {
    throw new Error(`${name}: meta.json 说 ${meta.width}x${meta.height}，photo.png 是 ${png.width}x${png.height}`)
  }

  const raw = readFileSync(join(dir, variant ? `depth-${variant}.f32` : 'depth.f32'))
  const expected = meta.width * meta.height * 4
  if (raw.byteLength !== expected) {
    throw new Error(`${name}: depth.f32 应为 ${expected} 字节，实际 ${raw.byteLength}`)
  }
  const depth = new Float32Array(raw.buffer, raw.byteOffset, meta.width * meta.height)

  return {
    name,
    variant: variant ?? null,
    meta,
    width: meta.width,
    height: meta.height,
    rgba: new Uint8ClampedArray(png.data),
    depth: Float32Array.from(depth)
  }
}

export function writePng(path, pixels, width, height) {
  mkdirSync(dirname(path), { recursive: true })
  const png = new PNG({ width, height })
  png.data = Buffer.from(pixels.buffer ?? pixels, pixels.byteOffset ?? 0, width * height * 4)
  writeFileSync(path, PNG.sync.write(png))
}

export function readBaseline(name) {
  const path = join(BASELINE_ROOT, `${name}.json`)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
}

export function writeBaseline(name, data) {
  mkdirSync(BASELINE_ROOT, { recursive: true })
  writeFileSync(join(BASELINE_ROOT, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`)
}

// Renders a disparity map as the same turbo-ish ramp the in-app depth view
// uses, so a baseline PNG and a screenshot are directly comparable.
export function disparityToPixels(disparity, width, height) {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const d = Math.min(1, Math.max(0, disparity[i]))
    pixels[i * 4] = 255 * clamp01(1.5 - Math.abs(4 * d - 3))
    pixels[i * 4 + 1] = 255 * clamp01(1.5 - Math.abs(4 * d - 2))
    pixels[i * 4 + 2] = 255 * clamp01(1.5 - Math.abs(4 * d - 1))
    pixels[i * 4 + 3] = 255
  }
  return pixels
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v
}
