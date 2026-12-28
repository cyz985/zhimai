/** 超过这个体积、或任一边超过这个像素才压缩；手机拍照常见 3–8MB，小图不动 */
const COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024
const COMPRESS_THRESHOLD_EDGE = 1600
/** 等比缩到长边不超过这个值 */
const TARGET_LONG_EDGE = 1600
const JPEG_QUALITY = 0.82

/**
 * 上传前的图片预处理：手机拍的大图等比缩到长边 1600、导出 jpeg 0.82，
 * 压缩结果同时用于识别和预览；不需要压缩（或解码失败）时原样返回原文件。
 */
export async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file

  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()

    const longEdge = Math.max(image.naturalWidth, image.naturalHeight)
    if (file.size <= COMPRESS_THRESHOLD_BYTES && longEdge <= COMPRESS_THRESHOLD_EDGE) return file

    const scale = Math.min(1, TARGET_LONG_EDGE / longEdge)
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return file
    context.drawImage(image, 0, 0, width, height)

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', JPEG_QUALITY)
    })
    if (!blob) return file
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' })
  } catch {
    // 解码失败就按原图继续，让后面的读取与识别流程给出提示
    return file
  } finally {
    URL.revokeObjectURL(url)
  }
}
