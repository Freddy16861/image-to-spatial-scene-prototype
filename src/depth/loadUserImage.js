export function loadUserImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(jpe?g|png|webp)$/i.test(file.type)) {
      reject(new Error('只支持 JPG、PNG、WEBP 图片'))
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
      reject(new Error('这张图片无法读取，可能已损坏'))
    }
    image.src = objectUrl
  })
}
