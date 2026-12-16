/**
 * 调度判断框架 / 能力目录 / 四条不变量 / 事实轨迹的机检（9 条）。
 *
 * 口径基准在本仓：Leader 人设的「调度判断」小节、`dev-dispatch-contract` 的「能力目录」与
 * 「调度轨迹」、`dev-quality-gate` 的四条不变量。机检只守地板，判断对不对由评审看。
 * 九条分三组：
 *
 * 1. 地板：四条不变量在人设与质量门同词出现（断言 1、2）；
 * 2. 旧范式清零：正向映射（改动类别 → 门组合）与旧门禁口径不得残留（断言 3）；
 * 3. 契约与边界：轨迹七字段（4）、判断问句核心词（5）、能力目录四列（6）、
 *    反向断言「规则正文不含自省字段」（7）、规则准入（8）、判断小节无阈值（9）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 判断框架住人设，能力目录与轨迹格式住派发契约，地板住质量门。 */
const LEADER = 'src/roles/dev/persona/LEADER.md'
const QUALITY_GATE = 'skills/dev/dev-quality-gate/SKILL.md'
const DISPATCH_CONTRACT = 'skills/dev/dev-dispatch-contract/SKILL.md'

/** 四条不变量：人设与质量门必须**同词**，避免两套说法。 */
const INVARIANTS = ['危险面不交易', '独立证据不放弃', '破坏性操作先问', '判断必须留痕'] as const

/** 轨迹七字段（§7.3 契约）：少一个字段，外部系统就读不出来。 */
const TRACE_FIELDS = ['面', '省略', '替代', '证据', '危险面', '判者', '时点'] as const

/** 旧正向映射：某类改动直接映射到某个门组合，正是 v0.3 删掉的东西。 */
const STALE_MAPPING = /文档\s*\/\s*脚本类仓库改动[^\n]*与代码同等要求/

/** 旧门禁口径：把独立证据钉成某个角色必须出场。 */
const STALE_GATE_PHRASES = ['Tester 独立重跑（不可省）', '不跳过 Tester'] as const

/** 自省字段：出现即说明有人把 agent 自评塞回了规则正文（本轮驳回第 3 条）。 */
const INTROSPECTION_FIELDS = ['校准', '偏差类型', '下次同类', '经验层'] as const

/** 阈值措辞：判断小节的判据不得退化成数字。 */
const THRESHOLD_PATTERNS = [
  /行数/,
  /文件数/,
  /字符数/,
  /耗时/,
  /≤\s*\d+\s*行/,
  /\d+\s*行以内/,
  /不超过\s*\d+/,
] as const

const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

/** 去掉行内反引号与多余空白，避免「加不加反引号」把同一句写成两种。 */
const normalize = (text: string): string => text.replace(/`/g, '').replace(/[ \t]+/g, ' ')

/** 递归收集目录下的 Markdown 正文。 */
function markdownFilesUnder(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir)
  return readdirSync(abs, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join(dir, name))
}

/**
 * 规则正文扫描面：随包 Skill + 人设 + preset 正文，外加仓库自述（README / AGENTS）——
 * 后两份模型也读得到，口径漂移一样会把旧范式带回来。
 */
function ruleCorpus(): string[] {
  return [
    ...markdownFilesUnder('skills'),
    ...markdownFilesUnder('src/roles/dev/persona'),
    'cordis.patch.yml',
    'README.md',
    'AGENTS.md',
  ]
}

/** 取人设里某个二级小节（到下一个二级标题为止）；切片不存在直接判红。 */
function personaSection(title: string): string {
  const lines = read(LEADER).split('\n')
  const start = lines.findIndex((line) => line.trim().startsWith(`## ${title}`))
  expect(start, `人设里没有二级小节「## ${title}」`).toBeGreaterThanOrEqual(0)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^## /.test(line.trim()))
  const body = end === -1 ? rest : rest.slice(0, end)
  return body.join('\n')
}

describe('调度判断：四条不变量同词落地', () => {
  it('断言 1：dev-quality-gate 写全四条不变量短语', () => {
    const body = normalize(read(QUALITY_GATE))
    const missing = INVARIANTS.filter((phrase) => !body.includes(phrase))
    expect(missing, `质量门缺不变量：${missing.join(' / ')}`).toEqual([])
  })

  it('断言 2：LEADER.md 含同一组四条（同词）', () => {
    const body = normalize(read(LEADER))
    const missing = INVARIANTS.filter((phrase) => !body.includes(phrase))
    expect(missing, `人设缺不变量：${missing.join(' / ')}`).toEqual([])
  })
})

describe('调度判断：旧范式清零', () => {
  it('断言 3：旧正向映射与旧门禁口径在规则正文里都不再命中', () => {
    const corpus = ruleCorpus()
    // 防空转：确认扫描面真的覆盖到派发契约与人设。
    expect(corpus).toContain(DISPATCH_CONTRACT)
    expect(corpus).toContain(LEADER)

    const mapped = corpus.filter((rel) => STALE_MAPPING.test(normalize(read(rel))))
    expect(mapped, `旧正向映射仍在：${mapped.join(' | ')}`).toEqual([])

    const leftover: string[] = []
    for (const rel of corpus) {
      const body = normalize(read(rel))
      for (const phrase of STALE_GATE_PHRASES) {
        if (body.includes(phrase)) leftover.push(`${rel} → ${phrase}`)
      }
    }
    expect(leftover, `旧门禁口径仍在：${leftover.join(' | ')}`).toEqual([])
  })
})

describe('调度判断：事实轨迹与能力目录', () => {
  it('断言 4：派发契约的轨迹行七字段齐', () => {
    const traceLine = read(DISPATCH_CONTRACT)
      .split('\n')
      .find((line) => line.trim().startsWith('DISPATCH='))
    expect(traceLine, '派发契约里没有以 DISPATCH= 开头的轨迹样例').toBeDefined()

    // 按全角竖线切段再取键名：子串匹配会让「危险面:」冒充「面:」，删掉 `面` 字段也照样绿。
    const keys = (traceLine as string)
      .trim()
      .replace(/^DISPATCH=/, '')
      .split('｜')
      .map((segment) => segment.slice(0, segment.indexOf(':')).trim())

    const missing = TRACE_FIELDS.filter((field) => !keys.includes(field))
    expect(missing, `轨迹行缺字段：${missing.join(' / ')}`).toEqual([])
    expect(keys, `轨迹行字段名与契约不符：${keys.join(' / ')}`).toEqual([...TRACE_FIELDS])
  })

  it('断言 5：人设里有六问的两个核心问句（最贵的失败 / 谁会先发现）', () => {
    const section = normalize(personaSection('调度判断'))
    expect(section).toContain('最贵的失败')
    expect(section).toContain('谁会先发现')
  })

  it('断言 6：能力目录四列关键词齐（挡什么风险 / 代价 / 替代证据 / 不可省）', () => {
    const body = normalize(read(DISPATCH_CONTRACT))
    for (const column of ['挡什么风险', '代价', '替代证据', '不可省']) {
      expect(body, `能力目录缺列：${column}`).toContain(column)
    }
  })

  it('断言 8：派发契约含「规则准入」与「不变量被证明缺失」', () => {
    const body = normalize(read(DISPATCH_CONTRACT))
    expect(body).toContain('规则准入')
    expect(body).toContain('不变量被证明缺失')
  })
})

describe('调度判断：边界（反向断言）', () => {
  it('断言 7：规则正文不出现自省字段（agent 不自评）', () => {
    const corpus = ruleCorpus()
    const hits: string[] = []
    for (const rel of corpus) {
      const body = read(rel)
      for (const field of INTROSPECTION_FIELDS) {
        if (body.includes(field)) hits.push(`${rel} → ${field}`)
      }
    }
    expect(hits, `规则正文里出现自省字段：${hits.join(' | ')}`).toEqual([])
  })

  it('断言 9：判断小节里不出现行数 / 文件数 / 耗时这类阈值措辞', () => {
    const section = normalize(personaSection('调度判断'))
    const hits = THRESHOLD_PATTERNS.filter((pattern) => pattern.test(section)).map(String)
    expect(hits, `判断小节出现阈值措辞：${hits.join(' | ')}`).toEqual([])
  })
})
