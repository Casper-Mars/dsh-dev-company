/**
 * 两层模型的机检护栏（6 条）。
 *
 * 判据一句话：角色只住 persona，技术栈一个栈一份 skill——按栈命令住 `skills/dev/<stack>/SKILL.md`，
 * 人设层只留路由与判据。六条断言把这条判据钉住，不靠人工肉眼：
 *
 * 1. **人设层零按栈命令**（三段 persona prefix 与 `src/roles/dev/persona/LEADER.md` 正文里不再出现按栈命令指纹）；
 * 2. **每栈 skill 存在且含本栈命令**（七份栈 skill 各自含本栈指纹，且不含别栈指纹——不混栈）；
 * 3. 人设层不给能力路由（三段 prefix 用全量指纹：字段 / 短语 / 七个栈名；`src/roles/dev/persona/LEADER.md` 只禁
 *    字段类 + 「按栈加载」，栈名与「栈 skill」字样是 Leader 自己的派发口径；指纹表见
 *    `tests/persona-routing-fingerprints.ts`，与 `tests/patch.spec.ts` 同源）；
 * 4. 段落级零重叠（挡「删了命令，把栈 skill 正文整段抄回人设」）；
 * 5. persona 预算（三段 prefix 与 LEADER.md 不膨胀）；
 * 6. 人设不点名面外 Skill（Leader 不加载的技能，出现时必须说明是派发出去）。
 *
 * 防空转口径：第 1 / 2 条都先逐条证明指纹确实住在对应栈 skill 里，再断言人设层没有；
 * 某条指纹从栈 skill 里消失时本断言立刻变红，而不是静默失去判别力。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEVELOPER_PERSONA, REVIEWER_PERSONA, TESTER_PERSONA } from '../src/roles/dev/persona'
import { LEADER_SKILLS } from '../src/roles/dev/skills'
import { DEV_DOMAIN } from '../src/roles/dev/domain'
import {
  LEADER_MD_EXPECTED_VALUES,
  LEADER_MD_FORBIDDEN_FINGERPRINTS,
  missingFingerprintKinds,
  PERSONA_ROUTING_FINGERPRINTS,
} from './persona-routing-fingerprints'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills', 'dev')
const LEADER_FILE = path.join(REPO_ROOT, 'src/roles/dev/persona/LEADER.md')

/** 读取某个 Skill 的模型可见正文（剥离 frontmatter）。 */
function readSkillBody(name: string): string {
  const raw = readFileSync(path.join(SKILLS_ROOT, name, 'SKILL.md'), 'utf8')
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
}

/**
 * 栈 skill 的全部自有正文：SKILL.md 加上同目录 references 下的 md。
 *
 * 按需加载的第二层也是栈 skill 的正文——抽出去不是豁免，整段抄写照样要判得出来。
 */
function readStackCorpus(name: string): string[] {
  const dir = path.join(SKILLS_ROOT, name)
  const files = [path.join(dir, 'SKILL.md')]
  const refsDir = path.join(dir, 'references')
  if (existsSync(refsDir)) {
    for (const entry of readdirSync(refsDir).filter((file) => file.endsWith('.md')).sort()) {
      files.push(path.join(refsDir, entry))
    }
  }
  return files.map((file) => readFileSync(file, 'utf8'))
}

/** 七个栈 skill：按栈命令与评审要点的唯一住所。 */
const STACK_SKILLS = ['node-ts', 'react', 'react-ui', 'go', 'python', 'harmony-arkts', 'rust'] as const

/**
 * 每栈的「本栈指纹」与「别栈指纹」。
 *
 * `own` 是该栈 skill 必须含有的命令；`foreign` 是别栈的指纹，出现即混栈。
 * node-ts / react / react-ui 同属 pnpm 家族（都可能有 vitest / pnpm 命令），
 * 所以三者互不作为 foreign，只与其它四族栈互斥。
 */
const STACK_FINGERPRINTS = [
  {
    stack: 'node-ts',
    own: ['pnpm install --frozen-lockfile', 'pnpm exec vitest run', 'pnpm run typecheck'],
    foreign: ['go test ./...', 'uv run pytest', 'hvigorw', 'cargo test --workspace'],
  },
  {
    stack: 'react',
    own: ['pnpm build', 'pnpm exec playwright test', 'pnpm exec tsc --noEmit'],
    foreign: ['go test ./...', 'uv run pytest', 'hvigorw', 'cargo test --workspace'],
  },
  {
    stack: 'react-ui',
    own: ['browser_viewport', 'browser_screenshot', 'read_image'],
    foreign: ['go test ./...', 'uv run pytest', 'hvigorw', 'cargo test --workspace'],
  },
  {
    stack: 'go',
    own: ['go build ./...', 'go test ./...', 'gofmt -l .', 'go vet ./...'],
    foreign: ['pnpm install --frozen-lockfile', 'uv run pytest', 'hvigorw', 'cargo test --workspace'],
  },
  {
    stack: 'python',
    own: ['uv run pytest', 'uv run ruff check .', 'uv run mypy .'],
    foreign: ['pnpm install --frozen-lockfile', 'go test ./...', 'hvigorw', 'cargo test --workspace'],
  },
  {
    stack: 'harmony-arkts',
    own: ['hvigorw assembleHap', 'ohpm install'],
    foreign: ['pnpm install --frozen-lockfile', 'go test ./...', 'uv run pytest', 'cargo test --workspace'],
  },
  {
    stack: 'rust',
    own: ['cargo build --workspace --all-targets', 'cargo fmt --all -- --check', 'cargo clippy --workspace --all-targets -- -D warnings', 'cargo test --workspace'],
    foreign: ['pnpm install --frozen-lockfile', 'go test ./...', 'uv run pytest', 'hvigorw'],
  },
] as const

/** 人设层不许出现的按栈命令指纹（取各栈 own 里的代表项）。 */
const PERSONA_FORBIDDEN_COMMANDS = [
  'pnpm install --frozen-lockfile',
  'pnpm exec vitest run',
  'go test ./...',
  'uv run pytest',
  'hvigorw assembleHap',
  'ohpm install',
  'cargo clippy --workspace --all-targets -- -D warnings',
] as const

/** 按空行切段后，长度 ≥ 40 字的段落（与 tests/reviewer-skill.spec.ts 同口径）。 */
function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length >= 40)
}

/** 三段子 agent 人设：原来住在 cordis.patch.yml 的 prefix，现在各自一个 md。 */
const personaBySide = {
  Developer: DEVELOPER_PERSONA,
  Tester: TESTER_PERSONA,
  Reviewer: REVIEWER_PERSONA,
} as const

function prefixOf(side: 'Developer' | 'Tester' | 'Reviewer'): string {
  const body = personaBySide[side]
  expect(body.trim().length, `${side} 人设为空`).toBeGreaterThan(0)
  expect(body, `${side} 人设首句不对`).toContain(`你是 ${side} 子 agent`)
  return body
}

/** 人设层的三段 prefix 与 Leader 正文。 */
const SIDES = ['Developer', 'Tester', 'Reviewer'] as const

/** 判定函数单独抽出来：防空转要用它证明「真抄了能判出来」。 */
function overlappingParagraphs(body: string, source: ReadonlySet<string>): string[] {
  return paragraphsOf(body).filter((block) => source.has(block))
}

describe('1. 人设层零按栈命令', () => {
  it('三段 persona prefix 与 LEADER.md 里没有按栈命令指纹', () => {
    // 防空转：每条指纹先证明住在对应栈 skill 里（少一条就变红，而不是空转）。
    for (const { stack, own } of STACK_FINGERPRINTS) {
      const body = readSkillBody(stack)
      for (const fingerprint of own) {
        expect(body, `skills/dev/${stack}/SKILL.md 里找不到指纹「${fingerprint}」`).toContain(fingerprint)
      }
    }

    const personaBodies = [...SIDES.map((side) => ({ label: `${side} prefix`, body: prefixOf(side) })), {
      label: 'LEADER.md',
      body: readFileSync(LEADER_FILE, 'utf8'),
    }]

    const hits: string[] = []
    for (const { label, body } of personaBodies) {
      for (const fingerprint of PERSONA_FORBIDDEN_COMMANDS) {
        if (body.includes(fingerprint)) hits.push(`${label} → ${fingerprint}`)
      }
    }
    expect(hits, `人设层仍在复述按栈命令：${hits.join(' | ')}`).toEqual([])
  })
})

describe('2. 每栈 skill 存在且含本栈命令', () => {
  it('七份栈 skill 各自含本栈指纹，且不含别栈指纹（不混栈）', () => {
    for (const { stack, own, foreign } of STACK_FINGERPRINTS) {
      const body = readSkillBody(stack)
      expect(body.trim().length, `skills/dev/${stack}/SKILL.md 是空的`).toBeGreaterThan(0)
      for (const fingerprint of own) {
        expect(body, `${stack} 缺本栈命令「${fingerprint}」`).toContain(fingerprint)
      }
      for (const fingerprint of foreign) {
        expect(body, `${stack} 混进了别栈命令「${fingerprint}」`).not.toContain(fingerprint)
      }
      // 判栈发生在加载前（description 那一行）；加载后必须先有一节复核，否则拿错栈的 skill 也照样跑。
      expect(body).toContain('## 判栈确认（加载后先看）')
    }
  })

  it('七个栈 skill 都在领域 Skill 清单里（就是 Skill，不是第二层 references）', () => {
    const names = DEV_DOMAIN.skills.map((skill) => skill.name)
    for (const stack of STACK_SKILLS) expect(names).toContain(stack)
  })
})

describe('3. 人设层不给能力路由', () => {
  it('三段 persona prefix 不含能力路由指纹（字段 / 短语 / 七个栈名）', () => {
    // 防空转之一：整类指纹缺失时，那一类反向断言会静默失明。
    expect(missingFingerprintKinds(PERSONA_ROUTING_FINGERPRINTS), '指纹表缺类，反向断言会漏检一整类').toEqual([])

    for (const side of SIDES) {
      const prefix = prefixOf(side)
      // 防空转之二：空 prefix 会让所有「不含」断言一律成立，先钉住「确实取到了人设」。
      expect(prefix.trim().length, `${side} prefix 为空`).toBeGreaterThan(0)
      for (const fingerprint of PERSONA_ROUTING_FINGERPRINTS) {
        expect(
          fingerprint.hit(prefix),
          `${side} prefix 仍出现${fingerprint.kind}「${fingerprint.value}」`,
        ).toBe(false)
      }
    }
  })
})

describe('3.1 LEADER.md 也不再给能力路由', () => {
  it('LEADER.md 不含字段类指纹与「按栈加载」', () => {
    const persona = readFileSync(LEADER_FILE, 'utf8')
    // 防空转：整篇读成空串时所有「不含」断言都会成立。
    expect(persona.trim().length, 'LEADER.md 为空').toBeGreaterThan(0)
    // 防空转之三（值级）：只校验「类别还在」不够——短语组被削成只剩「栈 skill」时类别照样齐，
    // 而 LEADER.md 的「按栈加载」这条就永远为真了。这里逐值对期望集。
    expect(
      LEADER_MD_FORBIDDEN_FINGERPRINTS.map((fingerprint) => fingerprint.value).sort(),
      'LEADER.md 组的指纹值集变了：缺项会让对应断言静默失明',
    ).toEqual([...LEADER_MD_EXPECTED_VALUES].sort())

    for (const fingerprint of LEADER_MD_FORBIDDEN_FINGERPRINTS) {
      expect(
        fingerprint.hit(persona),
        `LEADER.md 仍出现${fingerprint.kind}「${fingerprint.value}」`,
      ).toBe(false)
    }
  })
})

describe('4. 段落级零重叠', () => {
  it('三段 persona prefix 与七份栈 skill 正文没有整段重复', () => {
    const blocks: string[] = []
    for (const stack of STACK_SKILLS) blocks.push(...readStackCorpus(stack).flatMap(paragraphsOf))
    const source = new Set(blocks)
    expect(source.size, '栈 skill 段落对照集为空').toBeGreaterThan(0)

    // 防空转：把一段栈 skill 正文拼进内存字符串，判定函数必须判出来（不落盘）。
    const probe = [...source][0] as string
    const doctored = `这段是无关正文。\n\n${probe}\n`
    expect(overlappingParagraphs(doctored, source)).toEqual([probe])

    for (const side of SIDES) {
      const overlap = overlappingParagraphs(prefixOf(side), source)
      expect(overlap, `${side} prefix 与栈 skill 有整段重叠：${overlap.join(' | ')}`).toEqual([])
    }
  })
})

describe('5. persona 预算', () => {
  it('三段 prefix 各 ≤120 行 / ≤6500 字符，LEADER.md ≤64 KB', () => {
    // 预算口径随两层模型调整：角色细则原来住在 dev-role-* Skill 里，现在并进 prefix，
    // 所以上限从「90 行 / 4000 字符」抬到「120 行 / 6500 字符」——量级仍是「一屏人设」，
    // 而不是「把技能正文搬进人设」。
    for (const side of SIDES) {
      const prefix = prefixOf(side)
      // 防空转：空 prefix 会让行数 / 字符数断言毫无意义。
      expect(prefix.trim().length, `${side} prefix 为空`).toBeGreaterThan(0)
      const lineCount = prefix.replace(/\n$/, '').split('\n').length
      expect(lineCount, `${side} prefix 有 ${lineCount} 行`).toBeLessThanOrEqual(120)
      expect(prefix.length, `${side} prefix 有 ${prefix.length} 字符`).toBeLessThanOrEqual(6500)
    }

    const persona = readFileSync(LEADER_FILE, 'utf8')
    expect(persona.trim().length, 'LEADER.md 为空').toBeGreaterThan(0)
    expect(Buffer.byteLength(persona, 'utf8')).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('6. 人设不点名面外 Skill', () => {
  it('LEADER.md 里出现的 Skill 名都在 LEADER_SKILLS，或所在段落写清了是派发出去', () => {
    const persona = readFileSync(LEADER_FILE, 'utf8')
    const skillNames = DEV_DOMAIN.skills.map((skill) => skill.name)
    const paragraphs = persona.split(/\n\s*\n/)
    const mentions = (paragraph: string, name: string): boolean =>
      new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(paragraph)

    // 防空转：面内技能名至少命中一个，否则说明扫描面（段落 / 名字表）根本没接上。
    const leaderSkills: readonly string[] = LEADER_SKILLS
    const inScope = skillNames.filter((name) => leaderSkills.includes(name))
    const hit = inScope.filter((name) => paragraphs.some((paragraph) => mentions(paragraph, name)))
    expect(hit.length, 'LEADER.md 一个面内 Skill 名都没命中').toBeGreaterThan(0)

    const violations: string[] = []
    for (const paragraph of paragraphs) {
      for (const name of skillNames) {
        if (!mentions(paragraph, name)) continue
        if (leaderSkills.includes(name)) continue
        if (/派发|卡片|子 agent/.test(paragraph)) continue
        violations.push(`${name} → ${paragraph.slice(0, 40).replace(/\n/g, ' ')}`)
      }
    }
    expect(violations, `人设点名了面外 Skill 又没说是派发：${violations.join(' | ')}`).toEqual([])
  })
})
