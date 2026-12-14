// 把 Vite 构建产物 dist/ 同步到 GitHub Pages 发布目录 ../scoring/。
// 由 package.json 的 postbuild 钩子调用，不需要手动 cp。
// 仅用 Node 内置 fs/path，零新增依赖。
//
// 清理策略：scoring/.sync-manifest.json 记录上次由本脚本同步写入的文件清单。
// 下次同步只删除「在旧 manifest 中、且本次 dist 已不存在」的文件。
// 手工放进 scoring/ 的文件从不写入 manifest，因此不会被清理。
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '../dist')
const DEST = resolve(HERE, '../../scoring')
const MANIFEST = join(DEST, '.sync-manifest.json')
const MANIFEST_REL = '.sync-manifest.json'

if (!existsSync(join(SRC, 'index.html'))) {
  console.error('[sync-scoring] 跳过：dist/index.html 不存在，请先运行 vite build')
  process.exit(1)
}

// 递归列出目录下所有文件的相对路径（用 / 统一分隔符，跨平台一致）
function listFiles(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) listFiles(p, base, out)
    else out.push(relative(base, p).split(sep).join('/'))
  }
  return out
}

// 读取上次同步的清单；文件不存在（首次运行）或解析失败时视为空清单。
// 空清单意味着首次同步不删除任何文件——存量旧产物需人工核对后手动清理，
// 这是刻意的安全取舍：宁可多留一个死文件，也不误删手放内容。
let previous = []
if (existsSync(MANIFEST)) {
  try {
    const parsed = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    if (Array.isArray(parsed?.files)) previous = parsed.files
  } catch {
    console.warn('[sync-scoring] manifest 解析失败，本次不做任何清理')
    previous = []
  }
}

const current = listFiles(SRC)
const currentSet = new Set(current)

// 只删除上次由脚本写入、本次 dist 已不存在的陈旧产物
const stale = previous.filter((rel) => !currentSet.has(rel))
for (const rel of stale) {
  rmSync(join(DEST, ...rel.split('/')), { force: true })
}

// 写入本次清单 + 同步文件
mkdirSync(DEST, { recursive: true })
writeFileSync(MANIFEST, JSON.stringify({ files: current }, null, 2) + '\n')
cpSync(SRC, DEST, { recursive: true, force: true })

console.log(`[sync-scoring] OK: ${current.length} files synced to scoring/, ${stale.length} stale artifacts removed`)

// 列出 scoring/ 中不属于本次同步、也不在 manifest 中的文件——即手工放置内容
const manual = listFiles(DEST).filter((rel) => rel !== MANIFEST_REL && !currentSet.has(rel) && !previous.includes(rel))
if (manual.length) console.log(`[sync-scoring] preserved ${manual.length} manual files: ${manual.join(', ')}`)
