import { cp, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 把 three 自带的 Draco / Basis 解码器同步到 public/，供 3D 加载器按相对路径访问
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const libs = resolve(root, 'node_modules/three/examples/jsm/libs')

const jobs = [
  { from: resolve(libs, 'draco/gltf'), to: resolve(root, 'public/draco'), label: 'Draco(glTF)' },
  { from: resolve(libs, 'basis'), to: resolve(root, 'public/basis'), label: 'Basis(KTX2)' },
]

for (const job of jobs) {
  if (!existsSync(job.from)) {
    console.warn(`[sync-decoders] 跳过 ${job.label}：未找到 ${job.from}，请先安装 three`)
    continue
  }
  await rm(job.to, { recursive: true, force: true })
  await mkdir(job.to, { recursive: true })
  await cp(job.from, job.to, {
    recursive: true,
    filter: (src) => !src.endsWith('README.md'),
  })
  console.log(`[sync-decoders] ${job.label} -> ${job.to}`)
}
