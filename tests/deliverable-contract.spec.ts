/**
 * 交付物契约机检（4 条：编号 3 / 4 / 5 / 6）。
 *
 * 判据一句话：Developer 怎么回执、派发卡有哪些字段——这两件事已经写进 `skills/dev/` 与
 * `cordis.patch.yml`，本文件用机检把它们钉住；再加一条全仓反向断言，挡住「能力指令回流到
 * 人设 / 卡片 / 技能正文」。
 *
 * 原来的第 1 / 2 条（任务 PR 建法含草案参数与正文文件、PR 正文三层结构）已按 OWNER 判定**整体回退**
 * （t_26dev_9）：任务 PR 不做产物约束——不许给正文加结构要求、不许规定 state 流转，成文规则见
 * 该规则已不在 `AGENTS.md`（改版时那一节被删），现行依据就是本注释与下面的反向断言。文本与机检一起退：只删文本不撤断言，会让下一张卡照着旧口径改红。
 *
 * 保留的四条（编号 3 / 4 / 5 / 6，与正文 describe 一致）：
 *
 * 3. **Developer 交付口径**：`cordis.patch.yml` 的 Developer prefix 里回执四要素
 *    （结论 / 结果与退出码 / 未覆盖项 / 风险）每条都要有内容，允许另有多余条目。
 *    回执是回执，不是 PR 正文——两者不互相约束；
 * 4. **派发契约模板**：`skills/dev/dev-dispatch-contract/SKILL.md` 的模板字段 1–11 连续，
 *    无「第 12 项」、无 `§2.3` 残留；
 * 5. **全仓反向**：`skills/dev/` 下全部 md + `src/roles/dev/persona/LEADER.md` + `cordis.patch.yml` +
 *    `AGENTS.md` + `README.md` 零命中能力指令指纹。指纹**不写在本文件**：正则口径与期望值集
 *    都来自 `tests/persona-routing-fingerprints.ts`（`CAPABILITY_INSTRUCTION_FINGERPRINTS` /
 *    `CAPABILITY_INSTRUCTION_EXPECTED_VALUES`），避免第二份指纹表漂移；
 * 6. **任务 PR 产物约束不得回流**：任务 PR 的**四段文本**（建 PR 那一步的命令块、检查清单里的
 *    任务 PR 那一项、Developer 交付步骤、Developer 开工前检查）里不得出现草案参数 / 转 ready
 *    命令 / 正文文件参数 / 三层正文关键词（分段锚点见 `TASK_PR_SECTIONS`）。
 *    「文本与机检一起退」不等于「退了不设防」：OWNER 判定的是任务 PR 不做产物约束，不是
 *    「谁想加回来都行」——这条反向断言是那条规则唯一的机检落点，加回去就红。
 *    放行项按**语义**判定、不绑逐字形态：「七、项目收尾」整节允许 `--body-file`（收口 PR 的
 *    正文契约），「五、Conventional Commits」整节允许「为什么改」（commit 正文，不是 PR 正文）。
 *
 * 「栈 skill」**不在禁列**：它是「栈技能这类东西」的名字（`AGENTS.md` 目录说明、配方 B 等处
 * 都是正当用法），禁了会变成永久红；也不给它加搭配守卫（`AGENTS.md` 有「栈 skill 的
 * 『## 检测信号』必须是首节」这类正当治理句，搭配级守卫只会误红）。本文件把
 * 「栈 skill 到处都在」当作正向对照，证明扫描的是真正文。
 *
 * 防空转口径（每条断言前先证被查对象真的读到了）：
 * 先证扫描面非空（文件列表非空、每份文件内容非空、总字符数有下限），再证判定函数对本条
 * 的每一种变体真的会命中、对不该命中的样本真的不命中（内存样本，不落盘），最后才断言结论。
 * 路径写错、文件读空、正则写松、指纹被削，都必须先在这里变红，而不是静默变绿。
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  CAPABILITY_INSTRUCTION_EXPECTED_VALUES,
  CAPABILITY_INSTRUCTION_FINGERPRINTS,
  type CapabilityFingerprint,
} from './persona-routing-fingerprints'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills', 'dev')
const DISPATCH_CONTRACT_SKILL = path.join(SKILLS_ROOT, 'dev-dispatch-contract', 'SKILL.md')
const PATCH_FILE = path.join(REPO_ROOT, 'cordis.patch.yml')
const LEADER_PERSONA = path.join(REPO_ROOT, 'src', 'roles', 'dev', 'persona', 'LEADER.md')

/** 全仓扫描目录（递归取 `*.md`）与单文件。 */
const REVERSE_SCAN_DIRS = ['skills/dev', 'src/roles/dev/persona'] as const
const REVERSE_SCAN_FILES = ['cordis.patch.yml', 'AGENTS.md', 'README.md'] as const

/** 回执四要素，以及每条必须写到的内容关键词（只有标签 = 不合格）。 */
const RECEIPT_ELEMENT_KEYWORDS = [
  { element: '结论', keyword: '做完' },
  { element: '结果与退出码', keyword: 'commit' },
  { element: '未覆盖项', keyword: 'AC' },
  { element: '风险', keyword: '回滚' },
] as const

/** 派发契约模板的 11 个字段号。 */
const DISPATCH_FIELD_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

const WORKTREE_GIT_SKILL = path.join(SKILLS_ROOT, 'dev-worktree-git', 'SKILL.md')

/**
 * 任务 PR 不得回流的产物约束词（规则：任务 PR 不做产物约束）。
 *
 * 四类各举一个代表：草案参数（建 PR 就进草案）、状态流转命令（验收后改状态）、
 * 正文文件参数（把正文搬进文件）、三层正文关键词（给正文定结构）。
 * 只查**任务 PR 区段**（见 `TASK_PR_SECTIONS`），不整文件扫——项目收口 PR 的 `--body-file`
 * 与提交信息模板里的「为什么改 / 验证方式」都是正当用法，整文件扫会误红。
 */
const TASK_PR_FORBIDDEN_TOKENS = ['--draft', 'gh pr ready', '--body-file', '为什么改', '怎么验', '风险与回滚'] as const

/**
 * 任务 PR 的文本区段：起止锚点**只认结构性句子**（步骤标题 / 清单项 → 下一个同级结构），不认内容语义。
 *
 * 锚点写错时切片返回 `null`，断言先在这里变红，而不是让「不含禁词」静默成立。
 * `source` 区分切哪份文本：`prefix` 的那两段从 Developer prefix 里切（`cordis.patch.yml`
 * 一个文件装四段人设，整文件切会切到 Tester / Reviewer 那几段）。
 * `expect` 是该段自带的标记句：切片落错步骤时靠它红，而不是靠禁词（禁词不在的段落永远「干净」）。
 *
 * 为什么检查清单那段的 end 是下一条 `- [ ]` 而不是文件尾：文件尾还挂着「七、项目收尾」的
 * `--body-file`，放到文件尾会让正当用法假红。
 */
const TASK_PR_SECTIONS = [
  {
    label: 'dev-worktree-git 的「5. 开任务 PR」',
    source: 'skill',
    start: '5. 开任务 PR',
    end: '硬约束：',
    expect: 'gh pr create',
  },
  {
    label: 'dev-worktree-git 检查清单里的任务 PR 那一项',
    source: 'skill',
    start: '- [ ] 任务 PR 的 base',
    end: '- [ ] push 后',
    expect: '任务 PR 的 base',
  },
  {
    label: 'cordis.patch.yml 的 Developer 交付步骤',
    source: 'prefix',
    start: '5. 交付：',
    end: '角色边界：',
    expect: 'gh pr create',
  },
  {
    label: 'cordis.patch.yml 的 Developer 开工前检查',
    source: 'prefix',
    start: '开工前检查：',
    end: '破坏性操作红线：',
    // 标记句选「`delivery_mode`」（清单第一项）而不是「开任务 PR」：后者正是可能被改写 / 被注入
    // 措辞替换的那一项，用它当标记会让注入样本假红在「切错段」上，掩盖真正要验的禁词判定。
    expect: '`delivery_mode`',
  },
] as const

/** 递归列出目录下的 `*.md`（返回绝对路径，已排序）。 */
function listMarkdownFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listMarkdownFiles(full))
    else if (entry.name.endsWith('.md')) files.push(full)
  }
  return files.sort()
}

/** 相对仓库根的路径，报错信息里可读。 */
function rel(file: string): string {
  return path.relative(REPO_ROOT, file)
}

interface ScannedFile {
  readonly rel: string
  readonly text: string
}

/** 读一份待检文件；用绝对路径读，避免 cwd 差异。 */
function readScanned(file: string): ScannedFile {
  return { rel: rel(file), text: readFileSync(file, 'utf8') }
}

/** 全仓反向断言的语料：两个目录下的 md + 三个清单文件。 */
function reverseCorpus(): ScannedFile[] {
  const files = [
    ...REVERSE_SCAN_DIRS.flatMap((dir) => listMarkdownFiles(path.join(REPO_ROOT, dir))),
    ...REVERSE_SCAN_FILES.map((file) => path.join(REPO_ROOT, file)),
  ]
  return files.map(readScanned)
}

/** 按共享指纹表扫一份文件，返回 `文件:行 → 指纹名`（按行匹配，指纹不跨行）。 */
function findCapabilityTokens(entry: ScannedFile, fingerprints: readonly CapabilityFingerprint[]): string[] {
  const hits: string[] = []
  entry.text.split(/\r?\n/).forEach((line, index) => {
    for (const fingerprint of fingerprints) {
      if (fingerprint.hit(line)) hits.push(`${entry.rel}:${index + 1} → ${fingerprint.value}`)
    }
  })
  return hits
}

/**
 * 取含 `markers` 的围栏代码块（锚点落在块**内部**时用这个）。
 *
 * 派发模板的锚点是块内首行（📋 任务上下文），所以定位只按锚点，不按内容语义定位。
 */
function fenceBlockContaining(text: string, markers: readonly string[]): string | null {
  const lines = text.split(/\r?\n/)
  let open = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^[ \t]*```/.test(lines[i])) continue
    if (open === -1) {
      open = i
      continue
    }
    const body = lines.slice(open + 1, i).join('\n')
    open = -1
    if (markers.every((marker) => body.includes(marker))) return body
  }
  return null
}

/** 截取 `start` 到其后第一个 `end` 之间的正文；任一端缺失返回 `null`。 */
function sliceBetween(text: string, start: string, end: string): string | null {
  const from = text.indexOf(start)
  if (from === -1) return null
  const to = text.indexOf(end, from + start.length)
  if (to === -1) return null
  return text.slice(from, to)
}

/** 递归收集 YAML 里所有 `prefix` 文本（三段人设前缀就写在这个字段上）。 */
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

/** 把回执段拆成「要素名 → 该条目的正文（含续行）」；非要素条目也照收，不判不合格。 */
function receiptBullets(receipt: string): Map<string, string> {
  const bullets = new Map<string, string>()
  let current: string | null = null
  for (const line of receipt.split(/\r?\n/)) {
    const match = /^\s*- ([^：]+)：(.*)$/.exec(line)
    if (match) {
      current = match[1].trim()
      bullets.set(current, match[2])
      continue
    }
    if (current !== null) bullets.set(current, `${bullets.get(current) ?? ''}${line.trim()}`)
  }
  return bullets
}

/**
 * 回执四要素的问题清单：缺条目、只有标签没内容、没写到该要素的内容关键词。
 *
 * 只要求「四条必须齐」，不要求「只能有四条」——回执里另有过程 / 备注类条目不算错。
 */
function receiptProblems(receipt: string): string[] {
  const bullets = receiptBullets(receipt)
  const problems: string[] = []
  for (const { element, keyword } of RECEIPT_ELEMENT_KEYWORDS) {
    const body = bullets.get(element)
    if (body === undefined) {
      problems.push(`回执缺要素「${element}」`)
      continue
    }
    if (body.trim().length < 8) problems.push(`回执要素「${element}」只有标签没有内容`)
    else if (!body.includes(keyword)) problems.push(`回执要素「${element}」没写到关键词「${keyword}」`)
  }
  return problems
}

/** 扫出一段文本里的任务 PR 产物约束词（按词查，不按语义查）。 */
function taskPrForbiddenHits(section: string): string[] {
  return TASK_PR_FORBIDDEN_TOKENS.filter((token) => section.includes(token))
}

/** 从模板块里按行首 `N. ` 抽字段号（允许前导空白，顺序即出现顺序）。 */
function extractFieldNumbers(block: string): number[] {
  const numbers: number[] = []
  for (const line of block.split(/\r?\n/)) {
    const match = /^\s*(\d{1,2})[.、]\s/.exec(line)
    if (match) numbers.push(Number(match[1]))
  }
  return numbers
}

describe('3. Developer 交付口径', () => {
  it('Developer prefix 的回执四要素各有内容', () => {
    const prefixes = collectPrefixes(parse(readFileSync(PATCH_FILE, 'utf8')) as unknown)
    expect(prefixes.length, 'cordis.patch.yml 里一个 persona prefix 都没解析出来').toBeGreaterThan(0)

    const developerPrefixes = prefixes.filter((prefix) => prefix.includes('你是 Developer 子 agent'))
    expect(developerPrefixes, 'cordis.patch.yml 里定位不到唯一的 Developer prefix').toHaveLength(1)
    const prefix = developerPrefixes[0] as string
    expect(prefix.trim().length, 'Developer prefix 是空的').toBeGreaterThan(0)

    // 回执四要素：只取回执那一段，避免「风险」等词散落在别处造成误判。
    const receipt = sliceBetween(prefix, '回执凑齐四要素', '另（取证手法')
    expect(receipt, '回执四要素那一段定位不到（锚点句变了？）').not.toBeNull()
    const receiptText = receipt as string
    expect(receiptText.trim().length, '回执四要素那段是空的').toBeGreaterThan(0)
    expect(receiptProblems(receiptText), '回执四要素不齐或缺内容').toEqual([])

    // 允许非要素条目：多写一条「过程」不该判不合格。
    expect(
      receiptProblems(`${receiptText}\n                - 过程：见会话回执\n`),
      '多一条非要素条目被误判成不合格',
    ).toEqual([])
    // 防空转：把某条的內容关键词拿掉，必须判出问题（证明「只有标签」拦得住）。
    expect(
      receiptProblems(receiptText.replace('残余风险与回滚口径', '见上')),
      '要素只剩标签时仍然合格，说明四要素只查了标签',
    ).toHaveLength(1)

    // 防空转：定位到的确实是 Developer 那一段，而不是把三段 prefix 串在一起——
    // 串起来的话「四要素」可能来自 Tester / Reviewer。
    expect(prefix, '定位到的段落里混进了 Tester 人设').not.toContain('你是 Tester 子 agent')
    expect(prefix, '定位到的段落里混进了 Reviewer 人设').not.toContain('你是 Reviewer 子 agent')
  })
})

describe('4. 派发契约模板', () => {
  it('模板字段 1–11 连续，无第 12 项、无 §2.3 残留', () => {
    const contractText = readFileSync(DISPATCH_CONTRACT_SKILL, 'utf8')
    expect(contractText.trim().length, `${rel(DISPATCH_CONTRACT_SKILL)} 是空的`).toBeGreaterThan(0)

    const template = fenceBlockContaining(contractText, ['📋 任务上下文'])
    expect(template, '派发契约里找不到 11 字段模板块（📋 任务上下文）').not.toBeNull()
    const block = template as string

    // 「没抽到编号」与「编号不连续」分开报：前者是编号形态变了，后者是真有字段被删 / 加。
    const numbers = extractFieldNumbers(block)
    expect(numbers.length, '模板块里一个字段号都没抽到（编号形态可能变了）').toBeGreaterThan(0)
    expect(numbers, `模板字段号不是 1–11 连续：${numbers.join(',')}`).toEqual([...DISPATCH_FIELD_NUMBERS])

    // 防空转之一：整体缩进 2 格仍应抽得到（模板被挪进列表项时不会假红）。
    expect(
      extractFieldNumbers(block.split('\n').map((line) => `  ${line}`).join('\n')),
      '模板块整体缩进后抽不到字段号',
    ).toEqual([...DISPATCH_FIELD_NUMBERS])

    // 防空转之二：多塞一个「12.」，抽取函数必须看得见。
    expect(extractFieldNumbers(`${block}\n12. 越界字段`)).toEqual([...DISPATCH_FIELD_NUMBERS, 12])

    expect(contractText, '派发契约里还有「第 12 项」残留').not.toMatch(/第\s*12\s*项/)
    expect(contractText, '派发契约里还有 §2.3 残留').not.toMatch(/§\s*2\.3/)
  })
})

describe('5. 全仓反向断言', () => {
  it('skills / 人设 / 配置零命中能力指令指纹（正则口径，含注释行）', () => {
    const corpus = reverseCorpus()
    expect(corpus.length, '扫描面为空：路径写错或目录读不到').toBeGreaterThan(0)

    // 防空转之一：范围必须真的覆盖到每类文件（少一类就等于少一道检查）。
    const rels = corpus.map((entry) => entry.rel)
    // 用常量拼出来，而不是再写一遍路径字面量：路径改了这里跟着改，不会两处漂移。
    for (const expected of [rel(LEADER_PERSONA), rel(PATCH_FILE), 'AGENTS.md', 'README.md']) {
      expect(rels, `扫描面缺 ${expected}`).toContain(expected)
    }
    expect(rels.filter((file) => file.startsWith('skills/dev/')).length).toBeGreaterThan(10)

    // 防空转之二：每份文件都得有内容，总字符数有下限（读空、只读到 frontmatter 都要先红）。
    for (const entry of corpus) {
      expect(entry.text.trim().length, `${entry.rel} 是空的`).toBeGreaterThan(0)
    }
    const totalChars = corpus.reduce((sum, entry) => sum + entry.text.length, 0)
    expect(totalChars, `扫描面只有 ${totalChars} 字符，明显没读到正文`).toBeGreaterThan(100_000)

    // 防空转之三：禁列自身不许被削——指纹集与独立写出的期望值集必须逐值相等
    // （派生期望会跟着被删的数组一起缩水，删掉一行仍然全绿）。
    expect(
      CAPABILITY_INSTRUCTION_FINGERPRINTS.map((fingerprint) => fingerprint.value).sort(),
      '回流指纹集与期望值集不一致：缺项会让对应反向断言静默失明',
    ).toEqual([...CAPABILITY_INSTRUCTION_EXPECTED_VALUES].sort())

    // 防空转之四：每条指纹的变体都要命中，插字 / 无分隔符的样本必须不命中。
    // 字段类还要认「名字被拆开」的写法（`SKILL TOOL：` / `SKILL-TOOL=`）：拆开仍是同一个锚点。
    for (const fingerprint of CAPABILITY_INSTRUCTION_FINGERPRINTS) {
      const spaced = fingerprint.value.split('_').join(' ')
      const dashed = fingerprint.value.split('_').join('-')
      const variants =
        fingerprint.kind === '字段'
          ? [
              `${fingerprint.value}=node-ts`,
              `${fingerprint.value}:node-ts`,
              `${fingerprint.value}：node-ts`,
              `${fingerprint.value} ： node-ts`,
              `${fingerprint.value}\t= node-ts`,
              `${spaced}：缺省也要声明`,
              `${dashed}=node-ts`,
            ]
          : [
              fingerprint.value,
              [...fingerprint.value].join(' '),
              [...fingerprint.value].join('  '),
            ]
      for (const variant of variants) {
        expect(fingerprint.hit(variant), `指纹 ${fingerprint.value} 没命中变体「${variant}」`).toBe(true)
      }
      const miss =
        fingerprint.kind === '字段'
          ? `这段只提到 ${fingerprint.value} 这个词，没有分隔符`
          : [...fingerprint.value].join('的')
      expect(fingerprint.hit(miss), `指纹 ${fingerprint.value} 误命中了无关文本「${miss}」`).toBe(false)
    }

    // 防空转之五（左边界）：别人的字段名不算回流——`PREF：` / `MYSKILL=` / `TASK_STACK：` 都带着
    // 相邻的字母或下划线，与 `stackNamePattern` 同口径必须判不中。
    const foreignFields: ReadonlyArray<readonly [string, string]> = [
      ['PREF：node-ts', 'REF'],
      ['MYSKILL=x', 'SKILL'],
      ['TASK_STACK：x', 'STACK'],
    ]
    for (const [foreign, owner] of foreignFields) {
      const fingerprint = CAPABILITY_INSTRUCTION_FINGERPRINTS.find((entry) => entry.value === owner)
      expect(fingerprint, `回流指纹里没有 ${owner}`).toBeDefined()
      expect((fingerprint as CapabilityFingerprint).hit(foreign), `${owner} 误命中了别人的字段名「${foreign}」`).toBe(
        false,
      )
    }

    // 禁列边界：「栈 skill」是正当用法的名字，不在指纹表里，也不会被现有指纹命中
    // （不给它加搭配守卫——AGENTS.md 有「栈 skill 的『## 检测信号』必须是首节」这类正当治理句）。
    expect(
      CAPABILITY_INSTRUCTION_FINGERPRINTS.map((fingerprint) => fingerprint.value),
      '「栈 skill」不该进禁列',
    ).not.toContain('栈 skill')
    const legitSample = '读对应栈 skill 的评审要点；AGENTS.md：栈 skill 的『## 检测信号』必须是首节'
    for (const fingerprint of CAPABILITY_INSTRUCTION_FINGERPRINTS) {
      expect(fingerprint.hit(legitSample), `「栈 skill」的正当用法被 ${fingerprint.value} 误命中`).toBe(false)
    }
    // 正向对照：这批文件里「栈 skill」大量存在，说明读到的是真正文而不是空壳。
    const legitHits = corpus.reduce((sum, entry) => sum + entry.text.split('栈 skill').length - 1, 0)
    expect(legitHits, '扫描面里一个「栈 skill」都没有，说明读的不是这批文件').toBeGreaterThan(0)

    const hits = corpus.flatMap((entry) => findCapabilityTokens(entry, CAPABILITY_INSTRUCTION_FINGERPRINTS))
    expect(hits, `能力指令回流：${hits.join(' | ')}`).toEqual([])
  })
})

describe('6. 任务 PR 产物约束不得回流', () => {
  it('任务 PR 的四段文本里没有草案参数 / 转 ready / 正文文件 / 三层正文关键词', () => {
    // 覆盖门槛：少一段就少一处设防（锚点表被削时先红，而不是静默少查一段）。
    expect(TASK_PR_SECTIONS.length, `任务 PR 区段只剩 ${TASK_PR_SECTIONS.length} 段`).toBe(4)

    const skillText = readFileSync(WORKTREE_GIT_SKILL, 'utf8')
    const patchText = readFileSync(PATCH_FILE, 'utf8')
    // 防空转之一：两份源文件读成空串时，下面所有切片都会失败得很隐蔽。
    expect(skillText.trim().length, `${rel(WORKTREE_GIT_SKILL)} 是空的`).toBeGreaterThan(0)
    expect(patchText.trim().length, `${rel(PATCH_FILE)} 是空的`).toBeGreaterThan(0)

    const prefixes = collectPrefixes(parse(patchText) as unknown)
    const developerPrefixes = prefixes.filter((prefix) => prefix.includes('你是 Developer 子 agent'))
    expect(developerPrefixes, 'cordis.patch.yml 里定位不到唯一的 Developer prefix').toHaveLength(1)
    const prefix = developerPrefixes[0] as string

    // 逐段切、逐段断言：切不出来 / 切空 / 切错段都要先红，否则「不含禁词」会静默成立。
    const sliced = TASK_PR_SECTIONS.map((section) => ({
      label: section.label,
      text: sliceBetween(section.source === 'skill' ? skillText : prefix, section.start, section.end),
      expect: section.expect,
    }))
    for (const section of sliced) {
      expect(section.text, `${section.label} 切不出来（锚点句变了？）`).not.toBeNull()
      const text = section.text as string
      // 防空转之二：切出来的不能只是标题行——每段都自带标记句，落错步骤就红。
      expect(text.trim().length, `${section.label} 是空的`).toBeGreaterThan(0)
      expect(text, `${section.label} 里没有「${section.expect}」，切的不是那一段`).toContain(section.expect)

      const hits = taskPrForbiddenHits(text)
      expect(hits, `${section.label} 又出现产物约束词：${hits.join(' / ')}`).toEqual([])
    }

    // 放行项按**语义**判定，不绑逐字形态：换引号、换路径都不该假红，整节消失才该红。
    // · 项目收口 PR（base = main）的正文走文件——「七、项目收尾」整节允许 `--body-file`；
    // · 提交信息模板里的「为什么改 / 验证方式」属 commit 正文，不是 PR 正文。
    const wrapUpSection = sliceBetween(skillText, '## 七、项目收尾：一个 PR', '## 八、清理')
    expect(wrapUpSection, 'dev-worktree-git 里切不出「七、项目收尾」那一节（标题变了？）').not.toBeNull()
    expect(
      wrapUpSection as string,
      '收口 PR 一节里没有 --body-file：本条守卫放行的是它，不是把它一起清掉',
    ).toContain('--body-file')

    const commitSection = sliceBetween(skillText, '## 五、Conventional Commits', '## 六、提交前检查')
    expect(commitSection, 'dev-worktree-git 里切不出「五、Conventional Commits」那一节（标题变了？）').not.toBeNull()
    expect(
      commitSection as string,
      '提交信息模板里的「为什么改」被删了：它是 commit 正文，不在任务 PR 区段内',
    ).toContain('为什么改')

    // 判定链路防空转（内存样本，不落盘）：拿**真实切出来的区段**拼上禁词必须命中——
    // 只测合成串证明不了「切片 + 判定」这条链路本身是红的路径。
    const realSection = sliced[0].text as string
    expect(realSection.trim().length, '拿不到真实区段做注入样本').toBeGreaterThan(0)
    expect(
      taskPrForbiddenHits(`${realSection} --draft`),
      '真实区段拼上 --draft 仍判「干净」，说明切片与判定没接上',
    ).toEqual(['--draft'])

    // 六个禁词逐个都要判得出来，正当的建 PR 句不许误伤。
    for (const token of TASK_PR_FORBIDDEN_TOKENS) {
      expect(
        taskPrForbiddenHits(`gh pr create --base feature/x --head task/x ${token}`),
        `禁词「${token}」没判出来，这条守卫对它是空转`,
      ).toEqual([token])
    }
    expect(
      taskPrForbiddenHits('开任务 PR（gh pr create --base feature/x --head task/x）；回报任务 PR 链接 + 退出码'),
      '正当的建 PR 句被误判成产物约束',
    ).toEqual([])
  })
})
