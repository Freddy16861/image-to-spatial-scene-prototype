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

export default {
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },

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
  optimizeDeps: {
    exclude: ['onnxruntime-web', 'onnxruntime-web/webgpu']
  }
}
