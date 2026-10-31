// Cross-origin isolation headers.
//
// WASM multithreading needs SharedArrayBuffer, which browsers only expose to
// cross-origin isolated documents. Without these headers ort-web silently pins
// itself to one thread — that is the difference between ~75s and ~10s for a
// LaMa pass on this machine.
//
// COEP is `credentialless` rather than `require-corp` deliberately: the depth
// model streams from huggingface.co, and require-corp would block it unless
// that CDN sent Cross-Origin-Resource-Policy headers (it does not).
// `credentialless` keeps isolation while still allowing credential-free
// cross-origin fetches, so both the model download and the threads work.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless'
}

// Dev-only: compare.html posts matched LDI / SHARP frames here so a capture
// run lands on disk as PNGs (verification/outputs/ldi-vs-sharp/). Never part
// of a build; paths are confined to that one folder.
function saveCapturesPlugin() {
  return {
    name: 'save-compare-captures',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__save-capture', async (req, res) => {
        const { mkdir, writeFile } = await import('node:fs/promises')
        const { join, resolve } = await import('node:path')
        const root = resolve('verification/outputs/ldi-vs-sharp')
        const name = new URL(req.url, 'http://x').searchParams.get('name') ?? ''
        if (req.method !== 'POST' || !/^[\w@.-]+\.png$/.test(name)) {
          res.statusCode = 400
          res.end('bad request')
          return
        }
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        await mkdir(root, { recursive: true })
        await writeFile(join(root, name), Buffer.concat(chunks))
        res.end('ok')
      })
    }
  }
}

// The local GPU service (depth-service, 127.0.0.1:8767) is reached as /gpu/*
// on the app's own origin. Same-origin keeps it clear of CORS and of the
// cross-origin isolation above, and the app never hardcodes a port.
const gpuProxy = {
  '/gpu': {
    target: 'http://127.0.0.1:8767',
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/gpu/, '')
  }
}

export default {
  plugins: [saveCapturesPlugin()],
  server: {
    headers: isolationHeaders,
    proxy: gpuProxy,
    // Generated data, not source: ~1GB of splats/fixtures/renders, a Python
    // venv, and launcher logs. Watching them is pure cost, and a browser
    // download landing in verification/outputs (a locked .crdownload) crashed
    // the dev server with EBUSY. They are still SERVED; only HMR ignores them.
    // video_intro is the separate intro-video project (~65k files, ~20GB of
    // renders); crawling it at startup froze the dev server for 30s+.
    watch: {
      ignored: [
        '**/verification/**', '**/depth-service/**', '**/.local-server/**', '**/.beads/**',
        '**/video_intro/**', '**/dist/**', '**/legacy/**', '**/validation/**', '**/screenshots/**'
      ]
    }
  },
  preview: { headers: isolationHeaders, proxy: gpuProxy },

  // onnxruntime-web must NOT be pre-bundled by Vite.
  //
  // ort-web locates its .wasm files relative to its own module URL. Vite's dep
  // optimizer rewrites the module into .vite/deps/, where the wasm files do not
  // exist, and every backend then fails to initialise — the browser error is
  // "no available backend found". Excluding it keeps the module at its real
  // location; additionally src/inpaint/lama.js pins env.wasm.wasmPaths to
  // /ort/ (files copied into public/ort/), which works in both dev and build.
  //
  // Both the default entry and the /webgpu subpath are listed: lama.js imports
  // the latter, because in 1.20 the default bundle has the WebGPU execution
  // provider compiled out.
  //
  // entries: by default the dep scan crawls every .html in the project, which
  // includes the intro-video compositions under video_intro/. Only the app's
  // own two pages matter.
  optimizeDeps: {
    entries: ['index.html', 'compare.html'],
    exclude: ['onnxruntime-web', 'onnxruntime-web/webgpu']
  }
}
