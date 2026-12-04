import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 生成案例「蜂巢夹层的高比刚度壁板」的演示模型（GLB，非 Draco）
// 结构：上/下薄面板 + 六边形蜂窝芯，单位约为米
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'public/models')
const outFile = resolve(outDir, 'honeycomb-panel.glb')

const W = 1.2
const D = 0.8
const SKIN_T = 0.02
const CORE_H = 0.12
const SKIN_Y = CORE_H / 2 + SKIN_T / 2
const HEX_R = 0.08
const DX = Math.sqrt(3) * HEX_R
const DZ = 1.5 * HEX_R
const BOUND_X = 0.42
const BOUND_Z = 0.27

const meshes = {
  topSkin: { positions: [], normals: [] },
  core: { positions: [], normals: [] },
  bottomSkin: { positions: [], normals: [] },
}

const quad = (target, a, b, c, d, normal) => {
  for (const p of [a, b, c, a, c, d]) {
    target.positions.push(p[0], p[1], p[2])
    target.normals.push(normal[0], normal[1], normal[2])
  }
}

const addBox = (target, cx, cy, cz, sx, sy, sz) => {
  const x0 = cx - sx / 2
  const x1 = cx + sx / 2
  const y0 = cy - sy / 2
  const y1 = cy + sy / 2
  const z0 = cz - sz / 2
  const z1 = cz + sz / 2
  quad(target, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0])
  quad(target, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0])
  quad(target, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0])
  quad(target, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0])
  quad(target, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1])
  quad(target, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1])
}

const addHexPrism = (target, cx, cz, radius, height) => {
  const half = height / 2
  const ring = (y) =>
    Array.from({ length: 6 }, (_, k) => {
      const angle = Math.PI / 6 + (k * Math.PI) / 3
      return [cx + Math.cos(angle) * radius, y, cz + Math.sin(angle) * radius]
    })
  const bottom = ring(-half)
  const top = ring(half)
  for (let k = 0; k < 6; k += 1) {
    const next = (k + 1) % 6
    const b1 = bottom[k]
    const b2 = bottom[next]
    const t1 = top[k]
    const t2 = top[next]
    // 外法向：由角平分线方向确定
    const mid = Math.PI / 6 + ((k + 0.5) * Math.PI) / 3
    const normal = [Math.cos(mid), 0, Math.sin(mid)]
    quad(target, b1, t1, t2, b2, normal)
  }
}

// 面板
addBox(meshes.topSkin, 0, SKIN_Y, 0, W, SKIN_T, D)
addBox(meshes.bottomSkin, 0, -SKIN_Y, 0, W, SKIN_T, D)

// 蜂窝芯
let row = 0
for (let z = -BOUND_Z; z <= BOUND_Z + 1e-9; z += DZ, row += 1) {
  const shift = row % 2 ? DX / 2 : 0
  for (let x = -BOUND_X + shift; x <= BOUND_X + 1e-9; x += DX) {
    addHexPrism(meshes.core, x, z, HEX_R, CORE_H)
  }
}

// 组装 GLB：JSON chunk + BIN chunk
const parts = []
const bufferViews = []
const accessors = []
let offset = 0

const addAccessor = (values) => {
  if (offset % 4) {
    const pad = 4 - (offset % 4)
    parts.push(Buffer.alloc(pad))
    offset += pad
  }
  const data = Buffer.from(Float32Array.from(values).buffer)
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target: 34962 })
  const count = values.length / 3
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < values.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const v = values[i + axis]
      if (v < min[axis]) min[axis] = v
      if (v > max[axis]) max[axis] = v
    }
  }
  accessors.push({
    bufferView: bufferViews.length - 1,
    componentType: 5126,
    count,
    type: 'VEC3',
    min,
    max,
  })
  parts.push(data)
  offset += data.length
  return accessors.length - 1
}

const accessorIndex = {
  topSkin: [addAccessor(meshes.topSkin.positions), addAccessor(meshes.topSkin.normals)],
  core: [addAccessor(meshes.core.positions), addAccessor(meshes.core.normals)],
  bottomSkin: [addAccessor(meshes.bottomSkin.positions), addAccessor(meshes.bottomSkin.normals)],
}

const rawBin = Buffer.concat(parts)
const gltf = {
  asset: { version: '2.0', generator: 'AIMech build-demo-model.mjs' },
  scene: 0,
  scenes: [{ nodes: [0, 1, 2] }],
  nodes: [
    { name: 'topSkin', mesh: 0 },
    { name: 'core', mesh: 1 },
    { name: 'bottomSkin', mesh: 2 },
  ],
  meshes: [
    { name: 'topSkin', primitives: [{ attributes: { POSITION: accessorIndex.topSkin[0], NORMAL: accessorIndex.topSkin[1] }, material: 0 }] },
    { name: 'core', primitives: [{ attributes: { POSITION: accessorIndex.core[0], NORMAL: accessorIndex.core[1] }, material: 1 }] },
    { name: 'bottomSkin', primitives: [{ attributes: { POSITION: accessorIndex.bottomSkin[0], NORMAL: accessorIndex.bottomSkin[1] }, material: 0 }] },
  ],
  materials: [
    {
      name: 'aluminium-skin',
      pbrMetallicRoughness: {
        baseColorFactor: [0.72, 0.76, 0.78, 1],
        metallicFactor: 0.45,
        roughnessFactor: 0.35,
      },
    },
    {
      name: 'honeycomb-core',
      pbrMetallicRoughness: {
        baseColorFactor: [0.09, 0.48, 0.5, 1],
        metallicFactor: 0.2,
        roughnessFactor: 0.55,
      },
      doubleSided: true,
    },
  ],
  buffers: [{ byteLength: rawBin.length }],
  bufferViews,
  accessors,
}

const jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8')
const jsonPad = (4 - (jsonBuf.length % 4)) % 4
const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)])
const binPad = (4 - (rawBin.length % 4)) % 4
const binChunk = Buffer.concat([rawBin, Buffer.alloc(binPad, 0)])

const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length
const header = Buffer.alloc(12)
header.writeUInt32LE(0x46546c67, 0)
header.writeUInt32LE(2, 4)
header.writeUInt32LE(total, 8)
const jsonHeader = Buffer.alloc(8)
jsonHeader.writeUInt32LE(jsonChunk.length, 0)
jsonHeader.writeUInt32LE(0x4e4f534a, 4)
const binHeader = Buffer.alloc(8)
binHeader.writeUInt32LE(binChunk.length, 0)
binHeader.writeUInt32LE(0x004e4942, 4)

await mkdir(outDir, { recursive: true })
await writeFile(outFile, Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]))
console.log(`[build-demo-model] ${outFile} ${(total / 1024).toFixed(1)} KB，共 ${accessors[0].count + accessors[2].count + accessors[4].count} 顶点`)
