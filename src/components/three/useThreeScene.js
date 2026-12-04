import { ref } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import gsap from 'gsap'

const SKIN_OFFSET = 0.26

/**
 * 原生 Three.js 场景封装：渲染器 / 相机 / 控制器 / 光照 / 按需渲染 / 销毁。
 * 只在组件调用 init() 后创建 WebGL 上下文，便于移动端按需加载。
 */
export const createThreeScene = ({
  getContainer,
  modelUrl,
  hotspots = [],
  tier = 'high',
  autoRotate: autoRotateDefault = false,
  onReady,
  onError,
  onProgress,
}) => {
  const ready = ref(false)
  const failed = ref(false)
  const progress = ref(0)
  const projected = ref([])
  const autoRotate = ref(false)
  const clipped = ref(false)
  const exploded = ref(false)

  const isMobile = tier === 'mobile'
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  let renderer = null
  let scene = null
  let camera = null
  let controls = null
  let model = null
  let clipPlane = null
  let resizeObserver = null
  let rafId = 0
  let disposed = false
  let spinActive = false
  let explodeTween = null
  let cameraTween = null
  const explodeState = { value: 0 }
  const skinMeshes = []
  const dracoLoader = new DRACOLoader().setDecoderPath('/draco/')
  const tmpVector = new THREE.Vector3()

  const renderFrame = () => {
    if (!renderer || !scene || !camera) return
    syncHotspots()
    renderer.render(scene, camera)
  }

  const scheduleRender = () => {
    if (rafId) return
    rafId = requestAnimationFrame(() => {
      rafId = 0
      renderFrame()
    })
  }

  const syncHotspots = () => {
    if (!camera) return
    const offsetY = SKIN_OFFSET * explodeState.value
    projected.value = hotspots.map((spot) => {
      const attach = spot.attach || 'core'
      const y = spot.position[1] + (attach === 'top' ? offsetY : attach === 'bottom' ? -offsetY : 0)
      tmpVector.set(spot.position[0], y, spot.position[2]).project(camera)
      const inFront = tmpVector.z > -1 && tmpVector.z < 1
      return {
        id: spot.id,
        label: spot.label,
        x: (tmpVector.x * 0.5 + 0.5) * 100,
        y: (-tmpVector.y * 0.5 + 0.5) * 100,
        visible:
          inFront &&
          tmpVector.x > -1.05 &&
          tmpVector.x < 1.05 &&
          tmpVector.y > -1.05 &&
          tmpVector.y < 1.05,
      }
    })
  }

  const spin = () => {
    controls?.update()
    renderFrame()
  }

  const setAutoRotate = (value) => {
    const next = Boolean(value) && !reduced
    autoRotate.value = next
    if (controls) controls.autoRotate = next
    if (next && !spinActive) {
      gsap.ticker.add(spin)
      spinActive = true
    } else if (!next && spinActive) {
      gsap.ticker.remove(spin)
      spinActive = false
      scheduleRender()
    }
  }

  const computeFraming = () => {
    const box = new THREE.Box3().setFromObject(model)
    const center = box.getCenter(new THREE.Vector3())
    // 略低的 3/4 视角，能同时看到板面与夹层厚度
    const dir = new THREE.Vector3(0.6, 0.33, 0.72).normalize()
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize()
    const up = new THREE.Vector3().crossVectors(dir, right).normalize()
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const tanH = tanV * Math.max(camera.aspect, 0.2)
    // 用包围盒 8 个角点精确求取相机距离，避免斜视时板件被裁切或显得过小
    let distance = 0
    const corner = new THREE.Vector3()
    for (let ix = 0; ix < 2; ix += 1) {
      for (let iy = 0; iy < 2; iy += 1) {
        for (let iz = 0; iz < 2; iz += 1) {
          corner.set(
            ix ? box.max.x : box.min.x,
            iy ? box.max.y : box.min.y,
            iz ? box.max.z : box.min.z,
          )
          corner.sub(center)
          const depth = corner.dot(dir)
          distance = Math.max(
            distance,
            depth + Math.abs(corner.dot(right)) / tanH,
            depth + Math.abs(corner.dot(up)) / tanV,
          )
        }
      }
    }
    distance *= 1.08
    const position = center.clone().add(dir.clone().multiplyScalar(distance))
    return { center, distance, position }
  }

  const applyFraming = () => {
    if (!model) return
    const { center, distance, position } = computeFraming()
    controls.target.copy(center)
    camera.position.copy(position)
    camera.near = Math.max(0.01, distance / 100)
    camera.far = distance * 12
    camera.updateProjectionMatrix()
    controls.minDistance = distance * 0.5
    controls.maxDistance = distance * 2.2
    controls.update()
  }

  const resetView = () => {
    if (!model || !camera) return
    const { center, position } = computeFraming()
    cameraTween?.kill()
    const wasAutoRotate = autoRotate.value
    setAutoRotate(false)
    controls.enabled = false
    cameraTween = gsap
      .timeline({
        onUpdate: () => {
          controls.update()
          renderFrame()
        },
        onComplete: () => {
          controls.enabled = true
          if (wasAutoRotate) setAutoRotate(true)
        },
      })
      .to(camera.position, { x: position.x, y: position.y, z: position.z, duration: 0.55, ease: 'power2.out' }, 0)
      .to(controls.target, { x: center.x, y: center.y, z: center.z, duration: 0.55, ease: 'power2.out' }, 0)
  }

  const setClipped = (value) => {
    clipped.value = Boolean(value)
    if (!model) return
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
      materials.forEach((material) => {
        material.clippingPlanes = clipped.value ? [clipPlane] : null
        material.needsUpdate = true
      })
    })
    scheduleRender()
  }

  const setExploded = (value) => {
    exploded.value = Boolean(value)
    if (!skinMeshes.length) return
    explodeTween?.kill()
    explodeTween = gsap.to(explodeState, {
      value: exploded.value ? 1 : 0,
      duration: 0.55,
      ease: 'power2.out',
      onUpdate: () => {
        skinMeshes.forEach(({ mesh, baseY, direction }) => {
          mesh.position.y = baseY + direction * SKIN_OFFSET * explodeState.value
        })
        renderFrame()
      },
    })
  }

  // 上蒙皮默认半透明：俯视时否则蜂窝芯会被完全遮住，画面只剩两块金属板
  const makeTopSkinTranslucent = (mesh) => {
    const source = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const next = source.map((material) => {
      if (!material) return material
      const clone = material.clone()
      clone.transparent = true
      clone.opacity = 0.34
      clone.roughness = 0.65
      clone.metalness = 0.25
      clone.depthWrite = false
      clone.side = THREE.DoubleSide
      clone.needsUpdate = true
      return clone
    })
    mesh.material = Array.isArray(mesh.material) ? next : next[0]
  }

  const frameModel = () => {
    model.traverse((obj) => {
      if (!obj.isMesh) return
      obj.frustumCulled = true
      if (/top/i.test(obj.name)) makeTopSkinTranslucent(obj)
      if (/skin/i.test(obj.name)) {
        skinMeshes.push({
          mesh: obj,
          baseY: obj.position.y,
          direction: /top/i.test(obj.name) ? 1 : -1,
        })
      }
    })
    applyFraming()
  }

  const loadModel = () => {
    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    loader.load(
      modelUrl,
      (gltf) => {
        if (disposed) return
        model = gltf.scene
        scene.add(model)
        frameModel()
        ready.value = true
        progress.value = 100
        onProgress?.(100)
        onReady?.()
        setAutoRotate(autoRotateDefault)
        renderFrame()
      },
      (event) => {
        if (!event.total) return
        progress.value = Math.round((event.loaded / event.total) * 100)
        onProgress?.(progress.value)
      },
      (error) => {
        if (disposed) return
        failed.value = true
        onError?.(error)
      },
    )
  }

  const init = () => {
    const container = getContainer()
    if (!container || disposed) return
    const width = container.clientWidth || 640
    const height = container.clientHeight || 320

    renderer = new THREE.WebGLRenderer({
      antialias: tier === 'high',
      alpha: true,
      powerPreference: 'high-performance',
    })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2))
    // 不写内联宽高：canvas 由 CSS 撑满容器，避免其固有尺寸参与父级 min-content 计算导致容器被无限撑宽
    renderer.setSize(width, height, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.localClippingEnabled = true
    renderer.domElement.className = 'three-canvas'
    renderer.domElement.style.display = 'block'
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.touchAction = 'none'
    container.appendChild(renderer.domElement)

    scene = new THREE.Scene()
    camera = new THREE.PerspectiveCamera(isMobile ? 55 : 45, width / height, 0.05, 60)
    camera.position.set(1.8, 1.2, 2)

    controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enablePan = !isMobile
    controls.autoRotateSpeed = 0.9
    controls.minPolarAngle = 0.15
    controls.maxPolarAngle = Math.PI - 0.15
    controls.addEventListener('change', scheduleRender)

    scene.add(new THREE.HemisphereLight(0xdfefff, 0x26343a, 1.5))
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.6)
    keyLight.position.set(2.5, 3.5, 2)
    const fillLight = new THREE.DirectionalLight(0x9fd7e0, 0.9)
    fillLight.position.set(-2.5, 1.5, -2)
    scene.add(keyLight, fillLight)

    clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.08)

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

    loadModel()
  }

  const dispose = () => {
    disposed = true
    if (rafId) cancelAnimationFrame(rafId)
    rafId = 0
    if (spinActive) {
      gsap.ticker.remove(spin)
      spinActive = false
    }
    explodeTween?.kill()
    cameraTween?.kill()
    resizeObserver?.disconnect()
    resizeObserver = null
    controls?.removeEventListener('change', scheduleRender)
    controls?.dispose()
    controls = null

    if (model) {
      model.traverse((obj) => {
        if (!obj.isMesh) return
        obj.geometry?.dispose()
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
        materials.forEach((material) => {
          if (!material) return
          Object.values(material).forEach((value) => {
            if (value && value.isTexture) value.dispose()
          })
          material.dispose()
        })
      })
      scene?.remove(model)
      model = null
    }

    dracoLoader.dispose()
    if (renderer) {
      renderer.dispose()
      renderer.forceContextLoss?.()
      if (renderer.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement)
      renderer = null
    }
    scene = null
    camera = null
    ready.value = false
  }

  return {
    init,
    dispose,
    resetView,
    setAutoRotate,
    setClipped,
    setExploded,
    ready,
    failed,
    progress,
    projected,
    autoRotate,
    clipped,
    exploded,
  }
}
