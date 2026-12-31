<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { detectWebGL, getDeviceTier } from '@/utils/webgl'
import { PLANET_DOMAINS, PLANET_MAIN_COUNT, PLANET_GROUPS, PLANET_CORE, PLANET_ORBITS } from '@/data/planetNodes'

/**
 * 知识星球 3D 场景：深色发光球体 + 球面粒子 + 经纬网格 + 知识节点网络。
 * 通过 OrbitControls 提供自转、拖拽惯性、滚轮缩放；DOM 投影实现标签避让与悬停点击。
 * 交互通过事件向父组件暴露选中节点，视觉与内容解耦。
 */
const emit = defineEmits(['select', 'clear', 'enter-core'])

const stageRef = ref(null)
const supported = ref(true)
const reduced = ref(false)

const tier = getDeviceTier()

// —— 场景对象 ——
let renderer = null
let scene = null
let camera = null
let controls = null
let rafId = 0
let resizeObserver = null
let disposed = false
let clock = null
let coreSprite = null
let haloSprite = null

const disposables = [] // geometry / material / texture 统一释放
const track = (o) => { disposables.push(o); return o }

// —— 节点 ——
const R = 1
const nodes = [] // { id, label, kind, domainId, group, color, summary, points, position }
const segmentsByNode = new Map() // id -> [ [a,b], ... ] 用于悬停高亮连线
const planets = [] // { id, label, color, group, mesh, speed, tilt }
const planetEls = new Map() // id -> HTMLElement
const coreIdleColor = new THREE.Color('#5ac8ff')
const coreHoverColor = new THREE.Color(PLANET_CORE.color)

// —— DOM 标签层 ——
const labelsLayer = ref(null)
const labelEls = new Map() // id -> HTMLElement
let highlightSprite = null
let highlightLines = null

// —— 交互状态 ——
const pointerNdc = new THREE.Vector2(2, 2)
const pointerScreen = { x: 0, y: 0 }
let hasPointer = false
let hoveredId = null
let selectedId = null
let isCoreHovered = false

// —— 内核长按 3 秒进入助教（与双击共用 80px 热区与同一 enter-core 出口） ——
const CORE_HIT_RADIUS = 80
const HOLD_DURATION_MS = 3000
const HOLD_MOVE_TOLERANCE = 10
const RING_RADIUS = 64
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2))
const coreHoldColor = new THREE.Color('#ffe08a')
const tmpCoreColor = new THREE.Color()

const holdActive = ref(false)
const holdProgress = ref(0)
const holdRemainSeconds = computed(() => Math.max(0, 3 * (1 - holdProgress.value)).toFixed(1))
const ringDashOffset = computed(() => (RING_CIRCUMFERENCE * (1 - holdProgress.value)).toFixed(2))

let holdTimer = 0
let holdProgressInterval = 0
let holdStartAt = 0
let holdStartX = 0
let holdStartY = 0
let holdPointerId = null
let holdTriggered = false
let holdMoved = false
let hadSelectionOnCoreDown = false
let holdVisual = 0 // 金色光晕增强插值系数（0..1），松手/取消后平滑回落

// —— 工具 ——
const mulberry32 = (seed) => () => {
  let t = (seed += 0x6d2b79f5)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const fibSphere = (i, n) => {
  const phi = Math.acos(1 - (2 * (i + 0.5)) / n)
  const theta = Math.PI * (1 + Math.sqrt(5)) * i
  return new THREE.Vector3(
    Math.sin(phi) * Math.cos(theta),
    Math.cos(phi),
    Math.sin(phi) * Math.sin(theta),
  ).normalize()
}

const makeRadialTexture = (inner, outer, size = 256) => {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  g.addColorStop(0, inner)
  g.addColorStop(0.4, inner)
  g.addColorStop(1, outer)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
  const tex = track(new THREE.CanvasTexture(canvas))
  tex.needsUpdate = true
  return tex
}

const hexToRgba = (hex, a) => {
  const c = new THREE.Color(hex)
  return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`
}

const makeSprite = (map, scale, color = 0xffffff, opacity = 1) => {
  const mat = track(
    new THREE.SpriteMaterial({
      map,
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  const s = new THREE.Sprite(mat)
  s.scale.setScalar(scale)
  return s
}

// —— 构建节点 ——
const buildNodes = () => {
  const rand = mulberry32(20261218)
  PLANET_DOMAINS.forEach((domain, i) => {
    const dir = fibSphere(i, PLANET_MAIN_COUNT)
    const main = {
      id: `main-${domain.id}`,
      label: domain.label,
      kind: 'main',
      domainId: domain.id,
      group: domain.group,
      color: PLANET_GROUPS[domain.group]?.color || '#7fe7ff',
      summary: domain.summary,
      points: domain.points,
      position: dir.clone().multiplyScalar(R),
      subs: domain.subs,
    }
    nodes.push(main)
    segmentsByNode.set(main.id, [])

    domain.subs.forEach((label, j) => {
      // 围绕主节点在球面局部邻域随机分布，形成聚簇
      const tangent = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize()
      const bitangent = new THREE.Vector3().crossVectors(dir, tangent).normalize()
      const ang = (j / domain.subs.length) * Math.PI * 2 + rand() * 1.2
      const spread = 0.28 + rand() * 0.32
      const offset = tangent.clone().multiplyScalar(Math.cos(ang) * spread).add(bitangent.clone().multiplyScalar(Math.sin(ang) * spread))
      const pos = dir.clone().add(offset).normalize().multiplyScalar(R)
      const sub = {
        id: `sub-${domain.id}-${j}`,
        label,
        kind: 'sub',
        domainId: domain.id,
        group: domain.group,
        color: PLANET_GROUPS[domain.group]?.color || '#7fe7ff',
        summary: domain.summary,
        points: domain.points,
        position: pos,
      }
      nodes.push(sub)
      const seg = [main.position, sub.position]
      segmentsByNode.set(sub.id, [seg])
      segmentsByNode.get(main.id).push(seg)
    })
  })

  // 主节点环连线（相邻两两连接，形成网络骨架）
  for (let i = 0; i < PLANET_MAIN_COUNT; i += 1) {
    const a = nodes.find((n) => n.id === `main-${PLANET_DOMAINS[i].id}`)
    const b = nodes.find((n) => n.id === `main-${PLANET_DOMAINS[(i + 1) % PLANET_MAIN_COUNT].id}`)
    const seg = [a.position, b.position]
    segmentsByNode.get(a.id).push(seg)
    segmentsByNode.get(b.id).push(seg)
  }
}

const buildWireframe = () => {
  const seg = tier === 'high' ? 48 : 32
  const ring = tier === 'high' ? 24 : 18
  const geo = track(new THREE.SphereGeometry(R * 1.001, seg, ring))
  const wire = track(new THREE.WireframeGeometry(geo))
  const mat = track(
    new THREE.LineBasicMaterial({ color: 0x2f86a6, transparent: true, opacity: 0.16, depthWrite: false }),
  )
  return new THREE.LineSegments(wire, mat)
}

const buildParticles = () => {
  const count = tier === 'high' ? 900 : tier === 'low' ? 500 : 320
  const rand = mulberry32(42)
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i += 1) {
    const d = fibSphere(i, count).multiplyScalar(R * (0.98 + rand() * 0.04))
    positions[i * 3] = d.x
    positions[i * 3 + 1] = d.y
    positions[i * 3 + 2] = d.z
  }
  const geo = track(new THREE.BufferGeometry())
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const mat = track(
    new THREE.PointsMaterial({
      color: 0x9fe8ff,
      size: 0.012,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  return new THREE.Points(geo, mat)
}

const buildAmbientParticles = () => {
  const count = tier === 'high' ? 220 : 120
  const rand = mulberry32(7)
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i += 1) {
    const d = fibSphere(i, count).multiplyScalar(R * (1.4 + rand() * 0.9))
    positions[i * 3] = d.x
    positions[i * 3 + 1] = d.y
    positions[i * 3 + 2] = d.z
  }
  const geo = track(new THREE.BufferGeometry())
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const mat = track(
    new THREE.PointsMaterial({
      color: 0x3f8fb0,
      size: 0.016,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  return new THREE.Points(geo, mat)
}

const buildMainNodes = () => {
  const mains = nodes.filter((n) => n.kind === 'main')
  const geo = track(new THREE.SphereGeometry(0.05, 20, 20))
  const mat = track(new THREE.MeshBasicMaterial({ color: 0xffffff }))
  const mesh = new THREE.InstancedMesh(geo, mat, mains.length)
  const matrix = new THREE.Matrix4()
  mains.forEach((n, i) => {
    matrix.makeTranslation(n.position.x, n.position.y, n.position.z)
    mesh.setMatrixAt(i, matrix)
    mesh.setColorAt(i, new THREE.Color(n.color))
  })
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  return mesh
}

const buildSubNodes = () => {
  const byGroup = new Map()
  nodes.filter((n) => n.kind === 'sub').forEach((n) => {
    if (!byGroup.has(n.group)) byGroup.set(n.group, [])
    byGroup.get(n.group).push(n)
  })
  return Array.from(byGroup.entries()).map(([group, list]) => {
    const positions = new Float32Array(list.length * 3)
    list.forEach((n, i) => {
      positions[i * 3] = n.position.x
      positions[i * 3 + 1] = n.position.y
      positions[i * 3 + 2] = n.position.z
    })
    const geo = track(new THREE.BufferGeometry())
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const mat = track(
      new THREE.PointsMaterial({
        color: new THREE.Color(PLANET_GROUPS[group]?.color || '#d6f5ff'),
        size: 0.022,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    )
    return new THREE.Points(geo, mat)
  })
}

const buildConnections = () => {
  const pairs = []
  segmentsByNode.forEach((segs, id) => {
    if (!id.startsWith('main-')) return // 主节点视角去重
    segs.forEach((seg) => pairs.push(seg))
  })
  return buildLineSegments(pairs, 0x35c4e8, 0.22)
}

const buildLineSegments = (pairs, color, opacity) => {
  const positions = new Float32Array(pairs.length * 6)
  pairs.forEach(([a, b], i) => {
    positions[i * 6] = a.x
    positions[i * 6 + 1] = a.y
    positions[i * 6 + 2] = a.z
    positions[i * 6 + 3] = b.x
    positions[i * 6 + 4] = b.y
    positions[i * 6 + 5] = b.z
  })
  const geo = track(new THREE.BufferGeometry())
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const mat = track(
    new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  return new THREE.LineSegments(geo, mat)
}

const setHighlightLines = (nodeId) => {
  if (highlightLines) {
    scene.remove(highlightLines)
    highlightLines.geometry.dispose()
    highlightLines.material.dispose()
    highlightLines = null
  }
  if (!nodeId) return
  const segs = segmentsByNode.get(nodeId) || []
  if (!segs.length) return
  highlightLines = buildLineSegments(segs, 0x8ff4ff, 0.75)
  scene.add(highlightLines)
}

// —— 标签层 ——
const createLabels = () => {
  if (!labelsLayer.value) return
  nodes.forEach((n) => {
    const el = document.createElement('div')
    el.className = `pg-label pg-label--${n.kind}`
    const dot = document.createElement('span')
    dot.className = 'pg-label__dot'
    dot.style.background = n.color
    dot.style.boxShadow = `0 0 8px ${n.color}`
    const text = document.createElement('span')
    text.className = 'pg-label__text'
    text.textContent = n.label
    el.appendChild(dot)
    el.appendChild(text)
    el.style.display = 'none'
    labelsLayer.value.appendChild(el)
    labelEls.set(n.id, el)
  })
}

const buildPlanets = () => {
  PLANET_ORBITS.forEach((p) => {
    const group = new THREE.Group()
    group.rotation.x = p.tilt
    group.position.y = p.y

    const geo = track(new THREE.SphereGeometry(p.size, 24, 24))
    const mat = track(new THREE.MeshBasicMaterial({ color: new THREE.Color(p.color) }))
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.set(p.radius, 0, 0)
    group.add(mesh)

    const glow = makeSprite(
      makeRadialTexture(hexToRgba(p.color, 0.85), hexToRgba(p.color, 0)),
      p.size * 3.4,
      new THREE.Color(p.color),
      0.7,
    )
    glow.position.set(p.radius, 0, 0)
    group.add(glow)

    if (p.ring) {
      const ringGeo = track(new THREE.TorusGeometry(p.size * 1.7, p.size * 0.26, 8, 48))
      const ringMat = track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(p.color),
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
        }),
      )
      const ring = new THREE.Mesh(ringGeo, ringMat)
      ring.position.set(p.radius, 0, 0)
      ring.rotation.x = Math.PI / 2.3
      group.add(ring)
    }

    scene.add(group)
    planets.push({ ...p, group, mesh })

    if (labelsLayer.value) {
      const el = document.createElement('div')
      el.className = 'pg-label pg-label--planet'
      const dot = document.createElement('span')
      dot.className = 'pg-label__dot'
      dot.style.background = p.color
      dot.style.boxShadow = `0 0 8px ${p.color}`
      const text = document.createElement('span')
      text.className = 'pg-label__text'
      text.textContent = p.label
      el.appendChild(dot)
      el.appendChild(text)
      el.style.display = 'none'
      labelsLayer.value.appendChild(el)
      planetEls.set(p.id, el)
    }
  })
}

const projectNode = (n) => {
  const v = n.position.clone().project(camera)
  const w = stageRef.value.clientWidth
  const h = stageRef.value.clientHeight
  return {
    x: (v.x * 0.5 + 0.5) * w,
    y: (-v.y * 0.5 + 0.5) * h,
    ndc: v,
    front: v.z < 1,
  }
}

const updateLabels = () => {
  if (!labelsLayer.value || !camera) return
  const camPos = camera.position
  let best = null
  let bestDist = Infinity

  nodes.forEach((n) => {
    const el = labelEls.get(n.id)
    if (!el) return
    const proj = projectNode(n)
    const normal = n.position.clone().normalize()
    const facing = camPos.clone().sub(n.position).dot(normal)
    const isFront = facing > 0

    // 记录用于拾取的最近节点
    if (isFront && hasPointer) {
      const dx = proj.x - pointerScreen.x
      const dy = proj.y - pointerScreen.y
      const d2 = dx * dx + dy * dy
      if (d2 < bestDist) {
        bestDist = d2
        best = n
      }
    }

    const dim = Math.max(0.15, Math.min(1, facing / 3))
    let visible = isFront
    let opacity = dim
    if (n.kind === 'sub') {
      visible =
        isFront && (hoveredId === n.id || selectedId === n.id || hoveredId === `main-${n.domainId}`)
      opacity = 0.9
    }
    if (n.kind === 'main' && (hoveredId === n.id || selectedId === n.id)) opacity = 1

    el.style.display = visible ? 'block' : 'none'
    if (visible) {
      el.style.transform = `translate(-50%, -140%) translate(${proj.x.toFixed(1)}px, ${proj.y.toFixed(1)}px)`
      el.style.opacity = String(opacity)
      el.classList.toggle('is-hot', hoveredId === n.id || selectedId === n.id)
    }
  })

  // 悬停判定（阈值 24px）
  const nextHover = bestDist < 24 * 24 ? best : null
  const nextId = nextHover ? nextHover.id : null
  if (nextId !== hoveredId) {
    hoveredId = nextId
    setHighlightLines(hoveredId)
    stageRef.value.style.cursor = hoveredId || isCoreHovered ? 'pointer' : 'grab'
  }

  // 悬停/选中的节点加光环
  const activeNode = nodes.find((n) => n.id === (selectedId || hoveredId))
  if (highlightSprite) {
    if (activeNode) {
      highlightSprite.visible = true
      highlightSprite.position.copy(activeNode.position)
      const s = (activeNode.kind === 'main' ? 0.34 : 0.24) * (selectedId ? 1.25 : 1)
      highlightSprite.scale.setScalar(s)
    } else {
      highlightSprite.visible = false
    }
  }

  // 外围行星标签
  planets.forEach((p) => {
    const el = planetEls.get(p.id)
    if (!el) return
    const v = p.mesh.getWorldPosition(new THREE.Vector3()).project(camera)
    const inView = v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15
    el.style.display = inView ? 'block' : 'none'
    if (inView) {
      const w = stageRef.value.clientWidth
      const h = stageRef.value.clientHeight
      el.style.transform = `translate(-50%, -140%) translate(${((v.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-v.y * 0.5 + 0.5) * h).toFixed(1)}px)`
      el.style.opacity = '0.85'
    }
  })
}

const isCorePointInRect = (clientX, clientY, rect) => {
  if (!rect || !rect.width || !rect.height) return false
  const dx = clientX - (rect.left + rect.width / 2)
  const dy = clientY - (rect.top + rect.height / 2)
  return dx * dx + dy * dy < CORE_HIT_RADIUS * CORE_HIT_RADIUS
}
const isPrimaryPress = (e) => e.pointerType !== 'mouse' || e.button === 0

function removeHoldWindowListeners() {
  window.removeEventListener('pointermove', onHoldPointerMove)
  window.removeEventListener('pointerup', onHoldPointerUp)
  window.removeEventListener('pointercancel', onHoldPointerCancel)
  window.removeEventListener('blur', onHoldWindowBlur)
}

function clearHoldVisuals() {
  if (holdTimer) clearTimeout(holdTimer)
  if (holdProgressInterval) clearInterval(holdProgressInterval)
  holdTimer = 0
  holdProgressInterval = 0
  holdActive.value = false
  holdProgress.value = 0
}

function cancelHold() {
  clearHoldVisuals()
  removeHoldWindowListeners()
}

function resetHoldFlags() {
  holdPointerId = null
  holdMoved = false
  hadSelectionOnCoreDown = false
}

const startHold = (clientX, clientY, pointerId) => {
  cancelHold()
  holdTriggered = false
  holdMoved = false
  holdStartAt = performance.now()
  holdStartX = clientX
  holdStartY = clientY
  holdPointerId = pointerId
  holdActive.value = true
  holdProgress.value = 0
  window.addEventListener('pointermove', onHoldPointerMove)
  window.addEventListener('pointerup', onHoldPointerUp)
  window.addEventListener('pointercancel', onHoldPointerCancel)
  window.addEventListener('blur', onHoldWindowBlur)
  // 用墙钟定时器保证 3 秒触发，不依赖 WebGL 帧率；进度环仅作视觉刷新
  holdProgressInterval = setInterval(() => {
    if (holdActive.value) {
      holdProgress.value = Math.min(1, (performance.now() - holdStartAt) / HOLD_DURATION_MS)
    }
  }, 80)
  holdTimer = setTimeout(() => {
    if (!holdActive.value || holdTriggered) return
    holdTriggered = true
    cancelHold()
    emit('enter-core')
  }, HOLD_DURATION_MS)
}

function onHoldPointerMove(e) {
  if (e.pointerId !== holdPointerId) return
  const dist = Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY)
  if (dist > HOLD_MOVE_TOLERANCE) {
    // 位移超容差：取消长按并交还原有拖拽旋转
    holdMoved = true
    cancelHold()
  }
}

function onHoldPointerUp(e) {
  if (e.pointerId !== holdPointerId) return
  const shortClickClear = !holdTriggered && !holdMoved && hadSelectionOnCoreDown
  cancelHold()
  resetHoldFlags()
  if (shortClickClear && selectedId) clearSelection()
}

function onHoldPointerCancel(e) {
  if (e.pointerId !== holdPointerId) return
  cancelHold()
  resetHoldFlags()
}

function onHoldWindowBlur() {
  cancelHold()
  resetHoldFlags()
}

const onPointerMove = (e) => {
  const rect = stageRef.value.getBoundingClientRect()
  pointerScreen.x = e.clientX - rect.left
  pointerScreen.y = e.clientY - rect.top
  pointerNdc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  )
  hasPointer = true

  // 悬浮核心判定：指针靠近屏幕中心（内核光晕投影区，与双击/长按共用 80px 热区）
  isCoreHovered = isCorePointInRect(e.clientX, e.clientY, rect)
  stageRef.value.style.cursor = isCoreHovered || hoveredId ? 'pointer' : 'grab'
}

const onPointerLeave = () => {
  hasPointer = false
  isCoreHovered = false
  if (hoveredId) {
    hoveredId = null
    setHighlightLines(null)
    stageRef.value.style.cursor = 'grab'
  }
}

const onPointerDown = (e) => {
  if (!isPrimaryPress(e)) return
  const rect = stageRef.value.getBoundingClientRect()
  if (isCorePointInRect(e.clientX, e.clientY, rect)) {
    // 内核 80px 热区优先识别为内核长按：不弹节点详情卡，松手短按时保留原有取消选中行为
    hadSelectionOnCoreDown = Boolean(selectedId)
    startHold(e.clientX, e.clientY, e.pointerId)
    return
  }
  hadSelectionOnCoreDown = false
  if (hoveredId) {
    const node = nodes.find((n) => n.id === hoveredId)
    selectedId = hoveredId
    if (controls) controls.autoRotate = false
    emit('select', {
      id: node.id,
      label: node.label,
      kind: node.kind,
      summary: node.summary,
      points: node.points,
    })
  } else if (selectedId) {
    clearSelection()
  }
}

const onDoubleClick = (e) => {
  if (!stageRef.value) return
  // 双击内核光晕区域（与悬浮/长按同一阈值 80px）→ 进入 AI 助教
  if (isCorePointInRect(e.clientX, e.clientY, stageRef.value.getBoundingClientRect())) {
    emit('enter-core')
  }
}

const onContextMenu = (e) => {
  if (holdActive.value || (stageRef.value && isCorePointInRect(e.clientX, e.clientY, stageRef.value.getBoundingClientRect()))) {
    e.preventDefault()
  }
}

// 无 WebGL 静态降级内核：与 3D 一致的长按 3 秒与中心 80px 双击
const onFallbackPointerDown = (e) => {
  if (!isPrimaryPress(e)) return
  if (isCorePointInRect(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())) {
    hadSelectionOnCoreDown = false
    startHold(e.clientX, e.clientY, e.pointerId)
  }
}

const onFallbackDoubleClick = (e) => {
  if (isCorePointInRect(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())) {
    emit('enter-core')
  }
}

const clearSelection = () => {
  selectedId = null
  if (controls && !reduced.value) controls.autoRotate = true
  setHighlightLines(hoveredId)
  emit('clear')
}

const onKeydown = (e) => {
  if (e.key === 'Escape') {
    cancelHold()
    resetHoldFlags()
    clearSelection()
  }
}

// —— 生命周期 ——
const init = () => {
  const container = stageRef.value
  const width = container.clientWidth || 800
  const height = container.clientHeight || 600

  scene = new THREE.Scene()
  scene.background = new THREE.Color(0x04070d)
  scene.fog = new THREE.FogExp2(0x04070d, 0.14)
  clock = new THREE.Clock()

  camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 20)
  camera.position.set(0, 0.4, 3.4)

  renderer = new THREE.WebGLRenderer({ antialias: tier !== 'low', alpha: false })
  const dprCap = tier === 'high' ? 2 : tier === 'low' ? 1.25 : 1.5
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap))
  renderer.setSize(width, height)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.appendChild(renderer.domElement)

  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.enablePan = false
  controls.rotateSpeed = 0.5
  controls.minDistance = 1.7
  controls.maxDistance = 5.2
  controls.autoRotate = !reduced.value
  controls.autoRotateSpeed = 0.5445 // 0.495 基础上再快 10%
  controls.target.set(0, 0, 0)

  buildNodes()

  scene.add(buildWireframe())
  scene.add(buildParticles())
  scene.add(buildAmbientParticles())
  scene.add(buildMainNodes())
  buildSubNodes().forEach((p) => scene.add(p))
  scene.add(buildConnections())

  // 内核「AI 助教」：默认蓝色光辉，悬浮核心时渐变金色
  coreSprite = makeSprite(makeRadialTexture('rgba(255,255,255,0.95)', 'rgba(255,255,255,0)'), 1.6, coreIdleColor, 0.9)
  haloSprite = makeSprite(makeRadialTexture('rgba(255,255,255,0.4)', 'rgba(255,255,255,0)'), 4.2, coreIdleColor, 0.55)
  scene.add(coreSprite, haloSprite)

  // 高亮光环（复用环纹理，仅悬停/选中时显示）
  highlightSprite = makeSprite(makeRadialTexture('rgba(140,240,255,0.9)', 'rgba(140,240,255,0)', 128), 0.3)
  highlightSprite.visible = false
  scene.add(highlightSprite)

  createLabels()
  buildPlanets()

  renderer.domElement.style.userSelect = 'none'
  renderer.domElement.style.webkitUserSelect = 'none'
  renderer.domElement.style.webkitTouchCallout = 'none'
  renderer.domElement.addEventListener('pointermove', onPointerMove)
  renderer.domElement.addEventListener('pointerleave', onPointerLeave)
  renderer.domElement.addEventListener('pointerdown', onPointerDown)
  renderer.domElement.addEventListener('dblclick', onDoubleClick)
  renderer.domElement.addEventListener('contextmenu', onContextMenu)
  window.addEventListener('keydown', onKeydown)

  resizeObserver = new ResizeObserver(() => {
    if (!renderer || !camera) return
    const w = container.clientWidth
    const h = container.clientHeight
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h)
  })
  resizeObserver.observe(container)

  const tick = () => {
    if (disposed) return
    rafId = requestAnimationFrame(tick)
    if (document.hidden) return
    const dt = Math.min(clock.getDelta(), 0.1)
    controls.update()

    planets.forEach((p) => {
      p.group.rotation.y += p.speed * dt
      p.mesh.rotation.y += p.speed * 2.4 * dt
    })

    if (coreSprite && haloSprite) {
      const holdTarget = holdActive.value ? 0.35 + holdProgress.value * 0.65 : 0
      holdVisual += (holdTarget - holdVisual) * (holdActive.value ? 0.22 : 0.12)
      if (!holdActive.value && holdVisual < 0.001) holdVisual = 0
      const target = tmpCoreColor.copy(isCoreHovered || holdVisual > 0 ? coreHoverColor : coreIdleColor).lerp(coreHoldColor, holdVisual)
      coreSprite.material.color.lerp(target, 0.14)
      haloSprite.material.color.lerp(target, 0.14)
      coreSprite.material.opacity = Math.min(1, 0.9 + holdVisual * 0.1)
      haloSprite.material.opacity = Math.min(1, 0.55 + holdVisual * 0.4)
      const coreScale = (isCoreHovered ? 1.75 : 1.6) + holdVisual * 0.8
      const haloScale = (isCoreHovered ? 4.5 : 4.2) + holdVisual * 1.5
      const t = clock.elapsedTime
      const pulse = reduced.value ? 0 : isCoreHovered ? 0.03 : 0.05
      coreSprite.scale.setScalar(coreScale * (1 + Math.sin(t * 1.1) * pulse))
      haloSprite.scale.setScalar(haloScale * (1 + Math.sin(t * 1.1) * 0.03))
    }

    updateLabels()
    renderer.render(scene, camera)
  }
  rafId = requestAnimationFrame(tick)
}

const dispose = () => {
  disposed = true
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
  resizeObserver?.disconnect()
  resizeObserver = null
  cancelHold()
  resetHoldFlags()
  window.removeEventListener('keydown', onKeydown)
  if (renderer) {
    renderer.domElement?.removeEventListener('pointermove', onPointerMove)
    renderer.domElement?.removeEventListener('pointerleave', onPointerLeave)
    renderer.domElement?.removeEventListener('pointerdown', onPointerDown)
    renderer.domElement?.removeEventListener('dblclick', onDoubleClick)
    renderer.domElement?.removeEventListener('contextmenu', onContextMenu)
  }
  controls?.dispose()
  controls = null
  planets.length = 0
  planetEls.clear()
  disposables.forEach((o) => o?.dispose?.())
  disposables.length = 0
  if (renderer) {
    renderer.dispose()
    renderer.forceContextLoss?.()
    if (renderer.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement)
    renderer = null
  }
  scene = null
  camera = null
}

onMounted(() => {
  reduced.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches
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

defineExpose({ clearSelection })
</script>

<template>
  <div class="kg3d" :class="{ 'is-fallback': !supported }">
    <div v-if="supported" ref="stageRef" class="kg3d__stage" role="img" aria-label="仿生机械知识星球三维模型" />
    <div v-if="supported" class="kg3d__core-label" :class="{ 'is-holding': holdActive }" aria-hidden="true">AI+机械</div>
    <div v-if="holdActive && supported" class="kg3d__hold-ui" aria-hidden="true">
      <svg class="kg3d__hold-ring" viewBox="0 0 144 144" width="144" height="144">
        <circle class="kg3d__hold-track" cx="72" cy="72" :r="RING_RADIUS" />
        <circle
          class="kg3d__hold-bar"
          cx="72"
          cy="72"
          :r="RING_RADIUS"
          :stroke-dasharray="RING_CIRCUMFERENCE"
          :style="{ strokeDashoffset: ringDashOffset }"
        />
      </svg>
      <div class="kg3d__hold-tip">继续按住 {{ holdRemainSeconds }}s · 松开取消</div>
    </div>
    <div v-if="!supported" class="kg3d__fallback">
      <div
        class="kg3d__fallback-globe"
        role="button"
        tabindex="0"
        aria-label="AI助教内核：双击或长按3秒进入"
        @pointerdown="onFallbackPointerDown"
        @dblclick="onFallbackDoubleClick"
        @contextmenu.prevent
        @keydown.enter="emit('enter-core')"
      >
        <span class="kg3d__core-label" :class="{ 'is-holding': holdActive }" aria-hidden="true">AI+机械</span>
        <div v-if="holdActive" class="kg3d__hold-ui" aria-hidden="true">
          <svg class="kg3d__hold-ring" viewBox="0 0 144 144" width="144" height="144">
            <circle class="kg3d__hold-track" cx="72" cy="72" :r="RING_RADIUS" />
            <circle
              class="kg3d__hold-bar"
              cx="72"
              cy="72"
              :r="RING_RADIUS"
              :stroke-dasharray="RING_CIRCUMFERENCE"
              :style="{ strokeDashoffset: ringDashOffset }"
            />
          </svg>
          <div class="kg3d__hold-tip">继续按住 {{ holdRemainSeconds }}s · 松开取消</div>
        </div>
      </div>
      <p class="kg3d__fallback-text">当前设备暂不支持 3D 渲染</p>
      <p class="kg3d__fallback-sub">已为你展示知识星球的静态示意</p>
    </div>
    <div v-if="supported" ref="labelsLayer" class="kg3d__labels" />
    <div class="kg3d__vignette" aria-hidden="true" />
  </div>
</template>

<style scoped>
.kg3d {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: radial-gradient(120% 120% at 50% 45%, #07131f 0%, #04070d 58%, #020409 100%);
}
.kg3d__stage {
  position: absolute;
  inset: 0;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.kg3d__stage:active {
  cursor: grabbing;
}
.kg3d__core-label {
  position: absolute;
  z-index: 3;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  padding: 3px 9px;
  border: 1px solid rgba(127, 231, 255, 0.3);
  border-radius: 999px;
  background: rgba(3, 10, 18, 0.72);
  color: #f3fbff;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-shadow: 0 0 8px rgba(90, 200, 255, 0.9);
  white-space: nowrap;
  pointer-events: none;
}
.kg3d__core-label.is-holding {
  border-color: rgba(245, 200, 107, 0.75);
  color: #ffe8b5;
  text-shadow: 0 0 10px rgba(245, 200, 107, 0.85);
}
.kg3d__hold-ui {
  position: absolute;
  z-index: 5;
  top: 50%;
  left: 50%;
  width: 144px;
  height: 144px;
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.kg3d__hold-ring {
  display: block;
  width: 144px;
  height: 144px;
  transform: rotate(-90deg);
  overflow: visible;
}
.kg3d__hold-track {
  fill: none;
  stroke: rgba(5, 11, 18, 0.5);
  stroke-width: 5.5;
}
.kg3d__hold-bar {
  fill: none;
  stroke: #ffd87a;
  stroke-width: 4;
  stroke-linecap: round;
  filter: drop-shadow(0 0 6px rgba(245, 200, 107, 0.85));
}
.kg3d__hold-tip {
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(20, 14, 4, 0.8);
  border: 1px solid rgba(245, 200, 107, 0.45);
  color: #ffe3a3;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  box-shadow: 0 0 16px rgba(245, 200, 107, 0.25);
}
.kg3d__vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(90% 70% at 50% 50%, transparent 55%, rgba(2, 4, 9, 0.85) 100%);
}
.kg3d__labels {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.pg-label {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform, opacity;
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  color: #cfe9f5;
  font-size: 13px;
  letter-spacing: 0.02em;
  text-shadow: 0 0 8px rgba(60, 180, 230, 0.55);
  transition: opacity 0.18s ease;
}
.pg-label__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7fe7ff;
  box-shadow: 0 0 8px rgba(127, 231, 255, 0.9);
  flex: none;
}
.pg-label__text {
  background: linear-gradient(180deg, rgba(8, 20, 30, 0.55), rgba(8, 20, 30, 0.25));
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid rgba(127, 231, 255, 0.16);
  backdrop-filter: blur(3px);
}
.pg-label--sub {
  font-size: 11px;
  color: #b8ddee;
}
.pg-label--sub .pg-label__dot {
  width: 4px;
  height: 4px;
  background: #d6f5ff;
  box-shadow: 0 0 6px rgba(214, 245, 255, 0.8);
}
.pg-label--planet {
  font-size: 11px;
  color: #dbeaf3;
}
.pg-label--planet .pg-label__dot {
  width: 5px;
  height: 5px;
}
.pg-label.is-hot {
  color: #ffffff;
}
.pg-label.is-hot .pg-label__text {
  border-color: rgba(143, 244, 255, 0.55);
  background: linear-gradient(180deg, rgba(20, 52, 68, 0.9), rgba(10, 30, 42, 0.6));
}
.kg3d__fallback {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: #cfe9f5;
}
.kg3d__fallback-globe {
  position: relative;
  display: grid;
  place-items: center;
  width: 220px;
  height: 220px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  border-radius: 50%;
  background:
    radial-gradient(circle at 35% 35%, rgba(90, 200, 255, 0.25), transparent 60%),
    repeating-radial-gradient(circle at 50% 50%, rgba(90, 200, 255, 0.12) 0 1px, transparent 1px 14px);
  border: 1px solid rgba(90, 200, 255, 0.3);
  box-shadow: 0 0 60px rgba(50, 150, 210, 0.35);
}
.kg3d__fallback-text {
  font-size: 15px;
}
.kg3d__fallback-sub {
  font-size: 12px;
  color: #6f9ab0;
}
@media (max-width: 767px) {
  .pg-label {
    font-size: 12px;
  }
  .pg-label--sub {
    font-size: 10px;
  }
}
</style>
