import { t } from '../i18n/index.js'

export function loadUserImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(jpe?g|png|webp)$/i.test(file.type)) {
      reject(new Error(t('err.imageType')))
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
      reject(new Error(t('err.imageCorrupt')))
    }
    image.src = objectUrl
  })
}
