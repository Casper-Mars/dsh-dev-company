/**
 * 评审门禁口径一致性（机检）。
 *
 * 判据一句话：评审结论里只要有 major 就不许进 Tester。这条判据在仓库里被复述在
 * 多处正文（reviewer 技能、quality-gate、派发契约、Leader 人设、patch 里的 reviewer
 * persona），只改一处就等于「一处阻断、一处放行」。本文件把它们钉在一起：
 *
 * 1. 旧口径（major 不阻断 / 作为待办交回）在模型可见正文里清零；
 * 2. 每个承载该判据的正文都写上「存在任一 major」这一新口径；
 * 3. 三处主口径在同一句里同时点名 major 与「打回 Developer」，避免只写一半。
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * 承载「评审结论 → 下一步」判据的正文；任一处漏改都会造成一处阻断、一处放行。
 *
 * 两层模型下 Reviewer 的细则住 persona（`cordis.patch.yml` 的 preset prefix），
 * 不再有 `dev-role-reviewer` 这份 Skill。
 */
const GATE_FILES = [
  'skills/dev/dev-quality-gate/SKILL.md',
  'skills/dev/dev-dispatch-contract/SKILL.md',
  'src/roles/dev/persona/LEADER.md',
  'cordis.patch.yml',
] as const

/**
 * 三处主口径：判据整句写在一行里，必须同时点名 major 与打回。
 *
 * `cordis.patch.yml` 不在这张表里——它一个文件装四段人设，「整文件命中」会把
 * Developer / Tester 段也算成通过。它的主口径由下面的**按段断言**单独核。
 */
const PRIMARY_GATE_FILES = [
  'skills/dev/dev-quality-gate/SKILL.md',
  'src/roles/dev/persona/LEADER.md',
] as const

/** 递归收集 YAML 里所有 `prefix` 文本。 */
function collectPrefixes(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectPrefixes(item, out)
    return out
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'prefix' && typeof value === 'string') out.push(value)
      else collectPrefixes(value, out)
    }
  }
  return out
}

/** Reviewer 的人设段：评审结论 → 下一步的判据在这一段里。 */
function reviewerPrefix(): string {
  const hits = collectPrefixes(parse(readFileSync(path.join(REPO_ROOT, 'cordis.patch.yml'), 'utf8')) as unknown)
    .filter((prefix) => prefix.includes('你是 Reviewer 子 agent'))
  expect(hits, 'cordis.patch.yml 里找不到 Reviewer 的 persona prefix').toHaveLength(1)
  return hits[0] as string
}

/** 旧口径：写作「major 不阻断，…交回 Developer」时就是放行通道。 */
const STALE_RULE = /major\s*不阻断/

const readBody = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

/** 去掉行内反引号与多余空白，避免「加不加反引号」把同一口径写成两种。 */
const normalize = (text: string): string => text.replace(/`/g, '').replace(/[ \t]+/g, ' ')

/** 递归收集目录下的 Markdown 正文（技能正文与人设都在这两类目录里）。 */
function markdownFilesUnder(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir)
  return readdirSync(abs, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join(dir, name))
}

describe('评审门禁：major 与 blocked 同权打回', () => {
  it('模型可见正文里不再出现「major 不阻断」这类旧口径', () => {
    const targets = [...markdownFilesUnder('skills'), ...markdownFilesUnder('src'), 'cordis.patch.yml']
    // 防空转：确认扫描面真的覆盖到了技能正文与人设。
    expect(targets).toContain('skills/dev/dev-quality-gate/SKILL.md')
    expect(targets).toContain('src/roles/dev/persona/LEADER.md')

    const hits = targets.filter((rel) => STALE_RULE.test(normalize(readBody(rel))))
    expect(hits, `旧口径仍在这些文件里：${hits.join(' | ')}`).toEqual([])
  })

  it.each([...GATE_FILES])('%s 写入了「存在任一 major」的新口径', (rel) => {
    const body = normalize(readBody(rel))
    expect(body).toContain('blocked')
    expect(body).toContain('存在任一 major')
  })

  it('cordis.patch.yml 的 Reviewer 段内就写了「存在任一 major」与打回 Developer（按段，不放宽到整文件）', () => {
    const reviewers = reviewerPrefix()
    const body = normalize(reviewers)
    // 防空转：先证明拿到的确实是 Reviewer 段，而不是别的段。
    expect(body).toContain('你是 Reviewer 子 agent')

    expect(body).toContain('blocked')
    expect(body).toContain('存在任一 major')
    const lines = body.split('\n').filter((line) => line.includes('存在任一 major'))
    expect(lines, 'Reviewer 段有「存在任一 major」但整段没写打回').not.toEqual([])
    expect(lines.filter((line) => line.includes('打回 Developer'))).not.toEqual([])
  })

  it('Reviewer 段之外的人设段不承担这条判据（防止把整文件当通过依据）', () => {
    const others = collectPrefixes(parse(readFileSync(path.join(REPO_ROOT, 'cordis.patch.yml'), 'utf8')) as unknown)
      .filter((prefix) => !prefix.includes('你是 Reviewer 子 agent'))
    expect(others.length).toBeGreaterThan(0)
    // 收窄到「打回判据的整句」（同一句里同时点名 major 与打回 Developer），
    // 不禁单个词：Tester / Developer 段合理引用判据时不该误红。
    for (const prefix of others) {
      const gateSentences = normalize(prefix)
        .split('\n')
        .filter((line) => line.includes('存在任一 major') && line.includes('打回 Developer'))
      expect(gateSentences, `非 Reviewer 段出现了打回判据整句：${gateSentences.join(' | ')}`).toEqual([])
    }
  })

  it.each([...PRIMARY_GATE_FILES])('%s 的判据句同时点名 major 与打回 Developer', (rel) => {
    const lines = normalize(readBody(rel))
      .split('\n')
      .filter((line) => line.includes('存在任一 major'))
    const both = lines.filter((line) => line.includes('打回 Developer'))
    expect(both, `${rel} 有「存在任一 major」但同一句没写打回：${lines.join(' | ')}`).not.toEqual([])
  })
})
