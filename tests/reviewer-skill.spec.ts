/**
 * reviewer 评审面的**引用关系硬约束**（方案 §6.1 / §6.2）。
 *
 * 判据一句话：同一份评审规则在仓库里只有一处正文。reviewer 的评审面只有两处——
 * `cordis.patch.yml` 的 reviewer persona prefix（角色与报告格式）与七份栈 skill 的
 * 「评审要点」节（本栈关注点）——两处都只允许**引用** `dev-code-review`，不允许复述
 * 它的门禁表、反合理化表、红旗清单与输出契约；出现第二份正文就是漂移起点。
 *
 * 另附一条角色边界机检：reviewer 不出验收结论（不碰 PR、不判 PASS / FAIL），
 * 避免它与 Tester 的职责重复。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { REVIEWER_PERSONA } from '../src/roles/dev/persona'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills', 'dev')

/** 读取某个 Skill 的模型可见正文（剥离 frontmatter）。 */
function readSkillBody(name: string): string {
  const raw = readFileSync(path.join(SKILLS_ROOT, name, 'SKILL.md'), 'utf8')
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
}

/** Reviewer 的人设：角色细则、六段报告格式与边界都住这里。 */
function reviewerPersona(): string {
  expect(REVIEWER_PERSONA.trim().length, 'Reviewer 人设为空').toBeGreaterThan(0)
  expect(REVIEWER_PERSONA, 'Reviewer 人设首句不对').toContain('你是 Reviewer 子 agent')
  return REVIEWER_PERSONA
}

/** 引用 `dev-code-review` 的评审面：reviewer 人设 + 七份栈 skill 的评审要点。 */
const STACK_SKILLS = ['node-ts', 'react', 'react-ui', 'go', 'python', 'harmony-arkts', 'rust'] as const

/** 唯一正文：Developer 自审与 Reviewer 评审共用这一份。 */
const CODE_REVIEW_BODY = readSkillBody('dev-code-review')

/** `dev-code-review` 的独有小节标题——评审面里一条都不许出现。 */
const CODE_REVIEW_ONLY_HEADINGS = [
  '## Iron Law',
  '## 门禁',
  '## 反合理化',
  '## 红旗',
  '## 输出契约',
]

/** 按空行切段后，长度 ≥ 40 字的段落（短句 / 命令片段不算抄袭单位）。 */
function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length >= 40)
}

/** 栈 skill 目录下 references 里的 md（按需加载的第二层，同样算评审面）。 */
function referenceBodies(name: string): Array<{ label: string; body: string }> {
  const refsDir = path.join(SKILLS_ROOT, name, 'references')
  if (!existsSync(refsDir)) return []
  return readdirSync(refsDir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => ({ label: `skill ${name} ${file}`, body: readFileSync(path.join(refsDir, file), 'utf8') }))
}

/** 评审面正文（人设在前，栈 skill 与其 references 在后）。 */
function reviewSurface(): Array<{ label: string; body: string }> {
  return [
    { label: 'Reviewer persona', body: reviewerPersona() },
    ...STACK_SKILLS.flatMap((name) => [{ label: `skill ${name}`, body: readSkillBody(name) }, ...referenceBodies(name)]),
  ]
}

describe('评审面只引用 dev-code-review、不复制正文', () => {
  it('人设与七份栈 skill 都引用了 dev-code-review', () => {
    for (const { label, body } of reviewSurface()) {
      expect(body, `${label} 未引用 dev-code-review`).toContain('dev-code-review')
    }
  })

  it('dev-code-review 的独有小节标题不在评审面里复现', () => {
    // 先确认这些标题确实是 dev-code-review 的（防止标题改名后本断言变成空转）。
    for (const heading of CODE_REVIEW_ONLY_HEADINGS) {
      expect(CODE_REVIEW_BODY).toContain(heading)
    }

    for (const { label, body } of reviewSurface()) {
      for (const heading of CODE_REVIEW_ONLY_HEADINGS) {
        expect(body.includes(heading), `${label} 复现了独有小节「${heading}」`).toBe(false)
      }
    }
  })

  it('段落级零重叠（挡「换个标题整段抄」）', () => {
    const source = new Set(paragraphsOf(CODE_REVIEW_BODY))
    expect(source.size, '对照集为空').toBeGreaterThan(0)

    for (const { label, body } of reviewSurface()) {
      const overlap = paragraphsOf(body).filter((block) => source.has(block))
      expect(overlap, `${label} 与 dev-code-review 有重叠段落：${overlap.join(' | ')}`).toEqual([])
    }
  })
})

describe('reviewer 的角色边界可机检', () => {
  it('Reviewer 人设明确不碰 PR、不出验收结论，且结论词不是 PASS / FAIL', () => {
    const body = reviewerPersona()

    expect(body).toContain('不碰 PR')
    expect(body).toContain('不出验收结论')

    // 允许「不判 PASS / FAIL」这类否定句，但不允许把 PASS / FAIL 当结论词写。
    const asVerdict = body.split('\n').filter((line) => /^\s*结论：(.*PASS|.*FAIL)/.test(line))
    expect(asVerdict, `结论词只能是 blocked / comment / ok，实际出现：${asVerdict.join(' | ')}`).toEqual([])
  })

  it('角色不再有自己的 Skill：dev-role-reviewer 与两个策略 Skill 都不存在', async () => {
    const { existsSync } = await import('node:fs')
    for (const gone of ['dev-role-reviewer', 'dev-role-developer', 'dev-role-tester', 'dev-test-strategy', 'dev-review-strategy']) {
      expect(existsSync(path.join(SKILLS_ROOT, gone)), `${gone} 目录还在`).toBe(false)
    }
  })
})
