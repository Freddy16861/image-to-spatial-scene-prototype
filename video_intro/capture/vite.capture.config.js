// Capture-only dev server: same app, but the GPU service runs on 8775 because
// 8765 is taken by another local project on this machine. Run from repo root:
//   node node_modules/vite/bin/vite.js --config video_intro/capture/vite.capture.config.js
import base from '../../vite.config.js'

const proxy = { '/gpu': { ...base.server.proxy['/gpu'], target: 'http://127.0.0.1:8775' } }

export default {
  ...base,
  server: {
    ...base.server,
    proxy,
    // the capture browser profile and recordings live under video_intro/: never watch them
    watch: { ignored: [...base.server.watch.ignored, '**/video_intro/**'] },
    port: 5181, strictPort: true, host: '127.0.0.1' },
  preview: { ...base.preview, proxy }
}
