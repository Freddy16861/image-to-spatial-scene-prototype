export function loadImageSample(sample) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      resolve({
        image,
        label: sample.label,
        id: sample.id,
        width: image.naturalWidth || image.width,
        height: image.naturalHeight || image.height,
        depthPreset: sample.depthPreset
      })
    }
    image.onerror = () => reject(new Error(`Failed to load sample image: ${sample.imageUrl}`))
    image.src = sample.imageUrl
  })
}
