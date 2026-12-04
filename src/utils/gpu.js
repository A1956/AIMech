/**
 * 阶段五能力检测：WebGPU 仅做非阻断探测，用于实验入口与调试信息。
 * 不切换渲染后端、不影响 WebGL 主链路。所有异常都静默降级为 false。
 */
import { detectWebGL, getDeviceTier } from './webgl'

export { detectWebGL, getDeviceTier }

let webgpuPromise = null

/** 探测 WebGPU 适配器是否可用；结果缓存，重复调用不重复申请 */
export const detectWebGPU = () => {
  if (typeof navigator === 'undefined' || !navigator.gpu?.requestAdapter) {
    return Promise.resolve(false)
  }
  if (!webgpuPromise) {
    webgpuPromise = (async () => {
      try {
        const adapter = await navigator.gpu.requestAdapter()
        return Boolean(adapter)
      } catch {
        return false
      }
    })()
  }
  return webgpuPromise
}

/** 汇总 WebGL / WebGPU / 设备等级，供实验入口使用 */
export const getGpuHints = async () => ({
  webgl: detectWebGL(),
  webgpu: await detectWebGPU(),
  tier: getDeviceTier(),
})
