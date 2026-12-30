<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  /** ch-5 水运仪象台 | we-2 平面四杆机构 */
  mechId: { type: String, required: true },
})

const canvasRef = ref(null)
const isFourBar = computed(() => props.mechId === 'we-2')

// 四杆：杆长比例满足 Grashof 曲柄摇杆条件（45+120 ≤ 90+110），且任意曲柄角均可闭环
const LINK = { a: 45, b: 120, c: 90, d: 110 }
const rpm = ref(36) // 曲柄转速（转/分）
const reverse = ref(false)
const waterRate = ref(1) // 水流驱动速率倍率
const paused = ref(false)

const liveStats = ref({ theta: 0, psi: 0, steps: 0, state: '注水蓄力' })

let rafId = 0
let lastTime = 0
let theta = Math.PI / 3
let prevC = null
let waterPhase = 0
let wheelAngle = 0
let steps = 0

const resetSim = () => {
  theta = Math.PI / 3
  prevC = null
  waterPhase = 0
  wheelAngle = 0
  steps = 0
  draw()
}

const roundRect = (ctx, x, y, w, h, r) => {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

const drawBar = (ctx, p1, p2, color, width) => {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(p1.x, p1.y)
  ctx.lineTo(p2.x, p2.y)
  ctx.stroke()
  ctx.restore()
}

const drawPin = (ctx, p, r, fill) => {
  ctx.save()
  ctx.beginPath()
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = '#0b1220'
  ctx.stroke()
  ctx.restore()
}

const drawLabel = (ctx, text, x, y, color = '#e6f4f1', size = 14, align = 'left') => {
  ctx.save()
  ctx.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.fillText(text, x, y)
  ctx.restore()
}

/** 连续支路求解：与上一帧 C 最接近的圆交点 */
const solveFourBar = (scale, originX, originY) => {
  const A = { x: originX, y: originY }
  const D = { x: originX + LINK.d * scale, y: originY }
  const a = LINK.a * scale
  const b = LINK.b * scale
  const c = LINK.c * scale
  const B = { x: A.x + a * Math.cos(theta), y: A.y - a * Math.sin(theta) }

  const dx = B.x - D.x
  const dy = B.y - D.y
  const dist = Math.hypot(dx, dy) || 1
  const x = (c * c - b * b + dist * dist) / (2 * dist)
  const h = Math.sqrt(Math.max(c * c - x * x, 0))
  const ux = dx / dist
  const uy = dy / dist
  const c1 = { x: D.x + x * ux - h * uy, y: D.y + x * uy + h * ux }
  const c2 = { x: D.x + x * ux + h * uy, y: D.y + x * uy - h * ux }

  let C
  if (!prevC) C = c1.y < c2.y ? c1 : c2
  else {
    const d1 = Math.hypot(c1.x - prevC.x, c1.y - prevC.y)
    const d2 = Math.hypot(c2.x - prevC.x, c2.y - prevC.y)
    C = d1 <= d2 ? c1 : c2
  }
  prevC = C
  return { A, B, C, D }
}

const drawFourBar = (ctx, W) => {
  const scale = 2.15
  const { A, B, C, D } = solveFourBar(scale, (W - LINK.d * scale) / 2 - 15, 255)

  // 曲柄轨迹圆与摇杆轨迹弧（虚线）
  ctx.save()
  ctx.setLineDash([5, 6])
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.35)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(A.x, A.y, LINK.a * scale, 0, Math.PI * 2)
  ctx.stroke()

  const angD0 = Math.atan2(-C.y + D.y, C.x - D.x)
  ctx.strokeStyle = 'rgba(245, 200, 107, 0.45)'
  ctx.beginPath()
  ctx.arc(D.x, D.y, LINK.c * scale, -angD0 - 0.45, -angD0 + 0.45)
  ctx.stroke()
  ctx.restore()

  // 地面机架与剖面线
  ctx.save()
  ctx.strokeStyle = '#9fb8c0'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(A.x - 45, A.y)
  ctx.lineTo(D.x + 45, D.y)
  ctx.stroke()
  for (let x = A.x - 42; x < D.x + 42; x += 12) {
    ctx.beginPath()
    ctx.moveTo(x, A.y)
    ctx.lineTo(x - 8, A.y + 10)
    ctx.stroke()
  }
  ctx.restore()

  // 四根杆
  drawBar(ctx, D, C, '#f5c86b', 9)
  drawBar(ctx, B, C, '#d7f5f0', 8)
  drawBar(ctx, A, B, '#38bdf8', 10)

  // 铰点与代号
  for (const [p, name] of [[A, 'A'], [B, 'B'], [C, 'C'], [D, 'D']]) {
    drawPin(ctx, p, 6, '#e6f4f1')
    drawLabel(ctx, name, p.x + 8, p.y - 10, '#9fb8c0', 13)
  }

  // 中文部件标注：按杆件法线偏移，避免贴近地面或穿过其他标签
  const perpOffset = (p1, p2, dist) => {
    const dx = p2.x - p1.x
    const dy = p2.y - p1.y
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    // 保证偏移方向在屏幕上向上（ny*dist < 0），不随杆件象限翻转
    const sign = (ny * Math.sign(dist) >= 0 ? -1 : 1) * Math.sign(dist)
    return { x: nx * sign * Math.abs(dist), y: ny * sign * Math.abs(dist) }
  }
  const cOff = perpOffset(A, B, -22)
  drawLabel(ctx, '曲柄', (A.x + B.x) / 2 + cOff.x - 14, (A.y + B.y) / 2 + cOff.y + 5, '#38bdf8', 15)
  const lOff = perpOffset(B, C, -24)
  drawLabel(ctx, '连杆', (B.x + C.x) / 2 + lOff.x - 14, (B.y + C.y) / 2 + lOff.y + 5, '#d7f5f0', 15)
  drawLabel(ctx, '摇杆', (D.x + C.x) / 2 + 14, (D.y + C.y) / 2 - 8, '#f5c86b', 15)
  drawLabel(ctx, '机架', D.x + 22, A.y + 28, '#9fb8c0', 14)

  // 右侧 Grashof 说明面板
  const px = W - 236
  roundRect(ctx, px, 52, 222, 92, 10)
  ctx.save()
  ctx.fillStyle = 'rgba(15, 30, 40, 0.85)'
  ctx.fill()
  ctx.restore()
  drawLabel(ctx, 'Grashof 判据（曲柄摇杆）', px + 14, 78, '#f5c86b', 13)
  drawLabel(ctx, '最短 45 + 最长 120 ≤ 90 + 110', px + 14, 102, '#e6f4f1', 12)
  drawLabel(ctx, '45 + 120 ≤ 90 + 110 成立', px + 14, 124, '#5eead4', 12)

  const psiDeg = Math.round((Math.atan2(D.y - C.y, C.x - D.x) * 180) / Math.PI)
  liveStats.value = { theta: Math.round(((theta * 180) / Math.PI) % 360 + 360) % 360, psi: psiDeg }
}

const drawWaterclock = (ctx, W) => {
  const cx = 330
  const cy = 210
  const R = 108
  const SPOKES = 24 // 演示用 24 辐示意，原型为 72 辐
  const stepAngle = (Math.PI * 2) / SPOKES

  // 铜壶滴漏与受水壶
  drawLabel(ctx, '铜壶滴漏', 74, 62, '#9fb8c0', 14)
  roundRect(ctx, 64, 74, 70, 56, 10)
  ctx.save()
  ctx.strokeStyle = '#38bdf8'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.restore()
  // 水滴
  ctx.save()
  ctx.fillStyle = '#38bdf8'
  for (let i = 0; i < 3; i++) {
    const dropY = 134 + ((waterPhase * 400 + i * 38) % 110)
    ctx.beginPath()
    ctx.ellipse(112, dropY, 3, 6, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  // 受水壶水位（0.6 前上升，切换时排空）
  const fillRatio = waterPhase < 0.6 ? waterPhase / 0.6 : Math.max(0, 1 - (waterPhase - 0.6) / 0.15)
  roundRect(ctx, 66, 248, 96, 66, 8)
  ctx.save()
  ctx.strokeStyle = '#9fb8c0'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = 'rgba(56, 189, 248, 0.35)'
  const wh = 60 * fillRatio
  ctx.fillRect(69, 311 - wh, 90, wh)
  ctx.restore()
  drawLabel(ctx, '受水壶', 86, 334, '#9fb8c0', 13)

  // 枢轮（随 waterPhase 在解锁段转过一辐）
  let stepProgress = 0
  if (waterPhase >= 0.6 && waterPhase < 0.85) {
    const p = (waterPhase - 0.6) / 0.25
    stepProgress = p * p * (3 - 2 * p)
  }
  const rot = wheelAngle + stepProgress * stepAngle

  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(rot)
  ctx.strokeStyle = '#38bdf8'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.arc(0, 0, R, 0, Math.PI * 2)
  ctx.stroke()
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(0, 0, R - 18, 0, Math.PI * 2)
  ctx.stroke()
  for (let i = 0; i < SPOKES; i++) {
    const a = (i / SPOKES) * Math.PI * 2
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R)
    ctx.stroke()
    ctx.fillStyle = '#5eead4'
    ctx.beginPath()
    ctx.arc(Math.cos(a) * (R - 9), Math.sin(a) * (R - 9), 3, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  // 天衡横梁：解锁段抬起倾斜
  const beamTilt =
    waterPhase < 0.6 ? 0 : waterPhase < 0.75 ? ((waterPhase - 0.6) / 0.15) * 0.16 : waterPhase < 0.9 ? 0.16 * (1 - (waterPhase - 0.75) / 0.15) : 0
  const pivot = { x: cx, y: cy - R - 28 }
  ctx.save()
  ctx.fillStyle = '#9fb8c0'
  ctx.beginPath()
  ctx.moveTo(pivot.x, pivot.y - 6)
  ctx.lineTo(pivot.x - 12, pivot.y + 16)
  ctx.lineTo(pivot.x + 12, pivot.y + 16)
  ctx.closePath()
  ctx.fill()
  ctx.translate(pivot.x, pivot.y)
  ctx.rotate(beamTilt)
  drawBar(ctx, { x: -72, y: 0 }, { x: 72, y: 0 }, '#f5c86b', 6)
  ctx.restore()
  // 天衡、天锁、天关标签放在图形外侧，避免压在天衡杆或轮辐上
  drawLabel(ctx, '天衡', pivot.x + 48, pivot.y - 18, '#f5c86b', 13)
  drawLabel(ctx, '天锁', pivot.x - 74, pivot.y - 18, '#f5c86b', 12)
  drawLabel(ctx, '天关', cx - R - 62, cy - R + 6, '#5eead4', 12)

  // 右侧浑象与浑仪环
  const gx = 615
  const gy = 205
  const gRot = rot * 0.6
  ctx.save()
  ctx.strokeStyle = '#5eead4'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.ellipse(gx, gy, 62, 62, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.save()
  ctx.translate(gx, gy)
  ctx.rotate(-0.42)
  ctx.strokeStyle = 'rgba(245, 200, 107, 0.7)'
  ctx.beginPath()
  ctx.ellipse(0, 0, 74, 24, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
  ctx.beginPath()
  ctx.arc(gx, gy, 40, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(94, 234, 212, 0.18)'
  ctx.fill()
  ctx.stroke()
  ctx.beginPath()
  ctx.ellipse(gx, gy, Math.abs(Math.cos(gRot)) * 36 + 4, 38, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
  drawLabel(ctx, '浑象（自转演示）', gx - 58, gy + 92, '#5eead4', 13)

  drawLabel(ctx, '枢轮', cx + R + 12, cy - 12, '#38bdf8', 14)
  drawLabel(ctx, '演示枢轮 24 辐（原型 72 辐、单步 5°）', W - 260, 66, '#9fb8c0', 12)
  drawLabel(ctx, `累计进辐 ${steps + (stepProgress >= 0.99 ? 1 : 0)} 步`, W - 260, 92, '#e6f4f1', 13)

  let state = '注水蓄力'
  if (waterPhase >= 0.6 && waterPhase < 0.85) state = '解锁进辐'
  else if (waterPhase >= 0.85) state = '锁止回落'
  liveStats.value = { steps, state }
}

const draw = () => {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  const rect = canvas.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const cssW = rect.width || 640
  const cssH = Math.round(cssW * 0.44)
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = '#0B1220'
  ctx.fillRect(0, 0, cssW, cssH)

  // 逻辑坐标系（按宽度等比缩放到固定基准）
  const baseW = 800
  const scaleRatio = cssW / baseW
  ctx.save()
  ctx.scale(scaleRatio, scaleRatio)
  ctx.fillStyle = 'rgba(56, 189, 248, 0.06)'
  for (let x = 0; x < baseW; x += 40) ctx.fillRect(x, 0, 1, 350)

  if (isFourBar.value) {
    drawLabel(ctx, '平面四杆机构实时演示', 20, 32, '#e6f4f1', 16)
    drawFourBar(ctx, baseW)
    drawLabel(ctx, `θ = ${liveStats.value.theta}°`, 20, 340, '#38bdf8', 14)
    drawLabel(ctx, `摇杆倾角 ${liveStats.value.psi}°`, 140, 340, '#f5c86b', 14)
    drawLabel(ctx, `输入 ${reverse.value ? '-' : ''}${rpm.value} rpm`, baseW - 200, 340, '#5eead4', 14)
  } else {
    drawLabel(ctx, '水运仪象台擒纵原理实时演示', 20, 32, '#e6f4f1', 16)
    drawWaterclock(ctx, baseW)
    drawLabel(ctx, `当前状态：${liveStats.value.state}`, 300, 340, '#5eead4', 14)
    drawLabel(ctx, `驱动速率 ${waterRate.value.toFixed(1)}×`, baseW - 170, 340, '#9fb8c0', 13)
  }
  ctx.restore()
}

const tick = (now) => {
  const dt = Math.min((now - (lastTime || now)) / 1000, 0.05)
  lastTime = now
  if (!paused.value) {
    if (isFourBar.value) {
      theta += (reverse.value ? -1 : 1) * (rpm.value / 60) * Math.PI * 2 * dt
    } else {
      waterPhase += (waterRate.value * dt) / 2.5
      if (waterPhase >= 1) {
        waterPhase %= 1
        steps += 1
        wheelAngle += (Math.PI * 2) / 24
      }
    }
  }
  draw()
  rafId = requestAnimationFrame(tick)
}

watch([rpm, reverse, waterRate, paused], () => draw())

onMounted(() => {
  rafId = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
})
</script>

<template>
  <section class="bio-card overflow-hidden">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[color:var(--bio-line)] px-4 py-3">
      <h3 class="text-sm font-semibold text-accent">机构实时演示（转速可调）</h3>
      <span class="text-xs text-mist">拖动下方滑块改变转速，观察杆件运动与锁止节拍</span>
    </div>
    <div class="p-3">
      <canvas ref="canvasRef" class="block w-full rounded-lg" style="aspect-ratio: 800 / 352"></canvas>

      <div class="mt-3 flex flex-wrap items-center gap-4 rounded-lg bg-white/[0.03] px-3 py-2.5">
        <template v-if="isFourBar">
          <div class="min-w-[200px] flex-1">
            <div class="mb-1 flex justify-between text-xs text-mist">
              <span>曲柄转速</span>
              <span class="text-paper">{{ reverse ? '-' : '' }}{{ rpm }} rpm</span>
            </div>
            <el-slider v-model="rpm" :min="6" :max="120" :step="6" size="small" />
          </div>
          <el-button size="small" @click="reverse = !reverse">{{ reverse ? '切换正转' : '切换反转' }}</el-button>
        </template>
        <template v-else>
          <div class="min-w-[200px] flex-1">
            <div class="mb-1 flex justify-between text-xs text-mist">
              <span>水流驱动速率</span>
              <span class="text-paper">{{ waterRate.toFixed(1) }}×</span>
            </div>
            <el-slider v-model="waterRate" :min="0.2" :max="3" :step="0.1" size="small" />
          </div>
        </template>
        <el-button size="small" type="primary" plain @click="paused = !paused">{{ paused ? '继续' : '暂停' }}</el-button>
        <el-button size="small" @click="resetSim">复位</el-button>
      </div>
    </div>
  </section>
</template>
