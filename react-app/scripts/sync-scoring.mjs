// 把 Vite 构建产物 dist/ 镜像同步到 GitHub Pages 发布目录 ../scoring/。
// 由 package.json 的 postbuild 钩子调用，不需要手动 cp。
// 仅用 Node 内置 fs/path，零新增依赖。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '../dist')
const DEST = resolve(HERE, '../../scoring')

// GitHub Pages 可能手工放置的文件，镜像删除时保留。
const PRESERVE = new Set(['CNAME', '404.html', '.nojekyll'])

if (!existsSync(join(SRC, 'index.html'))) {
  console.error('[sync-scoring] 跳过：dist/index.html 不存在，请先运行 vite build')
  process.exit(1)
}

// 统计源目录文件数（含子目录）用于日志
function countFiles(dir, base = dir) {
  let n = 0
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) n += countFiles(p, base)
    else n += 1
  }
  return n
}

// 删除 DEST 中 SRC 已不存在的文件（保留 PRESERVE），并递归处理同名目录。
// 计数需在 rmSync 前完成——删除后 stat 已失效。
function pruneWithCount(destDir, srcDir, rel = '') {
  if (!existsSync(destDir)) return 0
  let removed = 0
  for (const name of readdirSync(destDir)) {
    if (!rel && PRESERVE.has(name)) continue
    const relPath = join(rel, name)
    const srcPath = join(srcDir, relPath)
    const destPath = join(destDir, name)
    if (!existsSync(srcPath)) {
      if (statSync(destPath).isDirectory()) removed += countFiles(destPath)
      else removed += 1
      rmSync(destPath, { recursive: true, force: true })
      continue
    }
    if (statSync(srcPath).isDirectory() && statSync(destPath).isDirectory()) {
      removed += pruneWithCount(destPath, srcPath, relPath)
    }
  }
  return removed
}

const removed = pruneWithCount(DEST, SRC)
mkdirSync(DEST, { recursive: true })
cpSync(SRC, DEST, { recursive: true, force: true })
const copied = countFiles(SRC)

console.log(`[sync-scoring] OK: ${copied} files synced to scoring/, ${removed} stale files removed`)
