/**
 * WebGL 能力探测与设备分级，供 3D 查看器按能力降级。
 * 该模块不依赖 three，可被首屏代码安全引用。
 */

export const detectWebGL = () => {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
    if (!gl) return false
    const lose = gl.getExtension('WEBGL_lose_context')
    lose?.loseContext()
    return true
  } catch {
    return false
  }
}

/** 'mobile' | 'low'（桌面核显/低配） | 'high'（桌面独显/高配） */
export const getDeviceTier = () => {
  if (typeof window === 'undefined') return 'low'
  const ua = navigator.userAgent || ''
  const mobile =
    /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua) ||
    window.matchMedia('(max-width: 767px)').matches
  if (mobile) return 'mobile'
  const cores = Number(navigator.hardwareConcurrency || 8)
  const memory = Number(navigator.deviceMemory || 8)
  return cores <= 4 || memory <= 4 ? 'low' : 'high'
}
