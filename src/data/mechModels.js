/**
 * 机械结构 3D 模型：为「经典机械结构知识库」的 24 条结构提供程序化三维示意模型。
 * 每个模型由若干「零件」组成，零件用 Three.js 基础几何体组合，彼此独立，
 * 因此天然支持「爆炸图」——把零件沿装配方向散开，展示结构组成与装配关系。
 *
 * 导出：
 *   getMechModelDef(mechId)      -> { name, parts:[{name,color,pos,explode,...}] } 或 null
 *   buildMechModel(mechId)       -> THREE.Group（含全部零件 mesh，userData 存爆炸信息）
 *   MECH_MODEL_IDS               -> 已建模的 id 列表
 *
 * 零件字段：
 *   name    零件名称（爆炸图例用）
 *   shape   几何类型：box | cylinder | sphere | cone | torus | gear | screw | wedge | lever | ring
 *   color   零件颜色（hex）
 *   pos     [x,y,z] 装配位置
 *   rot     [rx,ry,rz] 装配旋转（弧度，可选）
 *   explode [dx,dy,dz] 爆炸散开方向（会归一化）
 *   ...shape 专属尺寸参数
 */
import * as THREE from 'three'

/* ============================ 材质 ============================ */
const mat = (color, opts = {}) =>
  new THREE.MeshPhongMaterial({
    color,
    specular: opts.specular ?? 0x999999,
    shininess: opts.shininess ?? 85,
    ...opts,
  })

/* ============================ 基础零件 ============================ */
// 盒体（长 x 宽 y 高 z）
const box = (o) => new THREE.Mesh(new THREE.BoxGeometry(o.sx, o.sy, o.sz), mat(o.color))
// 圆柱（默认轴沿 y；axis='x'|'z' 时翻转）
const cylinder = (o) => {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(o.r, o.r2 ?? o.r, o.h, o.seg ?? 32), mat(o.color))
  if (o.axis === 'x') mesh.rotation.z = Math.PI / 2
  else if (o.axis === 'z') mesh.rotation.x = Math.PI / 2
  return mesh
}
// 球
const sphere = (o) => new THREE.Mesh(new THREE.SphereGeometry(o.r, o.seg ?? 32, o.seg ?? 32), mat(o.color))
// 圆锥
const cone = (o) => {
  const mesh = new THREE.Mesh(new THREE.ConeGeometry(o.r, o.h, o.seg ?? 32), mat(o.color))
  if (o.axis === 'x') mesh.rotation.z = -Math.PI / 2
  else if (o.axis === 'z') mesh.rotation.x = Math.PI / 2
  return mesh
}
// 圆环（默认在 xy 平面，法向 z）
const torus = (o) =>
  new THREE.Mesh(new THREE.TorusGeometry(o.r, o.tube, o.rseg ?? 12, o.tseg ?? 40), mat(o.color))
// 齿轮（平顶梯形齿 + 中心轴孔 + 边缘倒角，盘面法向 z）
const gear = (o) => {
  const teeth = o.teeth ?? 14
  const thick = o.thick ?? 0.18
  const pitchR = o.r
  const tipR = pitchR + pitchR * 0.16
  const rootR = pitchR - pitchR * 0.06
  const step = (Math.PI * 2) / teeth
  const flank = step * 0.16
  const topHalf = step * 0.12
  const shape = new THREE.Shape()
  for (let i = 0; i < teeth; i += 1) {
    const a = i * step
    const a0 = a
    const a1 = a + flank
    const a2 = a + step / 2 - topHalf
    const a3 = a + step / 2 + topHalf
    const a4 = a + step - flank
    if (i === 0) shape.moveTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR)
    else shape.lineTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR)
    shape.lineTo(Math.cos(a1) * rootR, Math.sin(a1) * rootR)
    shape.lineTo(Math.cos(a2) * tipR, Math.sin(a2) * tipR)
    shape.lineTo(Math.cos(a3) * tipR, Math.sin(a3) * tipR)
    shape.lineTo(Math.cos(a4) * rootR, Math.sin(a4) * rootR)
  }
  shape.closePath()
  const hole = new THREE.Path()
  hole.absarc(0, 0, pitchR * 0.24, 0, Math.PI * 2, true)
  shape.holes.push(hole)
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: thick * 0.14,
    bevelSize: thick * 0.12,
    curveSegments: 2,
  })
  geo.translate(0, 0, -thick / 2)
  return new THREE.Mesh(geo, mat(o.color))
}
// 螺旋叶片：若干小片沿轴线螺旋排布（表示阿基米德螺旋 / 蜗杆）
const screw = (o) => {
  const g = new THREE.Group()
  const turns = o.turns ?? 2.5
  const seg = o.seg ?? 18
  const blades = Math.round(turns * seg)
  for (let i = 0; i <= blades; i += 1) {
    const t = i / blades
    const angle = t * Math.PI * 2 * turns
    const blade = new THREE.Mesh(new THREE.BoxGeometry(o.r * 1.9, o.blade ?? 0.14, o.r * 0.55), mat(o.color))
    blade.position.set(Math.cos(angle) * o.r, (t - 0.5) * o.len, Math.sin(angle) * o.r)
    blade.rotation.y = -angle
    g.add(blade)
  }
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(o.r * 0.28, o.r * 0.28, o.len, 24), mat(o.color))
  g.add(shaft)
  return g
}
// 楔形（榫头）：用旋转的盒体近似
const wedge = (o) => {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(o.sx, o.sy, o.sz), mat(o.color))
  g.add(body)
  return g
}
// 长杆（带两端销孔 + 倒角，便于表示连杆/杠杆）
const lever = (o) => {
  const len = o.len
  const w = o.thick ?? 0.2
  const deep = o.deep ?? 0.2
  const holeR = w * 0.42
  const shape = new THREE.Shape()
  shape.moveTo(-len / 2, -w / 2)
  shape.lineTo(len / 2, -w / 2)
  shape.lineTo(len / 2, w / 2)
  shape.lineTo(-len / 2, w / 2)
  shape.closePath()
  const h1 = new THREE.Path()
  h1.absarc(-len / 2 + holeR * 1.5, 0, holeR, 0, Math.PI * 2, true)
  const h2 = new THREE.Path()
  h2.absarc(len / 2 - holeR * 1.5, 0, holeR, 0, Math.PI * 2, true)
  shape.holes.push(h1, h2)
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: deep,
    bevelEnabled: true,
    bevelThickness: deep * 0.15,
    bevelSize: deep * 0.12,
    curveSegments: 2,
  })
  geo.translate(0, 0, -deep / 2)
  return new THREE.Mesh(geo, mat(o.color))
}
// 圆环板（内齿圈 / 外圈）
const ring = (o) =>
  new THREE.Mesh(new THREE.CylinderGeometry(o.r, o.r, o.thick ?? 0.2, 48, 1, true), mat(o.color))

const SHAPES = { box, cylinder, sphere, cone, torus, gear, screw, wedge, lever, ring }

/* ============================ 24 个模型 ============================ */
// 配色：沉稳金属色系（银灰/钢蓝/暗金/枪灰/红铜/青绿/暗紫）
const C = {
  frame: 0x8e99a6,
  gear: 0x3f8fb0,
  lever: 0xc78d3a,
  weight: 0x3a4452,
  slider: 0xb06e3e,
  screw: 0x3fae94,
  box: 0x9a968e,
  cam: 0x8a6aa6,
  wood: 0xb08755,
  bronze: 0xb07f4a,
  metal: 0x9aa7b5,
}

const MODELS = {
  /* ---------------- 中国传统机械 ---------------- */
  'ch-1': {
    name: '榫卯结构',
    parts: [
      { name: '榫头（凸）', shape: 'box', color: C.wood, sx: 0.8, sy: 0.5, sz: 0.5, pos: [0.4, 0, 0], explode: [1, 0, 0] },
      { name: '卯眼件（凹）', shape: 'box', color: C.bronze, sx: 1.4, sy: 0.7, sz: 0.6, pos: [-0.5, 0, 0], explode: [-1, 0, 0] },
    ],
  },
  'ch-2': {
    name: '桔槔与辘轳',
    parts: [
      { name: '支架', shape: 'box', color: C.frame, sx: 0.16, sy: 1.6, sz: 0.16, pos: [0, 0.8, 0] },
      { name: '横杆（杠杆）', shape: 'lever', color: C.lever, len: 2.6, pos: [0, 1.6, 0], explode: [0, 1, 0] },
      { name: '配重', shape: 'box', color: C.weight, sx: 0.5, sy: 0.5, sz: 0.4, pos: [-1.1, 1.6, 0], explode: [-1, 0.5, 0] },
      { name: '水桶', shape: 'cylinder', color: C.metal, r: 0.28, h: 0.4, pos: [1.1, 1.35, 0], explode: [1, -0.5, 0] },
      { name: '辘轳卷轴', shape: 'cylinder', color: C.gear, r: 0.3, h: 0.8, axis: 'z', pos: [0, 0.2, -1.2], explode: [0, 0, -1] },
    ],
  },
  'ch-3': {
    name: '指南车',
    parts: [
      { name: '车身', shape: 'box', color: C.box, sx: 1.6, sy: 0.5, sz: 1.0, pos: [0, 0.25, 0], explode: [0, 1, 0] },
      { name: '左车轮', shape: 'cylinder', color: C.metal, r: 0.5, h: 0.14, axis: 'x', pos: [-0.5, 0, 0], explode: [-1, 0, 0] },
      { name: '右车轮', shape: 'cylinder', color: C.metal, r: 0.5, h: 0.14, axis: 'x', pos: [0.5, 0, 0], explode: [1, 0, 0] },
      { name: '差动齿轮组', shape: 'gear', color: C.gear, r: 0.42, teeth: 10, pos: [0, 0.7, 0], explode: [0, 1, 0] },
      { name: '指向木人', shape: 'cylinder', color: C.bronze, r: 0.14, h: 0.5, pos: [0, 1.2, 0], explode: [0, 1.6, 0] },
    ],
  },
  'ch-4': {
    name: '记里鼓车',
    parts: [
      { name: '车身', shape: 'box', color: C.box, sx: 1.6, sy: 0.5, sz: 1.0, pos: [0, 0.25, 0], explode: [0, 1, 0] },
      { name: '车轮', shape: 'cylinder', color: C.metal, r: 0.5, h: 0.14, axis: 'x', pos: [0, 0, 0], explode: [0, -1, 0] },
      { name: '减速齿轮', shape: 'gear', color: C.gear, r: 0.34, teeth: 9, pos: [0, 0.75, 0], explode: [0, 1, 0] },
      { name: '凸轮拨子', shape: 'cylinder', color: C.cam, r: 0.18, h: 0.1, axis: 'z', pos: [0.2, 1.15, 0], explode: [0.5, 0.5, 0] },
      { name: '击鼓木人', shape: 'cylinder', color: C.bronze, r: 0.13, h: 0.45, pos: [0, 1.5, 0], explode: [0, 1.6, 0] },
    ],
  },
  'ch-5': {
    name: '水运仪象台',
    parts: [
      { name: '台体', shape: 'box', color: C.box, sx: 1.4, sy: 1.2, sz: 1.0, pos: [0, 0.6, 0] },
      { name: '枢轮（水轮）', shape: 'gear', color: C.gear, r: 0.6, teeth: 12, pos: [0, 0.4, 0.5], explode: [0, 0, 1] },
      { name: '水斗', shape: 'box', color: C.metal, sx: 0.22, sy: 0.28, sz: 0.22, pos: [0.6, 0.5, 0.55], explode: [1, 0.2, 0.5] },
      { name: '天衡（擒纵杠杆）', shape: 'lever', color: C.lever, len: 1.4, pos: [0, 1.4, 0.1], explode: [0, 1, 0] },
      { name: '浑象（天球）', shape: 'sphere', color: C.bronze, r: 0.4, pos: [0, 1.9, -0.2], explode: [0, 1.6, 0] },
    ],
  },
  'ch-6': {
    name: '龙骨水车',
    parts: [
      { name: '水槽', shape: 'box', color: C.box, sx: 0.5, sy: 1.8, sz: 0.5, pos: [0, 0.9, 0], explode: [0, 0, 1] },
      { name: '上链轮', shape: 'cylinder', color: C.gear, r: 0.3, h: 0.4, axis: 'z', pos: [0, 1.7, 0], explode: [0, 1, 0] },
      { name: '下链轮', shape: 'cylinder', color: C.gear, r: 0.3, h: 0.4, axis: 'z', pos: [0, 0.1, 0], explode: [0, -1, 0] },
      { name: '刮板', shape: 'box', color: C.wood, sx: 0.4, sy: 0.12, sz: 0.3, pos: [0, 0.7, 0], explode: [0, 0, 1] },
      { name: '摇把', shape: 'lever', color: C.lever, len: 0.6, pos: [0.45, 1.7, 0], explode: [1, 0.5, 0] },
    ],
  },
  'ch-7': {
    name: '水排',
    parts: [
      { name: '水轮', shape: 'gear', color: C.gear, r: 0.5, teeth: 12, pos: [0, -0.5, 0] },
      { name: '曲柄', shape: 'cylinder', color: C.cam, r: 0.14, h: 0.3, axis: 'z', pos: [0.3, -0.2, 0], explode: [0.5, 0, 0] },
      { name: '连杆', shape: 'lever', color: C.lever, len: 1.0, pos: [0.6, 0.2, 0], explode: [0.5, 0.5, 0] },
      { name: '排扇', shape: 'box', color: C.box, sx: 0.7, sy: 0.7, sz: 0.14, pos: [1.0, 0.6, 0], explode: [1, 0, 0] },
    ],
  },
  'ch-8': {
    name: '候风地动仪',
    parts: [
      { name: '仪体（尊形）', shape: 'cylinder', color: C.bronze, r: 0.7, r2: 0.5, h: 1.0, pos: [0, 0.5, 0] },
      { name: '都柱（惯性摆）', shape: 'cylinder', color: C.metal, r: 0.1, h: 1.2, pos: [0, 0.8, 0], explode: [0, 1, 0] },
      { name: '八道杠杆', shape: 'lever', color: C.lever, len: 0.8, pos: [0.5, 0.3, 0], explode: [1, 0, 0] },
      { name: '龙首（吐丸）', shape: 'cone', color: C.gear, r: 0.16, h: 0.4, axis: 'z', pos: [0.8, 0.9, 0], explode: [1, 0.5, 0] },
    ],
  },
  'ch-9': {
    name: '被中香炉',
    parts: [
      { name: '外壳', shape: 'sphere', color: C.bronze, r: 0.8, pos: [0, 0, 0] },
      { name: '外环', shape: 'torus', color: C.gear, r: 0.6, tube: 0.05, pos: [0, 0, 0], explode: [0, 0, 1] },
      { name: '内环', shape: 'torus', color: C.lever, r: 0.42, tube: 0.05, rot: [Math.PI / 2, 0, 0], pos: [0, 0, 0], explode: [0, 1, 0] },
      { name: '炉体（常平）', shape: 'cylinder', color: C.cam, r: 0.22, h: 0.3, pos: [0, 0, 0], explode: [0, 1.2, 0] },
    ],
  },
  'ch-10': {
    name: '弩机',
    parts: [
      { name: '机匣（郭）', shape: 'box', color: C.bronze, sx: 0.9, sy: 0.4, sz: 0.4, pos: [0, 0, 0] },
      { name: '牙（挂弦钩）', shape: 'box', color: C.metal, sx: 0.3, sy: 0.35, sz: 0.18, pos: [0.2, 0.3, 0], explode: [0.3, 1, 0] },
      { name: '钩心（杠杆）', shape: 'lever', color: C.lever, len: 0.5, pos: [-0.1, 0.15, 0], explode: [0, 1, 0] },
      { name: '悬刀（扳机）', shape: 'lever', color: C.cam, len: 0.5, pos: [-0.2, -0.3, 0], explode: [0, -1, 0] },
    ],
  },
  'ch-11': {
    name: '双动活塞风箱',
    parts: [
      { name: '木箱', shape: 'box', color: C.wood, sx: 1.4, sy: 0.6, sz: 0.6, pos: [0, 0, 0] },
      { name: '活塞', shape: 'box', color: C.slider, sx: 0.16, sy: 0.5, sz: 0.5, pos: [0, 0, 0], explode: [1, 0, 0] },
      { name: '推拉杆', shape: 'lever', color: C.lever, len: 1.0, pos: [0.6, 0, 0], explode: [1, 0, 0] },
      { name: '进风活门', shape: 'box', color: C.gear, sx: 0.18, sy: 0.22, sz: 0.06, pos: [-0.4, 0.3, 0.3], explode: [0, 1, 0] },
      { name: '出风口活门', shape: 'box', color: C.cam, sx: 0.14, sy: 0.18, sz: 0.06, pos: [0.5, -0.2, 0.3], explode: [1, -0.5, 0] },
    ],
  },
  'ch-12': {
    name: '抛石机',
    parts: [
      { name: '炮架', shape: 'box', color: C.frame, sx: 0.16, sy: 1.4, sz: 0.16, pos: [-0.3, 0.7, 0] },
      { name: '横轴', shape: 'cylinder', color: C.metal, r: 0.1, h: 0.7, axis: 'z', pos: [-0.3, 1.4, 0] },
      { name: '炮梢（杠杆）', shape: 'lever', color: C.lever, len: 2.4, pos: [-0.2, 1.45, 0], explode: [0.2, 1, 0] },
      { name: '配重', shape: 'box', color: C.weight, sx: 0.5, sy: 0.5, sz: 0.4, pos: [-1.2, 1.35, 0], explode: [-1, 0.5, 0] },
      { name: '甩兜', shape: 'cylinder', color: C.bronze, r: 0.16, h: 0.24, pos: [1.0, 1.7, 0], explode: [1, 0.6, 0] },
    ],
  },

  /* ---------------- 西方经典机械 ---------------- */
  'we-1': {
    name: '阿基米德螺旋',
    parts: [
      { name: '倾斜管道', shape: 'cylinder', color: C.metal, r: 0.5, h: 1.8, axis: 'z', rot: [0, 0, 0.35], pos: [0, 0, 0], explode: [0, 0, 1] },
      { name: '螺旋叶片', shape: 'screw', color: C.screw, r: 0.46, len: 1.8, turns: 2.5, seg: 7, pos: [0, 0, 0], explode: [0, 0, 1.2] },
    ],
  },
  'we-2': {
    name: '四杆机构',
    parts: [
      { name: '机架', shape: 'box', color: C.frame, sx: 1.6, sy: 0.14, sz: 0.2, pos: [0, -0.7, 0] },
      { name: '曲柄', shape: 'lever', color: C.gear, len: 0.8, pos: [-0.4, -0.3, 0], explode: [-0.5, 0, 0] },
      { name: '连杆', shape: 'lever', color: C.lever, len: 1.2, rot: [0, 0, 0.4], pos: [0.2, 0.15, 0], explode: [0, 1, 0] },
      { name: '摇杆', shape: 'lever', color: C.cam, len: 0.9, rot: [0, 0, -0.5], pos: [0.7, -0.4, 0], explode: [0.5, 0, 0] },
    ],
  },
  'we-3': {
    name: '曲柄滑块机构',
    parts: [
      { name: '导路', shape: 'box', color: C.frame, sx: 1.8, sy: 0.1, sz: 0.22, pos: [0.3, 0.5, 0] },
      { name: '曲柄', shape: 'lever', color: C.gear, len: 0.7, pos: [-0.6, -0.2, 0], explode: [-0.5, 0, 0] },
      { name: '连杆', shape: 'lever', color: C.lever, len: 1.1, rot: [0, 0, 0.4], pos: [0, 0.1, 0], explode: [0, 1, 0] },
      { name: '滑块', shape: 'box', color: C.slider, sx: 0.3, sy: 0.3, sz: 0.3, pos: [0.7, 0.5, 0], explode: [1, 0, 0] },
    ],
  },
  'we-4': {
    name: '凸轮机构',
    parts: [
      { name: '凸轮', shape: 'cylinder', color: C.cam, r: 0.4, h: 0.2, axis: 'z', pos: [0, 0, 0] },
      { name: '从动件（顶杆）', shape: 'lever', color: C.lever, len: 1.2, pos: [0, 0.7, 0], explode: [0, 1, 0] },
      { name: '弹簧', shape: 'torus', color: C.gear, r: 0.18, tube: 0.03, rot: [Math.PI / 2, 0, 0], pos: [0, 0.45, 0], explode: [0, 1, 0] },
    ],
  },
  'we-5': {
    name: '齿轮与轮系',
    parts: [
      { name: '主动大齿轮', shape: 'gear', color: C.gear, r: 0.5, teeth: 12, pos: [-0.55, 0, 0], explode: [-1, 0, 0] },
      { name: '从动小齿轮', shape: 'gear', color: C.lever, r: 0.32, teeth: 8, pos: [0.35, 0, 0], explode: [1, 0, 0] },
      { name: '轴', shape: 'cylinder', color: C.metal, r: 0.06, h: 0.7, axis: 'z', pos: [-0.55, 0, 0], explode: [0, 0, 1] },
    ],
  },
  'we-6': {
    name: '蜗轮蜗杆',
    parts: [
      { name: '蜗杆（螺旋）', shape: 'screw', color: C.screw, r: 0.3, len: 1.0, turns: 3, seg: 6, rot: [0, 0, Math.PI / 2], pos: [0, 0.35, 0], explode: [0, 1, 0] },
      { name: '蜗轮', shape: 'gear', color: C.gear, r: 0.4, teeth: 12, pos: [0, -0.1, 0], explode: [0, -1, 0] },
    ],
  },
  'we-7': {
    name: '行星轮系与差速器',
    parts: [
      { name: '内齿圈', shape: 'ring', color: C.frame, r: 0.75, thick: 0.16, rot: [Math.PI / 2, 0, 0], pos: [0, 0, 0], explode: [0, 0, 1] },
      { name: '太阳轮', shape: 'gear', color: C.lever, r: 0.32, teeth: 10, pos: [0, 0, 0], explode: [0, 0, 0.6] },
      { name: '行星轮', shape: 'gear', color: C.gear, r: 0.2, teeth: 7, pos: [0.5, 0, 0], explode: [1, 0, 0] },
      { name: '行星架', shape: 'lever', color: C.cam, len: 0.9, pos: [0, 0, -0.08], explode: [0, 0, 0.8] },
    ],
  },
  'we-8': {
    name: '棘轮机构',
    parts: [
      { name: '棘轮', shape: 'gear', color: C.gear, r: 0.45, teeth: 12, pos: [0, 0, 0] },
      { name: '驱动棘爪', shape: 'lever', color: C.lever, len: 0.6, rot: [0, 0, 0.6], pos: [0.35, 0.35, 0], explode: [0.5, 0.5, 0] },
      { name: '止动爪', shape: 'lever', color: C.cam, len: 0.5, rot: [0, 0, -0.7], pos: [0.3, -0.4, 0], explode: [0.5, -0.5, 0] },
    ],
  },
  'we-9': {
    name: '槽轮机构',
    parts: [
      { name: '主动拨盘', shape: 'cylinder', color: C.lever, r: 0.4, h: 0.16, axis: 'z', pos: [-0.6, 0, 0], explode: [-1, 0, 0] },
      { name: '圆销', shape: 'cylinder', color: C.cam, r: 0.08, h: 0.3, axis: 'z', pos: [-0.6, 0.3, 0.05], explode: [-0.5, 0.5, 0] },
      { name: '从动槽轮', shape: 'gear', color: C.gear, r: 0.5, teeth: 4, pos: [0.45, 0, 0], explode: [1, 0, 0] },
    ],
  },
  'we-10': {
    name: '万向节',
    parts: [
      { name: '输入轴', shape: 'cylinder', color: C.metal, r: 0.1, h: 0.9, axis: 'x', pos: [-0.55, 0, 0], explode: [-1, 0, 0] },
      { name: '十字轴', shape: 'box', color: C.gear, sx: 0.44, sy: 0.08, sz: 0.08, pos: [0, 0, 0], explode: [0, 0, 1] },
      { name: '输出轴（成角）', shape: 'cylinder', color: C.metal, r: 0.1, h: 0.9, axis: 'x', rot: [0, 0, 0.4], pos: [0.55, 0.25, 0], explode: [1, 0, 0] },
    ],
  },
  'we-11': {
    name: '直线机构',
    parts: [
      { name: '机架', shape: 'box', color: C.frame, sx: 0.5, sy: 0.12, sz: 0.14, pos: [-0.7, -0.5, 0] },
      { name: '连杆 A', shape: 'lever', color: C.gear, len: 0.9, rot: [0, 0, 0.5], pos: [-0.3, -0.2, 0], explode: [-0.3, 0.5, 0] },
      { name: '连杆 B', shape: 'lever', color: C.lever, len: 0.9, rot: [0, 0, -0.5], pos: [0.3, -0.2, 0], explode: [0.3, 0.5, 0] },
      { name: '输出点', shape: 'sphere', color: C.cam, r: 0.1, pos: [0, 0.4, 0], explode: [0, 1, 0] },
    ],
  },
  'we-12': {
    name: '擒纵机构',
    parts: [
      { name: '擒纵轮', shape: 'gear', color: C.gear, r: 0.42, teeth: 15, pos: [0, -0.4, 0] },
      { name: '擒纵叉', shape: 'lever', color: C.lever, len: 0.7, rot: [0, 0, 0.5], pos: [0, 0.15, 0], explode: [0, 0.5, 0] },
      { name: '摆轮', shape: 'torus', color: C.bronze, r: 0.32, tube: 0.05, pos: [0, 0.55, 0], explode: [0, 1, 0] },
      { name: '游丝', shape: 'torus', color: C.screw, r: 0.16, tube: 0.02, rot: [Math.PI / 2, 0, 0], pos: [0, 0.55, 0.05], explode: [0, 1.2, 0] },
    ],
  },
}

export const MECH_MODEL_IDS = Object.keys(MODELS)

export const getMechModelDef = (mechId) => MODELS[mechId] || null

export const getMechModelName = (mechId) => MODELS[mechId]?.name || ''

/* ============================ 构建模型 ============================ */
/** 爆炸散开距离（模型坐标单位） */
export const EXPLODE_DIST = 0.62

/**
 * 构建某机械结构的 3D 模型。
 * @returns {THREE.Group} 包含全部零件 mesh；每个 mesh.userData = { partName, basePos, explodeDir }
 */
export function buildMechModel(mechId) {
  const def = MODELS[mechId]
  if (!def) return null
  const group = new THREE.Group()
  group.name = `mech-${mechId}`
  for (const part of def.parts) {
    const factory = SHAPES[part.shape]
    if (!factory) continue
    const mesh = factory(part)
    mesh.position.set(part.pos[0], part.pos[1], part.pos[2])
    if (part.rot) mesh.rotation.set(part.rot[0], part.rot[1], part.rot[2])
    const dir = part.explode || [0, 0, 0]
    const len = Math.hypot(dir[0], dir[1], dir[2]) || 1
    mesh.userData = {
      partName: part.name,
      basePos: [part.pos[0], part.pos[1], part.pos[2]],
      explodeDir: [dir[0] / len, dir[1] / len, dir[2] / len],
    }
    mesh.name = part.name
    group.add(mesh)
  }
  return group
}
