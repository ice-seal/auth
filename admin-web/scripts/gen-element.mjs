#!/usr/bin/env node
/**
 * 生成 src/element-components.ts：只注册模板里实际用到的 Element Plus 组件。
 *
 * main.ts 里不用 app.use(ElementPlus)：那样会把整个组件库（一百多个组件）都注册进来，没用到的也进首屏的包。
 * 这里扫一遍 src 下所有 .vue 模板里的 <el-xxx> 标签和 v-loading 指令，生成一份只含用到的组件的注册表，
 * 打包时其余的被摇掉。样式仍然整份引入（element-plus/dist/index.css），所以主题覆盖的先后顺序不变。
 *
 * 不用手动维护：npm run dev / npm run build 开头都会跑这个脚本。开发时如果用了一个之前没用过的组件，
 * 重启一下 dev server 即可（脚本只在启动时跑）。
 *
 *   node scripts/gen-element.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'src')
const outFile = path.join(srcDir, 'element-components.ts')

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.vue')) out.push(p)
  }
  return out
}
const pascal = (kebab) =>
  kebab
    .split('-')
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join('')

const used = new Set()
let usesLoading = false
for (const file of walk(srcDir)) {
  const text = fs.readFileSync(file, 'utf8')
  for (const m of text.matchAll(/<(el-[a-z0-9]+(?:-[a-z0-9]+)*)[\s/>]/g)) used.add(pascal(m[1]))
  for (const m of text.matchAll(/<(El[A-Z][A-Za-z0-9]*)[\s/>]/g)) used.add(m[1])
  if (/\sv-loading[=\s>.]/.test(text)) usesLoading = true
}

// 确认每个名字在装好的 element-plus 里确实有导出，拼错的标签在这里就报出来，而不是等到运行时「组件解析失败」
const dts = path.join(root, 'node_modules', 'element-plus', 'es', 'component.mjs')
const known = fs.existsSync(dts) ? fs.readFileSync(dts, 'utf8') : ''
const names = [...used].sort()
const unknown = known ? names.filter((n) => !new RegExp(`\\b${n}\\b`).test(known)) : []
if (unknown.length) {
  console.error(`[gen-element] 模板里用了 element-plus 没有的组件：${unknown.join(', ')}`)
  process.exit(1)
}

const imports = [...names, ...(usesLoading ? ['vLoading'] : [])]
const text = `// 由 scripts/gen-element.mjs 生成（npm run dev / build 时自动更新），不要手改。
// 只注册模板里实际用到的 Element Plus 组件；脚本里直接 import 的（ElMessage、ElMessageBox、ElTableColumn…）不需要注册。
import type { App } from 'vue'
import {
${imports.map((n) => `  ${n},`).join('\n')}
} from 'element-plus'

const components = {
${names.map((n) => `  ${n},`).join('\n')}
}

export function installElementComponents(app: App): void {
  for (const [name, component] of Object.entries(components)) app.component(name, component)
${usesLoading ? "  app.directive('loading', vLoading)\n" : ''}}
`
if (!fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8') !== text) {
  fs.writeFileSync(outFile, text)
  console.log(
    `[gen-element] 已更新 src/element-components.ts（${names.length} 个组件${usesLoading ? ' + v-loading' : ''}）`,
  )
}
