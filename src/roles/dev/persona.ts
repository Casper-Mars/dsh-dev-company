/**
 * Dev 四个人设（主会话 / 子 agent 注入，常驻 system prompt）。
 *
 * 正文都在 `src/roles/dev/persona/<NAME>.md`，构建时由 `scripts/copy-assets.mjs` 按原相对路径
 * 复制到 `dist-server/roles/dev/persona/<NAME>.md`，源码态与编译态共用一条路径语义。
 * 四个 preset 各自把自己的那份交给 `createAssetsPlugin`（preset 层 assets 插件），
 * 子 agent 用各自 preset 的人设，不继承 Leader。
 */
import { readFileSync } from 'node:fs'

/** 读一份人设：行尾统一 LF，去掉文件尾部空行。 */
function readPersona(file: string): string {
  return readFileSync(new URL(`./persona/${file}`, import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\n+$/, '')
}

export const LEADER_PERSONA = readPersona('LEADER.md')
export const DEVELOPER_PERSONA = readPersona('DEVELOPER.md')
export const TESTER_PERSONA = readPersona('TESTER.md')
export const REVIEWER_PERSONA = readPersona('REVIEWER.md')
