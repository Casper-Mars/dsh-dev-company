/**
 * preset 层资产插件工厂：按角色清单注册领域 Skill，可选注册 persona。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FirmwareSkill } from './firmware.js'
import { createDomainLogger, readService, registerDomainFirmwareSkills } from './plugin.js'

interface SystemPromptLike {
  section(section: { name: string; order: number; text: string }): () => void
  getSectionOrder(name: string): number
}

function readSystemPrompt(ctx: Context): SystemPromptLike | undefined {
  const value = readService(ctx, 'systemPrompt')
  if (
    value !== null
    && typeof value === 'object'
    && typeof (value as SystemPromptLike).section === 'function'
    && typeof (value as SystemPromptLike).getSectionOrder === 'function'
  ) {
    return value as SystemPromptLike
  }
  return undefined
}

export function createAssetsPlugin(
  id: string,
  skills: readonly FirmwareSkill[],
  persona?: string,
) {
  return {
    name: id,
    inject: [] as string[],
    apply(ctx: Context): void {
      const logger = createDomainLogger(readService(ctx, 'logger'), id)

      if (persona !== undefined) {
        ctx.effect(() => {
          const prompt = readSystemPrompt(ctx)
          if (prompt === undefined) {
            logger.warn('preset scope 缺少 systemPrompt 服务，persona 降级为不注入（Skill 注册不受影响）')
            return () => {}
          }
          return prompt.section({
            name: 'deployment:persona-prefix',
            order: prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
            text: persona,
          })
        }, `${id}:persona`)
      }

      ctx.effect(() => {
        const unregisters = registerDomainFirmwareSkills(ctx, skills, logger, {
          verifyWinner: false,
        })

        return () => {
          for (let index = unregisters.length - 1; index >= 0; index -= 1) {
            try {
              unregisters[index]?.()
            } catch (error) {
              logger.warn('领域 Skill 反注册失败', error)
            }
          }
        }
      }, `${id}:register-skills`)
    },
  }
}
