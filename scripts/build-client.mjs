/**
 * 客户端 bundle 构建（`pnpm build:client` / `pnpm build` 的一部分）：
 * 把 `src/client/index.tsx` 打成一个 **lazy-CJS factory** 脚本 `dist-client/client.js`。
 *
 * 为什么要包一层：DSH 的浏览器模块系统（`@deepseek-ai/dsh-client-modules` 浏览器半）在页面启动时
 * 只执行一次 bundle，执行时只做一件事——向 `window.__ModuleLoader__` 注册
 * `{ id: <包名>, factory }`；真正的模块体（包括 React 组件与 apply）在模块首次物化时才跑。
 * 所以产物必须是：
 *
 *   window.__ModuleLoader__.load({id:`<包名>`,factory:require=>{var module={exports:{}};var exports=module.exports;<CJS 体>;return module.exports}});
 *
 * 包名要与 package.json 的 `name` 一致（模块系统按包名 + `/client` 归并），`id` 里不能带 `/client` 后缀。
 * `require` 由模块系统提供：`react` 在共享平台模块表里（`PLATFORM_MODULES`），所以把它列为 external，
 * 不打进 bundle（打进会得到第二份 React，hooks 直接崩）。
 *
 * 构建后脚本自检产物格式（缺 wrapper / id 不对 / 没返回 exports 一律非 0 退出），
 * 免得「构建成功但页面加载不起来」。测试可直接导入 `buildClient` / `wrapLazyCjs`（见
 * `tests/client/build-client.spec.ts`）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/** 仓库根：脚本自身位置的上一级，不看 cwd。 */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 默认产物路径（相对仓库根）：`package.json` 的 `exports["./client"]` 与 `files` 都指它。 */
export const DEFAULT_OUTFILE = 'dist-client/client.js'

/** 客户端入口源文件（相对仓库根）。 */
export const CLIENT_ENTRY = 'src/client/index.tsx'

/**
 * 共享平台模块表（`PLATFORM_MODULES`）里本包用到的模块：`react`（JSX 用 classic 变换 → `React.createElement`，
 * 不依赖 `react/jsx-runtime`）与 `zod`（生成的 `/remote` 产物与它 bundle 进来的 `remote-info` 用 zod 做 codec；
 * zod 在平台表里，不打进包，免得出现第二份 zod）。
 * `@deepseek-ai/dsh-typert-protocol/remote-info` 不在平台表里，按官方 client 包的做法内联进 bundle。
 */
export const CLIENT_EXTERNALS = ['react', 'zod']

/** 读 package.json 的 `name`（模块系统按它归并这个 bundle）。 */
export function readPackageName(root = repoRoot) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
    throw new Error('package.json 没有可用的 name，无法生成 client bundle 的模块 id')
  }
  return manifest.name
}

/**
 * 把一段 CJS 模块体包成 lazy-CJS factory 脚本。
 * @param {string} id 模块 id（包名，不带 `/client` 后缀）
 * @param {string} body CJS 模块体（可含 `require(`react`)`、`exports`、`module.exports`）
 * @returns {string} 完整脚本
 */
export function wrapLazyCjs(id, body) {
  const trimmed = body.trimEnd()
  const statement = trimmed.endsWith(';') ? trimmed : trimmed + ';'
  return (
    'window.__ModuleLoader__.load({id:' +
    JSON.stringify(id) +
    ',factory:require=>{var module={exports:{}};var exports=module.exports;' +
    statement +
    'return module.exports}});\n'
  )
}

/**
 * 校验产物是 lazy-CJS factory 脚本（构建自检 + 测试共用）。
 * @param {string} text 产物全文
 * @param {string} id 期望的模块 id
 * @returns {{ ok: boolean, reason?: string }}
 */
export function checkBundleFormat(text, id) {
  if (!text.startsWith('window.__ModuleLoader__.load({id:')) {
    return { ok: false, reason: '产物不是 window.__ModuleLoader__.load(...) 开头' }
  }
  if (!text.includes(',factory:require=>{')) {
    return { ok: false, reason: '产物缺少 factory:require=>{...} 包装' }
  }
  if (!text.includes('id:' + JSON.stringify(id))) {
    return { ok: false, reason: '产物的模块 id 不是 ' + id }
  }
  if (!text.includes('return module.exports}});')) {
    return { ok: false, reason: '产物没有返回 module.exports' }
  }
  if (!text.trimEnd().endsWith('}});') && !text.trimEnd().endsWith('}});\r')) {
    return { ok: false, reason: '产物结尾不是 factory 闭合' }
  }
  return { ok: true }
}

/**
 * 构建客户端 bundle。
 * @param {{ root?: string, outfile?: string }} options `root` 仓库根（缺省本脚本位置），`outfile` 绝对路径或缺省产物路径
 * @returns {Promise<{ outfile: string, id: string, bytes: number, text: string }>}
 */
export async function buildClient(options = {}) {
  const root = options.root ?? repoRoot
  const outfile = path.resolve(root, options.outfile ?? DEFAULT_OUTFILE)
  // 客户端入口运行时 import 本包 /remote 产物（`lib/typert.remote-client.js`）；缺了先给可读提示，别让 esbuild 报解析错
  const remoteArtifact = path.join(root, 'lib', 'typert.remote-client.js')
  if (!existsSync(remoteArtifact)) {
    throw new Error(
      '缺少生成的 Typert 产物 ' +
        path.relative(root, remoteArtifact) +
        '：先跑 pnpm generate:typert（pnpm build:client 已串上它；产物由官方 @deepseek-ai/dsh-typert-generator 生成，别手写）',
    )
  }
  const id = readPackageName(root)
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, CLIENT_ENTRY)],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: ['es2020'],
    // 与 tsconfig.client.json / vitest.config.ts 同一套 JSX 变换：classic（React.createElement）
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
    external: CLIENT_EXTERNALS,
    legalComments: 'none',
    logLevel: 'silent',
    write: false,
    outfile,
  })
  const built = result.outputFiles?.[0]
  if (built === undefined) throw new Error('esbuild 没有产出客户端 bundle')
  const text = wrapLazyCjs(id, built.text)
  const format = checkBundleFormat(text, id)
  if (!format.ok) throw new Error('客户端 bundle 格式自检没过：' + format.reason)
  mkdirSync(path.dirname(outfile), { recursive: true })
  writeFileSync(outfile, text, 'utf8')
  return { outfile, id, bytes: Buffer.byteLength(text, 'utf8'), text }
}

/** CLI 入口：不接受参数，固定的入口 → 产物路径。 */
export async function main(argv = []) {
  if (argv.length > 0) {
    console.error('[build-client] 未知参数 "' + argv[0] + '"：本命令不接受参数，产物固定为 ' + DEFAULT_OUTFILE)
    return 2
  }
  try {
    const result = await buildClient()
    console.log(
      '[build-client] ' +
        path.relative(repoRoot, result.outfile) +
        ' （' +
        result.bytes +
        ' 字节，lazy-CJS factory，模块 id ' +
        result.id +
        '）',
    )
    return 0
  } catch (error) {
    console.error('[build-client] 构建失败：' + (error instanceof Error ? error.message : String(error)))
    return 1
  }
}

function isDirectRun() {
  const invoked = process.argv[1]
  if (invoked === undefined) return false
  const self = fileURLToPath(import.meta.url)
  return path.resolve(invoked) === path.resolve(self)
}

if (isDirectRun()) process.exitCode = await main(process.argv.slice(2))
