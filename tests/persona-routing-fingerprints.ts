/**
 * 人设层「能力路由」指纹表——`tests/knowledge-layering.spec.ts` 与 `tests/patch.spec.ts`
 * 反向断言的唯一口径。
 *
 * 为什么要一张表：两份 spec 各写半张（一份只查字段、另一份只查栈名）时，删文本会走到
 * 「一份绿、另一份红」的不等宽状态，人只能靠肉眼记住两份的差集。这里一张表 + 一套匹配语义，
 * 两份 spec 只负责挑被检查的文本。
 *
 * 按用途拆成三组导出，别混用：
 * - `PERSONA_ROUTING_FINGERPRINTS`：字段 + 短语 + 七个栈名（`knowledge-layering` §3 与 `patch.spec`
 *   用它查三段 preset prefix——prefix 里的判栈清单本来就点名栈名）；
 * - `LEADER_MD_FORBIDDEN_FINGERPRINTS`：字段 + 「按栈加载」+「判栈」（`knowledge-layering` §3.1 用它查
 *   `src/roles/dev/persona/LEADER.md`）。`LEADER.md` 里的「栈 skill」字样与栈名是 Leader 自己的派发口径与检查清单
 *   （例如「未预加载栈 skill（node-ts / react / …）」这一条），不在本卡也不在删文本卡的删除范围内，
 *   因此不纳入——纳入会把它钉成永远解除不掉的红；
 * - `CAPABILITY_INSTRUCTION_FINGERPRINTS`：正则口径的「能力指令回流」指纹（字段 + 两条短语），
 *   `deliverable-contract.spec.ts` 的全仓反向断言用它。与上面两组的分工见该导出上方的注释。
 *
 * 三类指纹：
 * - 字段：`STACK=` / `SKILL=` / `DETECT=` / `SKILL_TOOL=`（#26 撤除的四个锚点），
 *   外加 `REF=`（#19 撤除的旧字段，继续钉住不许回来）；
 * - 短语：`按栈加载` / `栈 skill`；
 * - 栈名：七个栈 skill 名，按词边界匹配，避开 goal / ongoing / algorithm / go.mod 这类裸子串误报。
 *
 * 刻意不放进来的：不带等号的字段写法（如 `STACK` / `SKILL` / `DETECT` 连写的那种表述）——
 * 那属于后续「全仓反向机检」卡的范围，本卡加进来只会多出一批当下没人负责删的红点。
 */

export type RoutingFingerprintKind = '字段' | '短语' | '栈名'

export type RoutingFingerprint = {
  kind: RoutingFingerprintKind
  value: string
  /** 命中判定：字段 / 短语走子串，栈名走词边界（理由见 stackNamePattern）。 */
  hit: (text: string) => boolean
}

export const ROUTING_FIELDS = ['STACK=', 'SKILL=', 'DETECT=', 'SKILL_TOOL=', 'REF='] as const
export const ROUTING_PHRASES = ['按栈加载', '栈 skill'] as const
export const ROUTING_STACK_NAMES = ['node-ts', 'react', 'react-ui', 'go', 'python', 'harmony-arkts', 'rust'] as const

/**
 * 栈名的词边界正则。两侧不对称，是有意的：
 *
 * - 左边界 `(?<![\w.-])`：左边紧邻字母 / 数字 / 下划线 / 连字符 / 点时不算点名（挡 `algorithm`、
 *   `ongoing`、`value.react`）；
 * - 右边界 `(?![\w-])`：只挡字母 / 数字 / 下划线 / 连字符，**不吃** `.`——句末句点与扩展名是常见写法，
 *   `go.`、`react.js`、`node-ts.` 都是真点名，必须判得出来；
 * - 唯一给 `.` 的例外是 `go` + `.mod`：`go.mod` 是文件名不是栈名，额外用 `(?!\.mod)` 排除；
 * - `/`、反引号、空格算边界：`skills/dev/node-ts/SKILL.md` 里的 `node-ts` 必须判得出来。
 *
 * 对照用例见 `tests/patch.spec.ts` 的「栈名按词边界匹配」一条（miss = goal / ongoing / algorithm /
 * go.mod / python3.12；hit = go. / react.js / node-ts. / skills/dev/node-ts/SKILL.md）。
 */
export function stackNamePattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rightBoundary = name === 'go' ? '(?!\\.mod)(?![\\w-])' : '(?![\\w-])'
  return new RegExp(`(?<![\\w.-])${escaped}${rightBoundary}`)
}

const fieldFingerprints: readonly RoutingFingerprint[] = ROUTING_FIELDS.map((value) => ({
  kind: '字段',
  value,
  hit: (text: string) => text.includes(value),
}))

const phraseFingerprints: readonly RoutingFingerprint[] = ROUTING_PHRASES.map((value) => ({
  kind: '短语',
  value,
  hit: (text: string) => text.includes(value),
}))

const stackNameFingerprints: readonly RoutingFingerprint[] = ROUTING_STACK_NAMES.map((value) => ({
  kind: '栈名',
  value,
  hit: (text: string) => stackNamePattern(value).test(text),
}))

/** 三段 preset prefix 用：字段 + 短语 + 七个栈名。 */
export const PERSONA_ROUTING_FINGERPRINTS: readonly RoutingFingerprint[] = [
  ...fieldFingerprints,
  ...phraseFingerprints,
  ...stackNameFingerprints,
]

/**
 * 人设专禁的短语：只进 `LEADER_MD_FORBIDDEN_FINGERPRINTS`，不进三段 prefix 那组
 * （prefix 面另有口径，且这个词是人设自己的禁令——见下面的长注释）。
 */
const LEADER_MD_ONLY_PHRASES = ['判栈'] as const

const leaderOnlyPhraseFingerprints: readonly RoutingFingerprint[] = LEADER_MD_ONLY_PHRASES.map((value) => ({
  kind: '短语',
  value,
  hit: (text: string) => text.includes(value),
}))

/**
 * `src/roles/dev/persona/LEADER.md` 用：只禁字段类 + 「按栈加载」+「判栈」。
 *
 * 不纳入「栈 skill」与七个栈名：那是 Leader 自己的派发口径与检查清单（见文件头），删文本卡不删它们。
 *
 * 「判栈」为什么进禁列（t_26dev_9）：G1 的残留口径是「告诉子 agent 该判栈 / 该加载哪份栈 skill 的**指令句**
 * 算残留；讲判据住哪一节的**知识句**与规定文档该怎么写的**治理句**不算」（成文规则见 `AGENTS.md` §4.2），
 * 而人设对这两类都没有落脚点：知识句与治理句的落点是 `AGENTS.md` / `README.md`（那里逐行白名单登记），
 * 人设只写「派谁、核对什么」。所以 `LEADER.md` 里出现这个词就是能力路由——
 * 「编码前拆分：派 Developer，由它自己按仓库根清单文件判栈并加载对应栈 skill」正是这么写回来的
 * （本卡已删）。按「按栈加载」的口径只堵了后半个词，前半个词放行了整句，这就是当时的口径洞。
 */
export const LEADER_MD_FORBIDDEN_FINGERPRINTS: readonly RoutingFingerprint[] = [
  ...fieldFingerprints,
  ...phraseFingerprints.filter((fingerprint) => fingerprint.value === '按栈加载'),
  ...leaderOnlyPhraseFingerprints,
]

/**
 * `LEADER_MD_FORBIDDEN_FINGERPRINTS` 的期望值集，**独立写出**而不是从上面几个数组派生：
 * 派生出来的期望值会跟着被削的数组一起缩水，守卫就空转了（例如把「按栈加载」从短语组删掉，
 * 只剩「栈 skill」时，派生期望值同样不含它，`LEADER.md` 的该条断言从此失明）。
 */
export const LEADER_MD_EXPECTED_VALUES = [
  'STACK=',
  'SKILL=',
  'DETECT=',
  'SKILL_TOOL=',
  'REF=',
  '按栈加载',
  '判栈',
] as const

/**
 * 指纹表自身的防空转：某一整类指纹缺失时，对应的反向断言会静默失明（例如栈名类被删光，
 * 「不点名栈 skill」就永远为真）。返回缺的类别名，空数组 = 期望的类别都在。
 *
 * `expected` 显式传：两组表覆盖的类别不同（LEADER.md 组没有栈名类，不该被判「缺类」）。
 */
export function missingFingerprintKinds(
  fingerprints: readonly RoutingFingerprint[],
  expected: readonly RoutingFingerprintKind[] = ['字段', '短语', '栈名'],
): RoutingFingerprintKind[] {
  return expected.filter((kind) => !fingerprints.some((fingerprint) => fingerprint.kind === kind))
}
/**
 * 「能力指令回流」指纹——`tests/deliverable-contract.spec.ts` 第 5 条全仓反向断言的**唯一**口径。
 * 别在这张表之外再写第二份（第二份就会漂移成「一份绿、一份红」）。
 *
 * 与上面两组的分工：那两组走子串（人设层照抄才会命中，够用是因为 prefix 里出现的就是原文）；
 * 这组走**正则**，因为回流最常见的写法正是换分隔符 / 塞空格——`STACK ：`、`三 锚点`、`按 栈加载`
 * 都不是子串形态，却照样是「把撤掉的锚点写回来」。
 *
 * 三条边界（越界就变常红）：
 * - 字段类只认「名字 + 分隔符」（`=` / `:` / `：`，中间允许空白）：光出现 `STACK` 这个词不算；
 * - 「栈 skill」**不进来**：它是栈技能这类东西的名字（`AGENTS.md` 目录说明、配方 B 等处正当用法），
 *   禁了就是永久红；也**不给它加搭配守卫**——`AGENTS.md` 有「栈 skill 的『## 检测信号』必须是首节」
 *   这类正当治理句，搭配级守卫拦不住只会误红；
 * - 只拦词汇级回流：把 `STACK=` 意译成「栈字段」这类改写拦不住（见该 spec 的残余风险）。
 */
export type CapabilityFingerprint = {
  kind: '字段' | '短语'
  /** 语义名：报错文案与期望值集用它，与匹配式解耦（分隔符变体不改变名字）。 */
  value: string
  /** 判定式：分隔符 / 空格变体都要判得出来。不挂 /g，避免 lastIndex 影响复用。 */
  pattern: RegExp
  hit: (text: string) => boolean
}

/** 转义正则元字符（与 stackNamePattern 内的做法同口径）。 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 字段类判定式：`左边界 + 名字 + 分隔符`。
 *
 * 两处放宽/收紧都是有原因的：
 * - **左边界** `(?<![\w.-])`：与 `stackNamePattern` 同口径。没有它时 `PREF：x` 会命中 `REF`、
 *   `MYSKILL=x` 会命中 `SKILL`——那是别人的字段名，不是能力指令回流；
 * - **名字内部允许拆词** `[\s_-]*`：`SKILL_TOOL` 写成 `SKILL TOOL：` 或 `SKILL-TOOL=` 仍然是同一个
 *   被撤掉的锚点，只放宽分隔符不放宽字间空白就漏判。
 *
 * 分隔符只认 `=` / `:` / `：`（含前后空白）：光出现这个名字不算回流。
 */
export function capabilityFieldPattern(name: string): RegExp {
  const body = name.split('_').map(escapeRegExp).join('[\\s_-]*')
  return new RegExp(`(?<![\\w.-])${body}\\s*[=:：]`)
}

/** 短语类判定式：字与字之间允许空白（`三 锚点` / `按 栈加载` 都要判得出来）。 */
export function spacedPhrasePattern(phrase: string): RegExp {
  return new RegExp([...phrase].map(escapeRegExp).join('\\s*'))
}

/** 回流指纹的字段类名字：与 `ROUTING_FIELDS` 同源，但这里是裸名字（匹配式自带分隔符）。 */
export const CAPABILITY_FIELDS = ['STACK', 'SKILL', 'DETECT', 'SKILL_TOOL', 'REF'] as const

/** 回流指纹的短语类名字：「栈 skill」不在这里（见上方边界说明）。 */
export const CAPABILITY_PHRASES = ['按栈加载', '三锚点'] as const

function capabilityFingerprint(name: string, kind: '字段' | '短语'): CapabilityFingerprint {
  const pattern = kind === '字段' ? capabilityFieldPattern(name) : spacedPhrasePattern(name)
  return { kind, value: name, pattern, hit: (text: string) => pattern.test(text) }
}

/** 正则口径的回流指纹：5 个字段 + 2 条短语。 */
export const CAPABILITY_INSTRUCTION_FINGERPRINTS: readonly CapabilityFingerprint[] = [
  ...CAPABILITY_FIELDS.map((name) => capabilityFingerprint(name, '字段')),
  ...CAPABILITY_PHRASES.map((name) => capabilityFingerprint(name, '短语')),
]

/**
 * `CAPABILITY_INSTRUCTION_FINGERPRINTS` 的期望值集，**独立写出**而不是从上面派生：
 * 派生出来的期望值会跟着被削的数组一起缩水——把 `REF` 从 `CAPABILITY_FIELDS` 删掉时，
 * 派生期望值同样不含 `REF`，全仓反向断言从此对 `REF=` 失明（实测：删一行仍然全绿）。
 * 与 `LEADER_MD_EXPECTED_VALUES` 同一套路，只是这里存裸名字（匹配式另算）。
 */
export const CAPABILITY_INSTRUCTION_EXPECTED_VALUES = [
  'STACK',
  'SKILL',
  'DETECT',
  'SKILL_TOOL',
  'REF',
  '按栈加载',
  '三锚点',
] as const
