/**
 * dev-domain 配置的 schema 与解析（`src/config.ts`）：默认值、可读错误、patch 里的那一份真的能解析。
 *
 * 口径：配置键 / 单位 / 默认值 / 错误形状方案没写死，由 dev09 定并写进交付说明的未覆盖项；
 * 本文件是这些决定的机检落点——**非法 / 缺失要给可读错误，不静默跳过**。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  DEFAULT_FILES_DIR,
  DEFAULT_IM_MAX_CARDS,
  DEFAULT_IM_POLL_INTERVAL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_ROLE_PRESET,
  DEFAULT_STORE_PATH,
  DEFAULT_TICK_INTERVAL_MS,
  DevCompanyConfigError,
  MIN_TICK_INTERVAL_MS,
  parseDevCompanyConfig,
  parseDurationMs,
} from '../src/config.js'
import { MAX_LEASE_TTL_MS } from '../src/runtime/workitem-runtime.js'

const PATCH = parse(
  readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8'),
) as Array<{ insert?: Array<{ id?: string; config?: unknown }> }>

/** 从 patch 里取 dev-domain 那一项的 config。 */
function patchConfig(): unknown {
  const inserted = PATCH.flatMap((entry) => entry.insert ?? [])
  const host = inserted.find((item) => item.id === 'dev-domain')
  expect(host, 'cordis.patch.yml 缺 dev-domain').toBeDefined()
  return host?.config
}

/** 运行解析并拿回错误里的问题清单（没抛就返回 null）。 */
function problemsOf(raw: unknown): readonly string[] | null {
  try {
    parseDevCompanyConfig(raw, '/workspace/w')
    return null
  } catch (error) {
    expect(error, '抛的不是 DevCompanyConfigError').toBeInstanceOf(DevCompanyConfigError)
    return (error as DevCompanyConfigError).problems
  }
}

describe('时长解析', () => {
  it('带单位字符串与正整数毫秒都认，非法形态返回 undefined', () => {
    expect(parseDurationMs('500ms')).toBe(500)
    expect(parseDurationMs('60s')).toBe(60_000)
    expect(parseDurationMs('2m')).toBe(120_000)
    expect(parseDurationMs('1h')).toBe(3_600_000)
    expect(parseDurationMs(1500)).toBe(1500)
    // 无单位的纯数字串 / 0 / 负数 / 非时长文本一律不认（读不出是毫秒还是秒，宁可报错）
    for (const value of ['60', 'abc', '', 0, -1, 1.5, null, undefined, {}, '60 s', 's']) {
      expect(parseDurationMs(value), JSON.stringify(value)).toBeUndefined()
    }
  })
})

describe('默认值', () => {
  it('不写 config（undefined / null / 空对象）全部取默认值', () => {
    for (const raw of [undefined, null, {}]) {
      const resolved = parseDevCompanyConfig(raw, '/workspace/w')
      expect(resolved.rolePreset).toEqual(DEFAULT_ROLE_PRESET)
      expect(resolved.leaseTtlMs).toBe(DEFAULT_LEASE_TTL_MS)
      expect(resolved.maxAttempts).toBe(DEFAULT_MAX_ATTEMPTS)
      expect(resolved.tickIntervalMs).toBe(DEFAULT_TICK_INTERVAL_MS)
      expect(resolved.filesDir).toBe('/workspace/w/' + DEFAULT_FILES_DIR)
      expect(resolved.storePath).toBe('/workspace/w/' + DEFAULT_STORE_PATH)
      expect(resolved.workspaceRoot).toBe('/workspace/w')
      expect(resolved.im).toMatchObject({
        enabled: false,
        appId: '',
        appSecret: '',
        allowedChatIds: [],
        pollIntervalMs: DEFAULT_IM_POLL_INTERVAL_MS,
        maxCards: DEFAULT_IM_MAX_CARDS,
        docFolderToken: '',
      })
    }
  })

  it('默认值就是方案 §5.2 写的那些：lease_ttl 60s / max_attempts 3 / max_cards 10 / rolePreset 四条', () => {
    expect(DEFAULT_LEASE_TTL_MS).toBe(60_000)
    expect(DEFAULT_MAX_ATTEMPTS).toBe(3)
    expect(DEFAULT_IM_MAX_CARDS).toBe(10)
    expect(DEFAULT_IM_POLL_INTERVAL_MS).toBe(30_000)
    expect(DEFAULT_ROLE_PRESET).toEqual({ cto: 'cto', pm: 'pm', uiux: 'uiux', dev: 'dev-leader' })
    expect(DEFAULT_TICK_INTERVAL_MS).toBe(30_000)
    expect(DEFAULT_FILES_DIR).toBe('.dev-company/files')
    expect(DEFAULT_STORE_PATH).toBe('.dev-company/dev-company.sqlite')
  })

  it('显式值覆盖默认值：单位换算成毫秒，相对路径按工作区根 resolve', () => {
    const resolved = parseDevCompanyConfig(
      {
        rolePreset: { dev: ' dev-developer ', pm: 'pm' },
        lease_ttl: '2m',
        max_attempts: 5,
        files_dir: 'data/files',
        store_path: '/abs/dev-company.sqlite',
        tick_interval: '5s',
        workspace_root: '/workspace/other',
      },
      '/workspace/w',
    )
    expect(resolved.rolePreset).toEqual({ dev: 'dev-developer', pm: 'pm' })
    expect(resolved.leaseTtlMs).toBe(120_000)
    expect(resolved.maxAttempts).toBe(5)
    expect(resolved.tickIntervalMs).toBe(5000)
    // workspace_root 覆盖 base：相对路径跟着它走，绝对路径原样
    expect(resolved.workspaceRoot).toBe('/workspace/other')
    expect(resolved.filesDir).toBe('/workspace/other/data/files')
    expect(resolved.storePath).toBe('/abs/dev-company.sqlite')
  })

  it('store_path 允许 :memory:（单测用内存库）', () => {
    expect(parseDevCompanyConfig({ store_path: ':memory:' }, '/workspace/w').storePath).toBe(':memory:')
  })
})

describe('可读校验错误（不静默跳过）', () => {
  it('错的地方逐条列出来，每条都带字段名与收到的值', () => {
    const problems = problemsOf({
      lease_ttl: '60',
      max_attempts: 0,
      tick_interval: '10ms',
      files_dir: '',
      im: {
        enabled: true,
        app_id: '',
        app_secret: '',
        allowed_chat_ids: [],
        poll_interval: 'soon',
        max_cards: 0,
      },
    })
    expect(problems).not.toBeNull()
    const text = (problems as readonly string[]).join('\n')
    expect(text).toMatch(/lease_ttl：应为时长/)
    expect(text).toMatch(/max_attempts：应为正整数/)
    expect(text).toMatch(/tick_interval：不能小于/)
    expect(text).toMatch(/files_dir：不能是空字符串/)
    expect(text).toMatch(/im\.app_id：im\.enabled=true 时必填/)
    expect(text).toMatch(/im\.app_secret：im\.enabled=true 时必填/)
    expect(text).toMatch(/im\.allowed_chat_ids：im\.enabled=true 时至少要有一个群 id/)
    expect(text).toMatch(/im\.poll_interval：应为时长/)
    expect(text).toMatch(/im\.max_cards：应为正整数/)
    // 收到的值要能看见（"60" / 0 / soon），否则排障得回去翻配置
    expect(text).toContain('"60"')
    expect(text).toContain('"soon"')
  })

  it('未知配置键报错（拼错的键不该静默走默认值）', () => {
    const problems = problemsOf({ leaseTTL: '60s', im: { enabled: false, max_cars: 3 } })
    const text = (problems as readonly string[]).join('\n')
    expect(text).toMatch(/未知配置键 "leaseTTL"/)
    expect(text).toMatch(/未知配置键 "im\.max_cars"/)
  })

  it('lease_ttl 上界与 runtime 同源（> 24h 报错，不等到建 runtime 才炸）', () => {
    expect(problemsOf({ lease_ttl: MAX_LEASE_TTL_MS + 1 }))?.toEqual([
      expect.stringMatching(/lease_ttl：不能大于/),
    ])
    expect(parseDevCompanyConfig({ lease_ttl: MAX_LEASE_TTL_MS }, '/w').leaseTtlMs).toBe(MAX_LEASE_TTL_MS)
    expect(MIN_TICK_INTERVAL_MS).toBeLessThanOrEqual(DEFAULT_TICK_INTERVAL_MS)
  })

  it('config 不是对象时报一条可读错（不是 TypeError 栈）', () => {
    for (const raw of [42, 'x', [], true]) {
      const problems = problemsOf(raw)
      expect(problems, JSON.stringify(raw)).not.toBeNull()
      expect((problems as readonly string[])[0]).toMatch(/config：应为对象/)
    }
  })

  it('错误对象带 problems 数组，message 以配置前缀开头并逐条列出', () => {
    try {
      parseDevCompanyConfig({ max_attempts: -1 }, '/w')
      throw new Error('不该解析通过')
    } catch (error) {
      expect(error).toBeInstanceOf(DevCompanyConfigError)
      const configError = error as DevCompanyConfigError
      expect(configError.problems).toHaveLength(1)
      expect(configError.message).toContain('[dsh-dev-company/config]')
      expect(configError.message).toContain('max_attempts')
    }
  })
})

describe('cordis.patch.yml 的 dev-domain 配置', () => {
  it('patch 里的 config 能被解析，且值就是方案 §5.2 的那些', () => {
    const raw = patchConfig()
    expect(raw, 'dev-domain 那一行没有 config').toBeDefined()
    const resolved = parseDevCompanyConfig(raw, '/workspace/w')
    expect(resolved.rolePreset).toEqual({ cto: 'cto', pm: 'pm', uiux: 'uiux', dev: 'dev-leader' })
    expect(resolved.leaseTtlMs).toBe(60_000)
    expect(resolved.maxAttempts).toBe(3)
    expect(resolved.tickIntervalMs).toBe(30_000)
    expect(resolved.im).toMatchObject({
      enabled: false,
      allowedChatIds: [],
      pollIntervalMs: 30_000,
      maxCards: 10,
    })
    // 包里不写真实凭据：app_id / app_secret 留空，im.enabled=false
    expect(resolved.im.appId).toBe('')
    expect(resolved.im.appSecret).toBe('')
  })

  it('patch 里 im 段的七个字段都在（配置键清单不漏）', () => {
    const im = (patchConfig() as { im?: Record<string, unknown> }).im ?? {}
    expect(Object.keys(im).sort()).toEqual([
      'allowed_chat_ids',
      'app_id',
      'app_secret',
      'doc_folder_token',
      'enabled',
      'max_cards',
      'poll_interval',
    ])
  })
})
