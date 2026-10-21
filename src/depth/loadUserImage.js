export function loadUserImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(jpe?g|png|webp)$/i.test(file.type)) {
      reject(new Error('Only JPG, JPEG, PNG, and WEBP images are supported.'))
      return
    }

    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve({
        image,
        label: file.name,
        id: 'uploaded-image',
        width: image.naturalWidth,
        height: image.naturalHeight,
        depthPreset: 'uploaded'
      })
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('The selected image could not be loaded.'))
    }
    image.src = objectUrl
  })
}
