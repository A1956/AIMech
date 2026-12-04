<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import * as THREE from 'three'
import { detectWebGL, getDeviceTier } from '@/utils/webgl'

/**
 * 首页 3D 微场景：程序化蜂窝薄片（7 个六棱柱），无需模型资产。
 * 仅在桌面端由父组件异步挂载；可见时才逐帧渲染，离开视口或减少动效时停帧。
 */

const stageRef = ref(null)
const supported = ref(true)
const tier = getDeviceTier()
const reduced =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

let renderer = null
let scene = null
let camera = null
let group = null
let resizeObserver = null
let observer = null
let rafId = 0
let visible = true
let disposed = false
const geometries = new Set()
const materials = new Set()

const renderFrame = () => {
  if (renderer && scene && camera) renderer.render(scene, camera)
}

const buildPanel = () => {
  const geometry = new THREE.CylinderGeometry(0.5, 0.5, 0.16, 6)
  const edgeGeometry = new THREE.EdgesGeometry(geometry)
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x8edde3,
    transparent: true,
    opacity: 0.32,
  })
  geometries.add(geometry)
  geometries.add(edgeGeometry)
  materials.add(edgeMaterial)

  const palette = [0x1fa97a, 0xd08b2c, 0x5ec8d0]
  const centers = [[0, 0]]
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i
    centers.push([Math.cos(angle) * 0.9, Math.sin(angle) * 0.9])
  }

  group = new THREE.Group()
  centers.forEach(([x, z], index) => {
    const color = palette[index % palette.length]
    const material = new THREE.MeshStandardMaterial({
      color,
      metalness: 0.35,
      roughness: 0.45,
      flatShading: true,
    })
    materials.add(material)
    const mesh = new THREE.Mesh(geometry, material)
    const lift = index % 2 ? 0.03 : 0
    mesh.position.set(x, lift, z)
    group.add(mesh)

    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial)
    edges.position.copy(mesh.position)
    group.add(edges)
  })

  group.rotation.set(0.42, 0.6, 0)
}

const start = () => {
  if (rafId || disposed || reduced) return
  const tick = () => {
    if (!visible || disposed) {
      rafId = 0
      return
    }
    if (group) group.rotation.y += 0.004
    renderFrame()
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

const stop = () => {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
}

const init = () => {
  const container = stageRef.value
  if (!container) return
  const width = container.clientWidth || 320
  const height = container.clientHeight || 160

  renderer = new THREE.WebGLRenderer({
    antialias: tier === 'high',
    alpha: true,
    powerPreference: tier === 'high' ? 'high-performance' : 'default',
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tier === 'low' ? 1.5 : 2))
  renderer.setSize(width, height, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  container.appendChild(renderer.domElement)

  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 50)
  camera.position.set(3.4, 3, 4.4)
  camera.lookAt(0, 0, 0)

  scene.add(new THREE.HemisphereLight(0xdfefff, 0x1a2b33, 1.4))
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.2)
  keyLight.position.set(3, 4, 2)
  const fillLight = new THREE.DirectionalLight(0x9fd7e0, 0.8)
  fillLight.position.set(-3, 1.5, -2)
  scene.add(keyLight, fillLight)

  buildPanel()
  scene.add(group)

  resizeObserver = new ResizeObserver(() => {
    if (!renderer || !camera) return
    const nextWidth = container.clientWidth || width
    const nextHeight = container.clientHeight || height
    camera.aspect = nextWidth / nextHeight
    camera.updateProjectionMatrix()
    renderer.setSize(nextWidth, nextHeight, false)
    renderFrame()
  })
  resizeObserver.observe(container)

  observer = new IntersectionObserver(
    (entries) => {
      visible = entries.some((entry) => entry.isIntersecting)
      if (visible) start()
      else {
        stop()
        renderFrame()
      }
    },
    { threshold: 0.05 },
  )
  observer.observe(container)

  renderFrame()
  start()
}

const dispose = () => {
  disposed = true
  stop()
  observer?.disconnect()
  observer = null
  resizeObserver?.disconnect()
  resizeObserver = null
  geometries.forEach((geometry) => geometry.dispose())
  geometries.clear()
  materials.forEach((material) => material.dispose())
  materials.clear()
  if (renderer) {
    renderer.dispose()
    renderer.forceContextLoss?.()
    if (renderer.domElement?.parentNode) {
      renderer.domElement.parentNode.removeChild(renderer.domElement)
    }
    renderer = null
  }
  scene = null
  camera = null
  group = null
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

onBeforeUnmount(dispose)
</script>

<template>
  <div class="hero-micro-scene">
    <div ref="stageRef" class="hero-micro-stage" aria-hidden="true" />
    <div v-if="!supported" class="hero-micro-fallback" />
    <p class="sr-only">蜂巢拓扑三维微场景（装饰性动画，不承载信息）</p>
  </div>
</template>

<style scoped>
.hero-micro-scene {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: inherit;
}

.hero-micro-stage {
  width: 100%;
  height: 100%;
  background:
    radial-gradient(circle at 30% 20%, rgba(14, 124, 134, 0.22), transparent 55%),
    linear-gradient(160deg, #0b1a22 0%, #10262e 55%, #0a161c 100%);
}

.hero-micro-fallback {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 30% 20%, rgba(14, 124, 134, 0.24), transparent 55%),
    linear-gradient(160deg, #0b1a22 0%, #10262e 55%, #0a161c 100%);
}
</style>
