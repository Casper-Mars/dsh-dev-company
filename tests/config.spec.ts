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
  FEISHU_APP_ID_PATTERN,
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
  it('只认带单位字符串；裸数字 / 无单位串 / 非时长文本一律 undefined', () => {
    expect(parseDurationMs('500ms')).toBe(500)
    expect(parseDurationMs('60s')).toBe(60_000)
    expect(parseDurationMs('2m')).toBe(120_000)
    expect(parseDurationMs('1h')).toBe(3_600_000)
    // 裸数字一律不认：`lease_ttl: 60` 读不出是 60 毫秒还是 60 秒，按毫秒放过会 60ms 回收风暴
    expect(parseDurationMs(1500), '裸数字 1500 必须被拒').toBeUndefined()
    expect(parseDurationMs(60)).toBeUndefined()
    // 无单位的纯数字串 / 0 / 负数 / 非时长文本同样不认
    for (const value of ['60', 'abc', '', 0, -1, 1.5, null, undefined, {}, '60 s', 's']) {
      expect(parseDurationMs(value), JSON.stringify(value)).toBeUndefined()
    }
  })

  it('lease_ttl 写裸数字（60）被拒并给可读错：必须带单位；写成 "60s" 才通', () => {
    const problems = problemsOf({ lease_ttl: 60 })
    expect(problems).toHaveLength(1)
    expect((problems as readonly string[])[0]).toContain('lease_ttl')
    expect((problems as readonly string[])[0]).toContain('必须带单位')
    expect((problems as readonly string[])[0]).toContain('收到 60')
    // 同一份配置换成带单位字符串就通过，换算成 60000ms（不是 60ms）
    expect(parseDevCompanyConfig({ lease_ttl: '60s' }, '/w').leaseTtlMs).toBe(60_000)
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
      lease_ttl: 60,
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
    expect(text).toMatch(/lease_ttl：必须带单位/)
    expect(text).toMatch(/max_attempts：应为正整数/)
    expect(text).toMatch(/tick_interval：不能小于/)
    expect(text).toMatch(/files_dir：不能是空字符串/)
    expect(text).toMatch(/im\.app_id：im\.enabled=true 时必填/)
    expect(text).toMatch(/im\.app_secret：im\.enabled=true 时必填/)
    expect(text).toMatch(/im\.allowed_chat_ids：im\.enabled=true 时至少要有一个群 id/)
    expect(text).toMatch(/im\.poll_interval：必须带单位/)
    expect(text).toMatch(/im\.max_cards：应为正整数/)
    // 收到的值要能看见（60 / 0 / "soon"），否则排障得回去翻配置
    expect(text).toContain('收到 60')
    expect(text).toContain('"soon"')
  })

  it('未知配置键报错（拼错的键不该静默走默认值）', () => {
    const problems = problemsOf({ leaseTTL: '60s', im: { enabled: false, max_cars: 3 } })
    const text = (problems as readonly string[]).join('\n')
    expect(text).toMatch(/未知配置键 "leaseTTL"/)
    expect(text).toMatch(/未知配置键 "im\.max_cars"/)
  })

  it('lease_ttl 上界与 runtime 同源（> 24h 报错，不等到建 runtime 才炸）', () => {
    expect(problemsOf({ lease_ttl: (MAX_LEASE_TTL_MS + 1) / 1000 + 's' }))?.toEqual([
      expect.stringMatching(/lease_ttl：不能大于/),
    ])
    expect(parseDevCompanyConfig({ lease_ttl: MAX_LEASE_TTL_MS / 1000 + 's' }, '/w').leaseTtlMs).toBe(
      MAX_LEASE_TTL_MS,
    )
    expect(MIN_TICK_INTERVAL_MS).toBeLessThanOrEqual(DEFAULT_TICK_INTERVAL_MS)
  })

  it('config 不是对象时报一条可读错（不是 TypeError 栈），且只报类型不回显值', () => {
    for (const raw of [42, 'x', [], true]) {
      const problems = problemsOf(raw)
      expect(problems, JSON.stringify(raw)).not.toBeNull()
      const first = (problems as readonly string[])[0] as string
      expect(first).toMatch(/config：应为对象/)
      expect(first).toContain('类型')
      // 值不回显：整段 config 给错形状是宿主的事，把值打进日志没意义
      expect(first).toContain('值不回显')
    }
  })

  it('im.app_id 形状不对（与 SDK 长连接同一正则）：可读错进 problems；合法形状放行；关着不校验', () => {
    const bad = problemsOf({
      im: { enabled: true, app_id: 'cli_x', app_secret: 's', allowed_chat_ids: ['oc_1'] },
    })
    const text = (bad ?? []).join('\n')
    expect(text).toMatch(/im\.app_id：应是 cli_ 开头加 16 位十六进制/)
    expect(text).toContain('"cli_x"')
    // 合法形状（cli_ + 16 位十六进制）不报错
    expect(
      problemsOf({
        im: { enabled: true, app_id: 'cli_0123456789abcdef', app_secret: 's', allowed_chat_ids: ['oc_1'] },
      }),
    ).toBeNull()
    // 关着不校验形状（不会把 disabled 配置里的占位值也判红）
    expect(problemsOf({ im: { enabled: false, app_id: 'whatever' } })).toBeNull()
    expect(FEISHU_APP_ID_PATTERN.test('cli_0123456789abcdef')).toBe(true)
    expect(FEISHU_APP_ID_PATTERN.test('cli_fake_app')).toBe(false)
  })

  it('app_secret 报错只报类型不报值（凭据不进日志）', () => {
    const problems = problemsOf({ im: { enabled: true, app_id: 'cli_x', app_secret: 123456, allowed_chat_ids: ['oc_1'] } })
    const text = (problems ?? []).join('\n')
    expect(text).toMatch(/im\.app_secret：应为字符串/)
    expect(text).toContain('值不回显')
    expect(text, '凭据的值不该出现在报错里').not.toContain('123456')
    // 对照：非凭据字段仍带收到的值（排障要看得出填了什么）
    const other = problemsOf({ im: { enabled: true, app_id: 42, app_secret: 's', allowed_chat_ids: ['oc_1'] } })
    expect((other ?? []).join('\n')).toMatch(/im\.app_id：应为字符串，收到 42/)
  })

  it('相对路径用 node:path 归一：\`..\` 段被消掉，不会原样带进落盘路径', () => {
    const resolved = parseDevCompanyConfig(
      { workspace_root: '/workspace/w', files_dir: 'data/../files', store_path: './state/../store/db.sqlite' },
      '/tmp/ignored',
    )
    expect(resolved.workspaceRoot).toBe('/workspace/w')
    expect(resolved.filesDir).toBe('/workspace/w/files')
    expect(resolved.storePath).toBe('/workspace/w/store/db.sqlite')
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
