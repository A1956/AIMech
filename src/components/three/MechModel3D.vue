<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EXPLODE_DIST, buildMechModel, getMechModelName } from '@/data/mechModels'
import { detectWebGL } from '@/utils/webgl'

/**
 * 机械结构 3D 查看器（程序化示意模型 + 爆炸图）。
 * - 拖拽旋转 / 滚轮缩放
 * - 「爆炸图」：全部零件错峰依次散开（还原时反向依次收回），展示结构组成
 * - 图例零件名可点击：单个零件独立拆解 / 复原
 */
const props = defineProps({
  mechId: { type: String, required: true },
})

const stageRef = ref(null)
const supported = ref(true)
const ready = ref(false)
const exploded = ref(false)
const partNames = ref([])
const partStates = ref([]) // 与 parts 对齐的散开程度 0..1，用于图例高亮

const modelName = computed(() => getMechModelName(props.mechId))

let renderer = null
let scene = null
let camera = null
let controls = null
let model = null
let contactShadow = null
let resizeObserver = null
let rafId = 0
let disposed = false
let spinActive = false

// 每个零件独立状态：state 0=装配，1=完全散开
const parts = [] // { mesh, base:[x,y,z], dir:[dx,dy,dz], state }

const reduced =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 程序化渐变环境贴图：提供金属/光泽反射，兼容软件渲染（无需 PMREM） */
const makeEnvTexture = () => {
  const w = 128
  const h = 64
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4
      const u = x / w
      const v = y / h
      let r = 0.35 + 0.5 * v
      let g = 0.38 + 0.48 * v
      let b = 0.42 + 0.45 * v
      const dTop = Math.hypot(u - 0.5, v - 0.85) * 2.2
      const bright = Math.max(0, 1 - dTop) * 1.6
      r += bright
      g += bright
      b += bright
      const band = Math.max(0, 1 - Math.abs(v - 0.55) * 6) * 0.9
      r += band
      g += band
      b += band
      data[i] = Math.min(255, r * 255)
      data[i + 1] = Math.min(255, g * 255)
      data[i + 2] = Math.min(255, b * 255)
      data[i + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.needsUpdate = true
  return tex
}

const clamp01 = (v) => Math.min(1, Math.max(0, v))
const easeOutCubic = (k) => 1 - Math.pow(1 - k, 3)

const renderFrame = () => {
  if (renderer && scene && camera) renderer.render(scene, camera)
}

const scheduleRender = () => {
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    renderFrame()
  })
}

const spin = () => {
  controls?.update()
  renderFrame()
}

const setSpin = (on) => {
  if (on && !spinActive) {
    spinActive = true
    const tick = () => {
      if (!spinActive || disposed) return
      spin()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  } else {
    spinActive = false
  }
}

const applyExplode = () => {
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i]
    const t = p.state
    p.mesh.position.set(
      p.base[0] + p.dir[0] * EXPLODE_DIST * t,
      p.base[1] + p.dir[1] * EXPLODE_DIST * t,
      p.base[2] + p.dir[2] * EXPLODE_DIST * t,
    )
  }
  partStates.value = parts.map((p) => p.state)
  renderFrame()
}

/** 同步「爆炸图」按钮状态：全部零件都散开才算 exploded */
const syncExplodedFlag = () => {
  exploded.value = parts.length > 0 && parts.every((p) => p.state > 0.5)
}

/** 全局散开/收回：所有零件错峰依次散开（还原时反向依次收回） */
const animateAll = (target) => {
  if (reduced) {
    for (const p of parts) p.state = target
    applyExplode()
    syncExplodedFlag()
    return
  }
  const startTime = performance.now()
  const stagger = 90 // 相邻零件错峰间隔 ms
  const dur = 460 // 单个零件过渡时长 ms
  const startStates = parts.map((p) => p.state)
  setSpin(true)
  const step = (now) => {
    if (disposed) return
    let done = true
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]
      const delay = target === 1 ? i * stagger : (parts.length - 1 - i) * stagger
      const k = clamp01((now - startTime - delay) / dur)
      p.state = startStates[i] + (target - startStates[i]) * easeOutCubic(k)
      if (k < 1) done = false
    }
    applyExplode()
    if (!done) {
      requestAnimationFrame(step)
    } else {
      for (const p of parts) p.state = target
      syncExplodedFlag()
      setSpin(false)
    }
  }
  requestAnimationFrame(step)
}

/** 单个零件独立散开/收回 */
const animatePart = (index, target) => {
  if (!parts[index]) return
  if (reduced) {
    parts[index].state = target
    applyExplode()
    syncExplodedFlag()
    return
  }
  const startTime = performance.now()
  const dur = 380
  const from = parts[index].state
  setSpin(true)
  const step = (now) => {
    if (disposed) return
    const k = clamp01((now - startTime) / dur)
    parts[index].state = from + (target - from) * easeOutCubic(k)
    applyExplode()
    if (k < 1) {
      requestAnimationFrame(step)
    } else {
      parts[index].state = target
      syncExplodedFlag()
      setSpin(false)
    }
  }
  requestAnimationFrame(step)
}

/** 爆炸图按钮：全部散开 / 全部收回 */
const setExploded = (value) => {
  exploded.value = Boolean(value)
  animateAll(exploded.value ? 1 : 0)
}

/** 点击图例：单个零件独立拆解 */
const togglePart = (index) => {
  const p = parts[index]
  if (!p) return
  animatePart(index, p.state > 0.5 ? 0 : 1)
}

/** 导出 PNG：把当前 3D 画面（含当前散开状态）转成图片并下载 */
const takeSnapshot = () => {
  if (!renderer) return
  renderFrame()
  try {
    const url = renderer.domElement.toDataURL('image/png')
    const a = document.createElement('a')
    a.href = url
    a.download = `${modelName.value || '机械结构'}-爆炸图.png`
    a.click()
  } catch {
    /* 导出失败时静默忽略 */
  }
}

const collectParts = (root) => {
  root.traverse((obj) => {
    if (obj.isMesh && obj.userData?.partName) {
      parts.push({
        mesh: obj,
        base: [...obj.userData.basePos],
        dir: [...obj.userData.explodeDir],
        state: 0,
      })
    }
  })
  partNames.value = parts.map((p) => p.mesh.userData.partName)
  partStates.value = parts.map(() => 0)
}

const frameModel = () => {
  const box = new THREE.Box3().setFromObject(model)
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())
  const radius = Math.max(size.x, size.y, size.z, 0.5) * 1.15
  const dir = new THREE.Vector3(0.5, 0.35, 0.8).normalize()
  const distance = (radius / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.15
  camera.position.copy(center).add(dir.clone().multiplyScalar(distance))
  camera.near = Math.max(0.01, distance / 100)
  camera.far = distance * 10
  camera.updateProjectionMatrix()
  controls.target.copy(center)
  controls.minDistance = distance * 0.5
  controls.maxDistance = distance * 2.5
  controls.update()

  // 假阴影放到模型底部，大小随模型包围盒缩放
  if (contactShadow) {
    contactShadow.position.set(center.x, center.y - radius - 0.02, center.z)
    contactShadow.scale.setScalar(radius * 1.4)
  }
}

const init = () => {
  const container = stageRef.value
  if (!container || disposed) return
  const width = container.clientWidth || 320
  const height = container.clientHeight || 240

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.setSize(width, height, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  renderer.domElement.style.touchAction = 'none'
  container.appendChild(renderer.domElement)

  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(45, width / height, 0.05, 60)

  // 环境反射 + 基础光照（PhongMaterial 在方向光下即有明显高光）
  scene.environment = makeEnvTexture()
  scene.add(new THREE.HemisphereLight(0xe8f4ff, 0x22333a, 0.9))
  const key = new THREE.DirectionalLight(0xffffff, 2.4)
  key.position.set(3, 4, 3)
  const fill = new THREE.DirectionalLight(0xbfd9e0, 0.8)
  fill.position.set(-2.5, 1, -2)
  const rim = new THREE.DirectionalLight(0x9fd7e0, 0.8)
  rim.position.set(-1, 2, -3)
  scene.add(key, fill, rim)

  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.1
  controls.enablePan = false
  controls.addEventListener('change', scheduleRender)

  // 假阴影：半透明深色圆，模拟接地投影（兼容软件渲染）
  contactShadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.2, 48),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false }),
  )
  contactShadow.rotation.x = -Math.PI / 2
  contactShadow.renderOrder = 1
  scene.add(contactShadow)

  model = buildMechModel(props.mechId)
  if (model) {
    scene.add(model)
    collectParts(model)
    frameModel()
  }

  ready.value = Boolean(model)
  renderFrame()

  resizeObserver = new ResizeObserver(() => {
    if (!renderer || !camera) return
    const w = container.clientWidth || width
    const h = container.clientHeight || height
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
    renderFrame()
  })
  resizeObserver.observe(container)
}

const dispose = () => {
  disposed = true
  setSpin(false)
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
  resizeObserver?.disconnect()
  resizeObserver = null
  controls?.removeEventListener('change', scheduleRender)
  controls?.dispose()
  controls = null
  if (model) {
    model.traverse((obj) => {
      if (!obj.isMesh) return
      obj.geometry?.dispose()
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      mats.forEach((m) => m?.dispose())
    })
    scene?.remove(model)
    model = null
  }
  if (renderer) {
    renderer.dispose()
    renderer.forceContextLoss?.()
    if (renderer.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement)
    renderer = null
  }
  if (contactShadow) {
    contactShadow.geometry?.dispose()
    contactShadow.material?.dispose()
    scene?.remove(contactShadow)
    contactShadow = null
  }
  scene = null
  camera = null
  parts.length = 0
  partStates.value = []
}

onMounted(() => {
  if (!detectWebGL()) {
    supported.value = false
    return
  }
  try {
    init()
  } catch {
    supported.value = false
  }
})

watch(
  () => props.mechId,
  () => {
    // 单例复用：切换 mechId 时重建模型
    if (!renderer || !scene) return
    if (model) {
      model.traverse((obj) => {
        if (!obj.isMesh) return
        obj.geometry?.dispose()
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
        mats.forEach((m) => m?.dispose())
      })
      scene.remove(model)
      model = null
    }
    parts.length = 0
    partStates.value = []
    exploded.value = false
    model = buildMechModel(props.mechId)
    if (model) {
      scene.add(model)
      collectParts(model)
      frameModel()
      renderFrame()
    }
  },
)

onBeforeUnmount(dispose)
</script>

<template>
  <div class="mech3d">
    <div ref="stageRef" class="mech3d-stage" role="img" :aria-label="`${modelName} 3D 模型`">
      <div v-if="!supported" class="mech3d-fallback">当前设备不支持 WebGL，已保留结构说明</div>
      <div v-else-if="!ready" class="mech3d-fallback">该结构暂无可视化模型</div>
      <div v-if="ready && supported" class="mech3d-toolbar">
        <button
          type="button"
          class="mech3d-btn"
          :aria-pressed="exploded"
          @click="setExploded(!exploded)"
        >
          {{ exploded ? '还原装配' : '爆炸图' }}
        </button>
        <button type="button" class="mech3d-btn" @click="takeSnapshot">导出 PNG</button>
      </div>
    </div>

    <div v-if="ready && partNames.length" class="mech3d-legend">
      <span class="mech3d-legend-title">零件</span>
      <button
        v-for="(name, i) in partNames"
        :key="name"
        type="button"
        class="mech3d-chip"
        :class="{ 'is-active': partStates[i] > 0.5 }"
        :aria-pressed="partStates[i] > 0.5"
        @click="togglePart(i)"
      >
        {{ name }}
      </button>
    </div>

    <p class="mech3d-hint">拖拽旋转 · 滚轮缩放 · 点「爆炸图」整体拆解，或点零件名单独拆解</p>
  </div>
</template>

<style scoped>
.mech3d {
  margin-top: 0.75rem;
  border: 1px solid rgba(31, 169, 122, 0.3);
  border-radius: 0.85rem;
  background: rgba(10, 26, 32, 0.5);
  padding: 0.5rem;
}

.mech3d-stage {
  position: relative;
  width: 100%;
  height: 230px;
  overflow: hidden;
  border-radius: 0.6rem;
  background:
    radial-gradient(circle at 32% 22%, rgba(74, 163, 192, 0.25), transparent 55%),
    linear-gradient(160deg, #0b1a22 0%, #10262e 55%, #0a161c 100%);
}

.mech3d-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  text-align: center;
  font-size: 13px;
  color: rgba(232, 245, 242, 0.7);
}

.mech3d-toolbar {
  position: absolute;
  left: 0.6rem;
  bottom: 0.6rem;
  display: flex;
  gap: 0.35rem;
}

.mech3d-btn {
  padding: 0.34rem 0.72rem;
  border-radius: 999px;
  border: 1px solid rgba(232, 245, 242, 0.24);
  background: rgba(9, 24, 30, 0.72);
  color: #dcebe8;
  font-size: 12px;
  line-height: 1.2;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.2s ease, background 0.2s ease, color 0.2s ease;
}

.mech3d-btn:hover,
.mech3d-btn:focus-visible {
  border-color: rgba(123, 224, 173, 0.85);
  outline: none;
}

.mech3d-btn[aria-pressed='true'] {
  border-color: #d08b2c;
  background: rgba(94, 62, 18, 0.78);
  color: #ffe9c2;
}

.mech3d-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
  margin-top: 0.5rem;
}

.mech3d-legend-title {
  font-size: 11px;
  color: var(--bio-mist, #625b71);
  margin-right: 0.1rem;
}

.mech3d-chip {
  font-size: 11px;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  border: 1px solid rgba(31, 169, 122, 0.3);
  color: rgba(31, 169, 122, 0.95);
  background: rgba(31, 169, 122, 0.1);
  font-family: inherit;
  cursor: pointer;
  transition: all 0.3s ease;
}

.mech3d-chip:hover {
  border-color: rgba(31, 169, 122, 0.7);
  background: rgba(31, 169, 122, 0.2);
}

.mech3d-chip.is-active {
  border-color: rgba(208, 139, 44, 0.6);
  color: #ffe9c2;
  background: rgba(208, 139, 44, 0.16);
}

.mech3d-hint {
  margin: 0.4rem 0 0;
  font-size: 11px;
  color: var(--bio-mist, #625b71);
}
</style>
