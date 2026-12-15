/**
 * 共享运行时契约层：日志、服务探测、领域 Skill 注册。
 *
 * 四个角色包的 plugin.ts 同源，合并后只保留这一份。宿主层插件（dev-domain）
 * 单独在 `host.ts`，preset 层资产插件工厂在 `assets.ts`。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import {
  planFirmwareSkillRegistrations,
  type FirmwareSkill,
  type SkippedFirmwareSkill,
} from './firmware.js'

export interface DomainLogger {
  warn(message: string, error?: unknown): void
}

interface LoggerLike {
  warn?: (...args: unknown[]) => void
}

export function createDomainLogger(raw: unknown, scope: string): DomainLogger {
  const logger =
    raw !== null && typeof raw === 'object' ? (raw as LoggerLike) : undefined
  const prefix = `[${scope}]`
  return {
    warn(message: string, error?: unknown): void {
      if (typeof logger?.warn === 'function') {
        if (error === undefined) logger.warn(`${prefix} ${message}`)
        else logger.warn(`${prefix} ${message}`, error)
        return
      }
      if (error === undefined) console.warn(`${prefix} ${message}`)
      else console.warn(`${prefix} ${message}`, error)
    },
  }
}

export function readService(ctx: Context, serviceName: string): unknown {
  const getter = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof getter === 'function') {
    try {
      const value = getter.call(ctx, serviceName)
      if (value !== undefined) return value
    } catch {
      // 落到属性读取
    }
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[serviceName]
  } catch {
    return undefined
  }
}

/**
 * 只探测服务是否存在，不要求当前 ctx 声明过 inject。
 */
export function peekService(ctx: Context, serviceName: string): unknown {
  const reflect = (ctx as unknown as {
    reflect?: { get?: (name: string, strict?: boolean) => unknown }
  }).reflect
  if (reflect !== undefined && typeof reflect.get === 'function') {
    try {
      return reflect.get.call(reflect, serviceName, false)
    } catch {
      // 落到 readService
    }
  }
  return readService(ctx, serviceName)
}

interface SkillDefinitionLike {
  readonly name?: string
  readonly provider?: string
  readonly content?: string
}

interface SkillRegistryLike {
  register(skill: SkillRegistration): () => void
  get?(name: string): Promise<SkillDefinitionLike | undefined>
}

function readSkillRegistry(ctx: Context): SkillRegistryLike | undefined {
  const service = peekService(ctx, 'skills')
  if (
    service !== null &&
    typeof service === 'object' &&
    typeof (service as SkillRegistryLike).register === 'function'
  ) {
    return service as SkillRegistryLike
  }
  return undefined
}

const registeredByContext = new WeakMap<object, Set<string>>()

function claimedNames(ctx: Context): Set<string> {
  const key = ctx as unknown as object
  let names = registeredByContext.get(key)
  if (names === undefined) {
    names = new Set<string>()
    registeredByContext.set(key, names)
  }
  return names
}

function describeSkipped(skipped: readonly SkippedFirmwareSkill[]): string {
  return skipped
    .map((item) =>
      item.reason === 'duplicate-declaration'
        ? `${item.name}（声明内重名）`
        : `${item.name}（注册表已有同名 Skill，保留已有条目）`,
    )
    .join('、')
}

function verifyRegistrationWinner(
  registry: SkillRegistryLike,
  registration: SkillRegistration,
  logger: DomainLogger,
): void {
  const get = registry.get
  if (typeof get !== 'function') return

  let pending: Promise<SkillDefinitionLike | undefined>
  try {
    pending = Promise.resolve(get.call(registry, registration.name))
  } catch {
    return
  }

  void pending.then(
    (found) => {
      if (found === undefined) {
        logger.warn(`固件 Skill "${registration.name}" 注册后仍不可见（skills.get() 返回 undefined）`)
        return
      }
      if (typeof found.provider === 'string' && found.provider !== 'runtime') {
        logger.warn(
          `同名 Skill "${registration.name}" 已由 provider "${found.provider}" 提供，领域固件版本未生效（保留已有条目）`,
        )
        return
      }
      if (typeof found.content === 'string' && found.content !== registration.content) {
        logger.warn(
          `同名 Skill "${registration.name}" 的正文与领域固件版本不一致（可能已被其它来源抢先注册），保留已有条目`,
        )
      }
    },
    () => {
      // 核验是尽力而为：`get()` 失败不应影响安装。
    },
  )
}

/**
 * 把领域声明的 Skill 静态注册进 `ctx.skills`；中途失败原子回滚，调用方按 LIFO 反注册。
 */
export function registerDomainFirmwareSkills(
  ctx: Context,
  skills: readonly FirmwareSkill[] | undefined,
  logger: DomainLogger = createDomainLogger(readService(ctx, 'logger'), 'dsh-dev-company'),
  options: { readonly verifyWinner?: boolean } = {},
): Array<() => void> {
  const registry = readSkillRegistry(ctx)
  if (registry === undefined) {
    logger.warn(
      `ctx.skills 缺失或不支持 register()，跳过领域 Skill 注册（降级：${skills?.length ?? 0} 个 Skill 在会话中不可见）`,
    )
    return []
  }

  const claimed = claimedNames(ctx)
  const plan = planFirmwareSkillRegistrations(skills, { skip: (name) => claimed.has(name) })
  if (plan.skipped.length > 0) {
    logger.warn(`跳过 ${plan.skipped.length} 个领域 Skill：${describeSkipped(plan.skipped)}`)
  }

  const unregisters: Array<() => void> = []
  const registered: string[] = []
  try {
    for (const registration of plan.registrations) {
      const unregister = registry.register(registration)
      if (typeof unregister !== 'function') {
        throw new TypeError(
          `ctx.skills.register("${registration.name}") 未返回 unregister 函数（实际为 ${typeof unregister}）`,
        )
      }
      unregisters.push(unregister)
      registered.push(registration.name)
      claimed.add(registration.name)
      if (options.verifyWinner ?? true) verifyRegistrationWinner(registry, registration, logger)
    }
  } catch (error) {
    const rolledBack: string[] = []
    for (let index = unregisters.length - 1; index >= 0; index -= 1) {
      try {
        unregisters[index]?.()
        claimed.delete(registered[index] as string)
        rolledBack.push(registered[index] as string)
      } catch (rollbackError) {
        logger.warn(`回滚领域 Skill "${registered[index]}" 失败`, rollbackError)
      }
    }
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`[dsh-dev-company] 注册领域 Skill 失败（已回滚 [${rolledBack.join(', ')}]）：${detail}`)
  }

  return unregisters.map((unregister, index) => () => {
    try {
      unregister()
    } finally {
      claimed.delete(registered[index] as string)
    }
  })
}
