import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 依赖白名单：动画只允许 GSAP，3D 只允许原生 three，禁止引入 React 生态
const FORBIDDEN = [/^react($|-)/, /^react-dom$/, /^framer-motion$/, /^@react-three\//]

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
const offenders = names.filter((name) => FORBIDDEN.some((rule) => rule.test(name)))

if (offenders.length) {
  console.error(`[deps:check] 发现被禁止的 React 生态依赖：${offenders.join(', ')}`)
  process.exit(1)
}

console.log(`[deps:check] 依赖白名单校验通过（共 ${names.length} 个依赖）`)
