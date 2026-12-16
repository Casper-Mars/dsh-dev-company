/**
 * 平台术语反向断言（术语层独立性）。
 *
 * 判据一句话：Skill 与人设只说角色自己的词——平台的任务类型名（`dev 卡` / `design 卡` /
 * `requirement 卡`）与执行机制名（`派单` / `租约` / `平台任务` / `工作项`）不进正文。
 * 词表、映射表与「哪些不算平台词」见 `wiki/pitfalls/platform-coupling.md` 的「术语层」一节。
 *
 * 为什么另加这条：平台无关性以前只守「工具名」（见该页结论四），流程词汇没人管，于是 skills 正文里
 * 攒出了 dev 卡 24 处、需求卡 11 处、派单 5 处这类写法——那不依赖平台 API，但依赖平台的任务模型，
 * 换平台一样要改正文。
 *
 * 防空转口径：先证扫描面非空（文件数、每份非空），再证判定函数对样本能命中、对干净样本不命中，
 * 最后才断言结论——词表被削空、路径写错、读空文件都必须先在这里红。
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 禁用词表：平台的任务类型名与执行机制名。新增时同步 `wiki/pitfalls/platform-coupling.md` 的映射表。 */
export const BANNED_TERMS = [
  'dev 卡',
  'design 卡',
  '设计卡',
  'requirement 卡',
  'requirement / design',
  '需求卡',
  '任务卡',
  '拆卡',
  '切卡',
  '派单',
  '租约',
  '工作项',
  '平台任务',
  'echuan_task_',
  'echuan:',
] as const

/** 白名单：文件 + 词 + 理由。现在为空——真有例外就往这里加并写明理由，别改断言。 */
const ALLOWED: readonly { file: string; term: string; reason: string }[] = []

/** 扫描面：Skill 正文与随包资源、人设与领域数据、宿主层源码、装配文件。 */
const SCAN_FILES = ['cordis.patch.yml'] as const
const SCAN_DIRS = ['skills', 'src'] as const

function listFiles(dir: string, extensions: readonly string[]): string[] {
  const abs = path.join(REPO_ROOT, dir)
  const out: string[] = []
  const walk = (current: string, rel: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : rel + '/' + entry.name
      if (entry.isDirectory()) {
        walk(path.join(current, entry.name), childRel)
        continue
      }
      if (extensions.some((extension) => entry.name.endsWith(extension))) out.push(dir + '/' + childRel)
    }
  }
  walk(abs, '')
  return out.sort()
}

const CORPUS = [
  ...SCAN_DIRS.flatMap((dir) => listFiles(dir, ['.md', '.ts'])),
  ...SCAN_FILES,
].map((rel) => ({ rel, text: readFileSync(path.join(REPO_ROOT, rel), 'utf8') }))

/** 一行里命中的禁用词（按行报，报错才指得到位置）。 */
function bannedHits(rel: string, text: string): string[] {
  const hits: string[] = []
  text.split(/\r?\n/).forEach((line, index) => {
    for (const term of BANNED_TERMS) {
      if (!line.includes(term)) continue
      if (ALLOWED.some((allow) => allow.file === rel && allow.term === term)) continue
      hits.push(rel + ':' + (index + 1) + ' → ' + term)
    }
  })
  return hits
}

describe('平台术语：Skill 与人设只用角色词', () => {
  it('扫描面非空，且每份文件都读到了内容', () => {
    expect(CORPUS.length, '扫描面为空，路径可能写错').toBeGreaterThan(100)
    expect(CORPUS.map((entry) => entry.rel)).toContain('skills/dev/dev-dispatch-contract/SKILL.md')
    expect(CORPUS.map((entry) => entry.rel)).toContain('src/roles/cto/persona.ts')
    expect(CORPUS.map((entry) => entry.rel)).toContain('cordis.patch.yml')
    const empty = CORPUS.filter((entry) => entry.text.trim().length === 0).map((entry) => entry.rel)
    expect(empty, '有文件读成空串，断言会静默失效').toEqual([])
  })

  it('禁用词表非空且没有重复', () => {
    expect(BANNED_TERMS.length).toBeGreaterThan(0)
    expect(new Set(BANNED_TERMS).size).toBe(BANNED_TERMS.length)
  })

  it('判定函数对样本能命中、对干净样本不命中', () => {
    expect(bannedHits('sample.md', '建 **一张 dev 卡** → 结束本轮等分派')).toEqual(['sample.md:1 → dev 卡'])
    expect(bannedHits('sample.md', '建 **一个开发任务** → 结束本轮，等分派')).toEqual([])
    expect(bannedHits('sample.md', '一张卡片最多 6 条行为项')).toEqual([])
    expect(bannedHits('sample.md', '超过即拆卡')).toEqual(['sample.md:1 → 拆卡'])
  })

  it('skills、人设与装配文件里没有平台的任务类型名与执行机制名', () => {
    const hits = CORPUS.flatMap((entry) => bannedHits(entry.rel, entry.text))
    expect(hits, '正文里仍有平台术语（映射表见 wiki/pitfalls/platform-coupling.md）：' + hits.join(' | ')).toEqual([])
  })
})
