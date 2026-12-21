/**
 * 一条命令跑全部门禁（`pnpm verify`）：按顺序跑 `generate:typert` → `typecheck` → `test` → `build`
 * → `verify:install` → `lint:wiki`，**任何一段非 0 就停**，最后打一张结果清单。
 *
 * 为什么再加一条：这些门禁本来就各有一条命令（见 `AGENTS.md#命令`），但验收 / 发布时要一条一条抄。
 * 本脚本只做编排，不复制任何判定——每一步都是仓库既有脚本，退出码原样透传（不改写、不重试）。
 *
 * 退出码：全绿 0；某一段非 0 是 1（清单里会指出是哪一段、退出码多少）；命令没跑成（`pnpm` 不可用 / 定位不到仓库根）是 2。
 *
 * 集成用例在哪：`tests/integration/`（跨卡的四条：双 preset 完整链路 / 飞书回调 mock / 租约回收与重启恢复 /
 * 改 `rolePreset` 后派发跟着变），另有 `tests/config.spec.ts`（配置 schema 与默认值）、
 * `tests/im-feishu.spec.ts`（飞书客户端超时与错误）；它们都跑在 `pnpm test` 这一段里。
 */
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** 门禁清单（顺序即依赖顺序：`build` 会先 clean 再生成，所以 `verify:install` 排在它后面）。 */
export const VERIFY_STEPS = [
  { script: 'generate:typert', why: '官方 Typert 生成产物（lib/typert.*）要能产出' },
  { script: 'typecheck', why: '四份 tsconfig 全 --noEmit 无 error TS' },
  { script: 'test', why: 'vitest 全量（含 tests/integration 跨卡集成用例）' },
  { script: 'build', why: 'dist-server/ + dist-client/client.js + lib/typert.* 都产出' },
  { script: 'verify:install', why: '包内资产与客户端 / Typert 接线自检' },
  { script: 'lint:wiki', why: '知识库结构四项' },
]

/** 命令没跑成（退出码 2）。 */
class CommandError extends Error {}

const messageOf = (error) => (error instanceof Error ? error.message : String(error))

/** 仓库根：脚本自身位置的上一级，不看 process.cwd()。 */
function resolveRepoRoot() {
  let root
  try {
    root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  } catch (error) {
    throw new CommandError('定位不到仓库根：' + messageOf(error))
  }
  try {
    if (!statSync(root).isDirectory()) throw new Error('不是目录：' + root)
  } catch (error) {
    throw new CommandError('仓库根不可用：' + messageOf(error))
  }
  return root
}

/**
 * 跑一段门禁，返回退出码（不等 0 也不抛）。
 *
 * `pnpm` 取自 `process.env.npm_execpath` 不可靠（可能没有），这里直接依赖 PATH 上的 `pnpm`；
 * 找不到命令（`error.code === 'ENOENT'`）按「命令没跑成」抛 2。
 */
function runStep(root, script) {
  const result = spawnSync('pnpm', ['run', script], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  })
  if (result.error !== undefined) {
    throw new CommandError('跑不起来 `pnpm run ' + script + '`：' + messageOf(result.error))
  }
  if (typeof result.status !== 'number') {
    throw new CommandError('『' + script + '』没有退出码（被信号终止？signal=' + String(result.signal) + '）')
  }
  return result.status
}

/** 按顺序跑全部门禁，返回结果清单。 */
function runVerify(root) {
  const results = []
  for (const step of VERIFY_STEPS) {
    console.log('\n[verify] ── pnpm ' + step.script + '（' + step.why + '）')
    const code = runStep(root, step.script)
    results.push({ script: step.script, code })
    if (code !== 0) {
      console.error('[verify] ✗ pnpm ' + step.script + ' 退出码 ' + code + '：后面的门禁不再跑')
      break
    }
  }
  return results
}

function formatReport(root, results) {
  const lines = ['', '[verify] 结果清单：']
  for (const step of VERIFY_STEPS) {
    const done = results.find((row) => row.script === step.script)
    const mark = done === undefined ? '未跑' : done.code === 0 ? 'exit 0' : 'exit ' + done.code
    lines.push('  - pnpm ' + step.script + ' → ' + mark + '（' + step.why + '）')
  }
  const failed = results.find((row) => row.code !== 0)
  if (failed !== undefined) {
    lines.push('  失败段：pnpm ' + failed.script + '（退出码 ' + failed.code + '）')
    return lines
  }
  if (results.length === VERIFY_STEPS.length) {
    lines.push('  全部通过：' + VERIFY_STEPS.length + ' 段门禁都是 exit 0')
    lines.push('  集成用例：tests/integration/（双 preset 链路 / 飞书回调 mock / 租约回收与重启恢复 / rolePreset 变化）')
    lines.push('  仓库根：' + root)
  }
  return lines
}

function main(argv) {
  if (argv.length > 0) {
    console.error('[verify] 不接受参数（每次全量跑六段门禁）：' + argv.join(' '))
    return 2
  }
  try {
    const root = resolveRepoRoot()
    const results = runVerify(root)
    for (const line of formatReport(root, results)) console.log(line)
    return results.some((row) => row.code !== 0) ? 1 : 0
  } catch (error) {
    console.error('[verify] 命令没跑成：' + messageOf(error))
    return 2
  }
}

process.exitCode = main(process.argv.slice(2))
