/**
 * 资源搬运脚本：把 `tsc` 不会产出的资源带进 `dist-server/`。
 *
 * 1. 仓库根的 `cordis.patch.yml` 复制到 `dist-server/cordis.patch.yml`；
 * 2. `src/**` 下的 Markdown（人设等）按原相对路径复制，保证编译态路径语义一致。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'src')
const outDir = path.join(root, 'dist-server')

const ASSET_EXTENSIONS = new Set(['.md'])

function collectAssets(dir) {
  const results = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry)
    if (statSync(abs).isDirectory()) {
      results.push(...collectAssets(abs))
    } else if (ASSET_EXTENSIONS.has(path.extname(entry))) {
      results.push(path.relative(srcDir, abs))
    }
  }
  return results
}

function copyAssetIdempotent(from, to) {
  mkdirSync(path.dirname(to), { recursive: true })
  const content = readFileSync(from)
  const tmp = `${to}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, content)
    renameSync(tmp, to)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* ignore cleanup failure */
    }
    throw err
  }
}

mkdirSync(outDir, { recursive: true })

let count = 0
for (const rel of collectAssets(srcDir)) {
  const from = path.join(srcDir, rel)
  const to = path.join(outDir, rel)
  copyAssetIdempotent(from, to)
  console.log(`[dsh-dev-company] ${path.relative(root, from)} -> ${path.relative(root, to)}`)
  count += 1
}

const patch = path.join(root, 'cordis.patch.yml')
if (existsSync(patch)) {
  const to = path.join(outDir, 'cordis.patch.yml')
  copyAssetIdempotent(patch, to)
  console.log(`[dsh-dev-company] cordis.patch.yml -> ${path.relative(root, to)}`)
  count += 1
}

console.log(`[dsh-dev-company] 共搬运 ${count} 个资源文件到 dist-server/`)
