import { layeredStoreSample } from '../layered/layerConfig.js'

export const params = {
  status: 'pending-validation',
  sample: 'hardware-store-interior',
  depthMode: 'real',
  renderMode: 'layered',
  quality: 'Medium',
  scatter: 0,
  depthScale: 0.82,
  depthBias: 0.08,
  pointSize: 1.7,
  noiseStrength: 0,
  noiseFrequency: 1.35,
  localForce: 0.42,
  localForceEnabled: false,
  cameraParallax: 0.72,
  depthDiscontinuityThreshold: 0.18,
  restoreSeconds: 2.2,
  backgroundTop: '#1c2430',
  backgroundBottom: '#070a10'
}

export const qualityPresets = {
  Low: {
    targetPoints: 130000,
    maxSourceSize: 720
  },
  Medium: {
    targetPoints: 300000,
    maxSourceSize: 960
  },
  High: {
    targetPoints: 520000,
    maxSourceSize: 1280
  }
}

export const sampleCatalog = [
  layeredStoreSample,
  {
    id: 'indoor-room',
    label: 'Indoor room',
    category: 'interior',
    depthPreset: 'interior'
  },
  {
    id: 'street-block',
    label: 'Street block',
    category: 'architecture',
    depthPreset: 'street'
  },
  {
    id: 'portrait',
    label: 'Single portrait',
    category: 'person',
    depthPreset: 'portrait'
  },
  {
    id: 'product',
    label: 'Single product',
    category: 'product',
    depthPreset: 'product'
  },
  {
    id: 'botanical',
    label: 'Botanical scene',
    category: 'nature',
    depthPreset: 'nature'
  }
]
