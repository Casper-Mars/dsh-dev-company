/**
 * 固件 SKILL 的加载、解析与 `ctx.skills.register()` 参数构造。
 *
 * 语义与四个角色包一致（读取 SKILL.md、解析 frontmatter、剥离 frontmatter、
 * 构造 SkillRegistration），只把报错前缀统一为 `[dsh-dev-company]`。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'

export interface FirmwareSkill {
  readonly name: string
  /** 声明侧的一句话描述（缺省时用 frontmatter.description）。 */
  readonly description?: string
  readonly dir?: string
  readonly markdown?: string
}

/** SKILL 文件名（上游 skill-filesystem provider 只认这个文件名）。 */
export const SKILL_FILE = 'SKILL.md'

const FRONTMATTER_FENCE = '---'

const FRONTMATTER_PATTERN = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/

export interface ParsedFirmwareSkill {
  readonly name: string
  readonly description: string
  readonly whenToUse: string
  readonly content: string
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

export function parseFirmwareSkillMarkdown(
  markdown: string,
  source = '<inline>',
): ParsedFirmwareSkill {
  const normalized = markdown.replace(/^\uFEFF/, '')
  const match = FRONTMATTER_PATTERN.exec(normalized)
  if (match === null) {
    throw new Error(
      `[dsh-dev-company] 固件 SKILL "${source}" 缺少 YAML frontmatter（必须以 "${FRONTMATTER_FENCE}" 开头并以 "${FRONTMATTER_FENCE}" 结束）`,
    )
  }

  const fields = new Map<string, string>()
  for (const rawLine of (match[1] as string).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    const value = unquote(line.slice(separator + 1).trim())
    if (key !== '') fields.set(key, value)
  }

  for (const key of ['name', 'description', 'whenToUse'] as const) {
    const value = fields.get(key)?.trim()
    if (value === undefined || value === '') {
      throw new Error(`[dsh-dev-company] 固件 SKILL "${source}" 的 frontmatter 缺少非空字段 "${key}"`)
    }
  }

  return {
    name: (fields.get('name') as string).trim(),
    description: (fields.get('description') as string).trim(),
    whenToUse: (fields.get('whenToUse') as string).trim(),
    content: normalized.slice(match[0].length),
  }
}

export function firmwareSkillDir(name: string): string {
  return fileURLToPath(new URL(`../skills/${name}`, import.meta.url))
}

export function firmwareSkillPath(name: string, dir = firmwareSkillDir(name)): string {
  return join(dir, SKILL_FILE)
}

export function loadFirmwareMarkdown(name: string, dir?: string): string {
  const path = firmwareSkillPath(name, dir)
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`[dsh-dev-company] 无法读取固件 SKILL "${path}"：${reason}`)
  }
}

export function buildFirmwareSkillRegistration(skill: FirmwareSkill): SkillRegistration {
  const dir = skill.dir ?? firmwareSkillDir(skill.name)
  const path = firmwareSkillPath(skill.name, dir)
  const markdown = skill.markdown ?? loadFirmwareMarkdown(skill.name, dir)
  const parsed = parseFirmwareSkillMarkdown(markdown, path)
  if (parsed.name !== skill.name) {
    throw new Error(
      `[dsh-dev-company] 固件 SKILL 声明名与 frontmatter.name 不一致：声明 "${skill.name}"、frontmatter "${parsed.name}"（${path}）`,
    )
  }

  return {
    name: skill.name,
    description: skill.description ?? parsed.description,
    whenToUse: parsed.whenToUse,
    path,
    source: 'runtime',
    resourceBase: { kind: 'directory', path: dirname(path) },
    content: parsed.content,
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

export interface SkippedFirmwareSkill {
  readonly name: string
  readonly reason: 'duplicate-declaration' | 'already-registered'
}

export interface FirmwareSkillPlan {
  readonly registrations: readonly SkillRegistration[]
  readonly skipped: readonly SkippedFirmwareSkill[]
}

export interface PlanFirmwareSkillOptions {
  readonly skip?: (name: string) => boolean
}

export function planFirmwareSkillRegistrations(
  skills: readonly FirmwareSkill[] | undefined,
  options: PlanFirmwareSkillOptions = {},
): FirmwareSkillPlan {
  const registrations: SkillRegistration[] = []
  const skipped: SkippedFirmwareSkill[] = []
  const declared = new Set<string>()

  for (const skill of skills ?? []) {
    if (declared.has(skill.name)) {
      skipped.push({ name: skill.name, reason: 'duplicate-declaration' })
      continue
    }
    declared.add(skill.name)
    if (options.skip?.(skill.name) === true) {
      skipped.push({ name: skill.name, reason: 'already-registered' })
      continue
    }
    registrations.push(buildFirmwareSkillRegistration(skill))
  }

  return { registrations, skipped }
}
