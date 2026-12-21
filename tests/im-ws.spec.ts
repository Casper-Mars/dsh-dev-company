/**
 * 飞书卡片回调的**长连接**入口（`src/im/ws.ts`）：`card.action.trigger` 载荷 → `ImCardAction` → 回调处理器
 * → toast 响应，以及连接的启停 / 幂等 / 失败只 warn。
 *
 * 全程注入假 SDK（本文件里的 `fakeSdk`）：**不连真飞书、不用真实 app_secret、不访问网络**。
 * 另有一条用真实 `EventDispatcher`（只做载荷解析、`needCheck: false`、不发任何请求）核对
 * 「SDK 摊平后的载荷」与 `cardActionFromEvent` 的字段映射对得上——那是本模块最容易悄悄错的假设。
 */
import { describe, expect, it } from 'vitest'
import { EventDispatcher } from '@larksuiteoapi/node-sdk'
import type { CardActionHandler } from '../src/im/callback.js'
import type { ImCardAction, ImCardActionResult } from '../src/im/types.js'
import type { LarkEventDispatcherLike, LarkLoggerLike, LarkSdkLike } from '../src/im/lark-sdk.js'
import {
  CARD_ACTION_EVENT_KEY,
  ImConnectionError,
  cardActionFromEvent,
  cardActionResponse,
  createCardActionConnection,
} from '../src/im/ws.js'

/** 静默 logger（真实 EventDispatcher 用；不让它的默认 logger 往测试输出里写东西）。 */
function silentLogger(): LarkLoggerLike {
  return { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, trace: () => {} }
}

interface FakeSdk {
  readonly sdk: LarkSdkLike
  /** 注册到 dispatcher 的 handler（key 是事件名）。 */
  readonly handlers: Map<string, (data: unknown) => unknown>
  /** dispatcher.register 的调用次数。 */
  registerCalls(): number
  /** WSClient 构造参数（一次一条连接）。 */
  readonly clients: Array<Record<string, unknown>>
  /** WSClient.start 的调用记录。 */
  readonly starts: Array<{ eventDispatcher: LarkEventDispatcherLike }>
  /** WSClient.close 被调次数。 */
  closes(): number
}

/** 假 SDK：可让 start 失败 / 构造抛错；记录一切调用。 */
function fakeSdk(options: { start?: () => Promise<void>; failCreate?: boolean } = {}): FakeSdk {
  const handlers = new Map<string, (data: unknown) => unknown>()
  const clients: Array<Record<string, unknown>> = []
  const starts: Array<{ eventDispatcher: LarkEventDispatcherLike }> = []
  let registerCalls = 0
  let closes = 0
  const sdk: LarkSdkLike = {
    // 长连接用例不该建 SDK Client（出站 / 导入的用例在 im-feishu / im-importer）
    createClient: () => {
      throw new Error('长连接用例不该 createClient（测试注入）')
    },
    createEventDispatcher: () => ({
      register: (map) => {
        registerCalls += 1
        for (const [key, fn] of Object.entries(map)) handlers.set(key, fn)
        return undefined
      },
    }),
    createWsClient: (params) => {
      if (options.failCreate === true) throw new Error('WSClient 构造失败（测试注入）')
      clients.push(params)
      return {
        async start(started) {
          starts.push(started)
          if (options.start !== undefined) await options.start()
          // 成功启动才算首次握手成功：调 onReady（「已启动并已就绪」的日志只在这里打）
          const onReady = params.onReady
          if (typeof onReady === 'function') onReady()
        },
        close() {
          closes += 1
        },
      }
    },
  }
  return { sdk, handlers, registerCalls: () => registerCalls, clients, starts, closes: () => closes }
}

/** 假的卡片回调处理器：记下收到的 action，返回预设结果（可让 handle 抛错）。 */
function fakeHandler(result: ImCardActionResult = { type: 'success', content: '已通过' }): CardActionHandler & {
  readonly actions: ImCardAction[]
} {
  const actions: ImCardAction[] = []
  return {
    actions,
    async handle(action: ImCardAction): Promise<ImCardActionResult> {
      actions.push(action)
      return result
    },
  }
}

/** 一份已经注册好 `card.action.trigger` 的连接（start 完成）。返回 handler 与日志。 */
async function started(options: {
  handler?: CardActionHandler
  sdk?: FakeSdk
  info?: string[]
  warn?: string[]
} = {}) {
  const sdk = options.sdk ?? fakeSdk()
  const handler = options.handler ?? fakeHandler()
  const info = options.info ?? []
  const warn = options.warn ?? []
  const connection = createCardActionConnection({
    appId: 'cli_fake_app',
    appSecret: 'fake_secret_not_real',
    handler,
    sdk: sdk.sdk,
    info: (message) => info.push(message),
    warn: (message) => warn.push(message),
  })
  await connection.start()
  return { sdk, handler, info, warn, connection }
}

describe('card.action.trigger 载荷 → ImCardAction', () => {
  it('EventDispatcher 摊平后的 v2 载荷：operator / context / action 都在顶层', () => {
    const flat = {
      schema: '2.0',
      event_type: 'card.action.trigger',
      event_id: 'evt_1',
      operator: { open_id: 'ou_reviewer_1' },
      context: { open_message_id: 'om_1', open_chat_id: 'oc_1' },
      action: { tag: 'button', name: 'reject', form_value: { reason: '还差验收标准' } },
    }
    expect(cardActionFromEvent(flat)).toEqual({
      messageId: 'om_1',
      chatId: 'oc_1',
      openId: 'ou_reviewer_1',
      action: 'reject',
      form: { reason: '还差验收标准' },
    })
  })

  it('原始事件（header / event 嵌套）也能翻：字段位置两种都认', () => {
    const raw = {
      schema: '2.0',
      header: { event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: 'ou_2' },
        context: { open_message_id: 'om_2', open_chat_id: 'oc_2' },
        action: { name: 'approve' },
      },
    }
    expect(cardActionFromEvent(raw)).toEqual({
      messageId: 'om_2',
      chatId: 'oc_2',
      openId: 'ou_2',
      action: 'approve',
    })
  })

  it('非对象 / 缺字段只落空串（不抛）：由回调处理器翻成 toast', () => {
    expect(cardActionFromEvent(null)).toEqual({ messageId: '', chatId: '', openId: '', action: '' })
    expect(cardActionFromEvent('not-an-object')).toEqual({
      messageId: '',
      chatId: '',
      openId: '',
      action: '',
    })
    expect(cardActionFromEvent({ context: { open_message_id: 42 }, action: { name: null } })).toEqual({
      messageId: '',
      chatId: '',
      openId: '',
      action: '',
    })
  })

  it('form_value 的 value 原样透传（不可信输入）：非字符串不吞、非对象不崩', () => {
    const withNumber = cardActionFromEvent({
      context: { open_message_id: 'om', open_chat_id: 'oc' },
      operator: { open_id: 'ou' },
      action: { name: 'reject', form_value: { reason: 42 } },
    })
    expect(withNumber.form).toEqual({ reason: 42 })
    const withStringForm = cardActionFromEvent({
      context: { open_message_id: 'om', open_chat_id: 'oc' },
      operator: { open_id: 'ou' },
      action: { name: 'reject', form_value: 'not-a-map' },
    })
    expect(withStringForm.form).toBeUndefined()
  })

  it('真实 EventDispatcher 的解析结果就是上面认的扁平载荷（只解析、needCheck: false，不发请求）', async () => {
    expect(CARD_ACTION_EVENT_KEY).toBe('card.action.trigger')
    const dispatcher = new EventDispatcher({
      verificationToken: '',
      encryptKey: '',
      logger: silentLogger(),
    })
    let received: unknown
    dispatcher.register({
      'card.action.trigger': (data: unknown) => {
        received = data
        return cardActionResponse({ type: 'success', content: '已通过' })
      },
    })
    const raw = {
      schema: '2.0',
      header: { event_type: 'card.action.trigger', event_id: 'evt_1', token: 'tok' },
      event: {
        operator: { open_id: 'ou_1' },
        action: { tag: 'button', name: 'approve', form_value: { reason: '可以', extra: 3 } },
        context: { open_message_id: 'om_1', open_chat_id: 'oc_1' },
      },
    }
    const response = await dispatcher.invoke(raw, { needCheck: false })
    expect(response).toEqual({ toast: { type: 'success', content: '已通过' } })
    expect(cardActionFromEvent(received)).toEqual({
      messageId: 'om_1',
      chatId: 'oc_1',
      openId: 'ou_1',
      action: 'approve',
      form: { reason: '可以', extra: 3 },
    })
  })
})

describe('长连接回调入口（createCardActionConnection）', () => {
  it('start：只注册 card.action.trigger、只建一个 WSClient；事件进来 → 映射后的 ImCardAction → toast 响应', async () => {
    const handler = fakeHandler({ type: 'success', content: '已打回' })
    const { sdk, info } = await started({ handler })
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]).toMatchObject({ appId: 'cli_fake_app', appSecret: 'fake_secret_not_real' })
    // 首连也要有超时：timeoutMs 传进 createWsClient（适配层据此配 httpInstance 与 handshakeTimeoutMs）
    expect(sdk.clients[0]!.timeoutMs).toBe(10_000)
    expect(sdk.registerCalls()).toBe(1)
    expect([...sdk.handlers.keys()]).toEqual(['card.action.trigger'])
    expect(sdk.starts).toHaveLength(1)

    const event = sdk.handlers.get('card.action.trigger')!
    const response = await event({
      operator: { open_id: 'ou_reviewer_1' },
      context: { open_message_id: 'om_9', open_chat_id: 'oc_allowed' },
      action: { name: 'reject', form_value: { reason: '重做' } },
    })
    expect(handler.actions).toEqual([
      {
        messageId: 'om_9',
        chatId: 'oc_allowed',
        openId: 'ou_reviewer_1',
        action: 'reject',
        form: { reason: '重做' },
      },
    ])
    expect(response).toEqual({ toast: { type: 'success', content: '已打回' } })
    // 「已启动」只在 onReady（首次握手成功）时打
    expect(info.join('\n')).toContain('飞书长连接已启动并已就绪')
  })

  it('start 幂等：同一实例调两次只建一个连接；stop 关一次、再 stop 不再关、stop 后 start 不建连接', async () => {
    const { sdk, connection } = await started()
    await connection.start()
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.starts).toHaveLength(1)

    connection.stop()
    expect(sdk.closes()).toBe(1)
    connection.stop()
    expect(sdk.closes()).toBe(1)

    await connection.start()
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.starts).toHaveLength(1)
  })

  it('start 进行中被 stop：建好的连接立刻关掉（只关一次）；stop 之后再 start 不建连接', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const sdk = fakeSdk({
      start: async () => {
        await gate
      },
    })
    const connection = createCardActionConnection({
      appId: 'cli_fake_app',
      appSecret: 'fake_secret_not_real',
      handler: fakeHandler(),
      sdk: sdk.sdk,
      info: () => {},
      warn: () => {},
    })
    const pending = connection.start()
    connection.stop()
    release()
    await pending
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.closes()).toBe(1)

    const sdk2 = fakeSdk()
    const closedBeforeStart = createCardActionConnection({
      appId: 'cli_fake_app',
      appSecret: 'fake_secret_not_real',
      handler: fakeHandler(),
      sdk: sdk2.sdk,
      info: () => {},
      warn: () => {},
    })
    closedBeforeStart.stop()
    await closedBeforeStart.start()
    expect(sdk2.clients).toHaveLength(0)
    expect(sdk2.starts).toHaveLength(0)
  })

  it('启动失败只 warn、不 reject（宿主不受影响）；SDK 构造抛错同样只 warn', async () => {
    const failing = fakeSdk({ start: async () => Promise.reject(new Error('pullConnectConfig failed: code=10003')) })
    const warn: string[] = []
    const info: string[] = []
    const { connection } = await started({ sdk: failing, warn, info })
    await expect(connection.start()).resolves.toBeUndefined()
    expect(warn.join('\n')).toContain('飞书长连接启动失败')
    expect(warn.join('\n')).toContain('code=10003')
    // 启动失败（onReady 没被调）不能打「已启动」的假信号
    expect(info.join('\n')).not.toContain('已启动')

    const broken = fakeSdk({ failCreate: true })
    const brokenWarn: string[] = []
    const second = await started({ sdk: broken, warn: brokenWarn })
    await expect(second.connection.start()).resolves.toBeUndefined()
    expect(brokenWarn.join('\n')).toContain('飞书长连接启动失败')
    expect(brokenWarn.join('\n')).toContain('WSClient 构造失败')
  })

  it('回调处理器抛错也翻成 error toast（不让一次事件把响应变成 500）', async () => {
    const throwing: CardActionHandler = {
      async handle() {
        throw new Error('decide 炸了（测试注入）')
      },
    }
    const warn: string[] = []
    const { sdk } = await started({ handler: throwing, warn })
    const event = sdk.handlers.get('card.action.trigger')!
    const response = await event({
      operator: { open_id: 'ou_1' },
      context: { open_message_id: 'om_1', open_chat_id: 'oc_1' },
      action: { name: 'approve' },
    })
    expect(response).toEqual({ toast: { type: 'error', content: '平台暂时不可用，请稍后重试' } })
    expect(warn.join('\n')).toContain('卡片回调处理器抛错')
  })

  it('SDK 的连接回调转进日志：onReady / onReconnecting / onReconnected / onError', async () => {
    const info: string[] = []
    const warn: string[] = []
    const { sdk } = await started({ info, warn })
    const params = sdk.clients[0] as {
      onReady?: () => void
      onReconnecting?: () => void
      onReconnected?: () => void
      onError?: (error: Error) => void
    }
    expect(params.autoReconnect).toBe(true)
    // onReady 在 start 成功时已自动调过一次（首次握手成功）
    expect(info.join('\n')).toContain('飞书长连接已启动并已就绪')
    params.onReconnecting?.()
    params.onReconnected?.()
    params.onError?.(new Error('handshake timeout'))
    expect(info.join('\n')).toContain('飞书长连接已重连')
    expect(warn.join('\n')).toContain('飞书长连接断开，SDK 正在重连')
    expect(warn.join('\n')).toContain('handshake timeout')
  })

  it('SDK 的日志口照接线层口径走：error / warn 转 warn，其余静默', async () => {
    const warn: string[] = []
    const info: string[] = []
    const { sdk } = await started({ info, warn })
    const logger = sdk.clients[0]!.logger as LarkLoggerLike
    logger.info('不该出现的 info')
    logger.debug('不该出现的 debug')
    logger.trace('不该出现的 trace')
    logger.warn('reconnect once')
    logger.error('boom')
    expect(info.join('\n')).not.toContain('不该出现')
    expect(warn.join('\n')).toContain('reconnect once')
    expect(warn.join('\n')).toContain('boom')
  })

  it('缺 app_id / app_secret：构造期就抛可读错（不等到 start）', () => {
    const handler = fakeHandler()
    expect(() =>
      createCardActionConnection({ appId: ' ', appSecret: 'x', handler, sdk: fakeSdk().sdk }),
    ).toThrowError(ImConnectionError)
    expect(() =>
      createCardActionConnection({ appId: ' ', appSecret: 'x', handler, sdk: fakeSdk().sdk }),
    ).toThrowError(/app_id/)
    expect(() =>
      createCardActionConnection({ appId: 'cli_x', appSecret: '', handler, sdk: fakeSdk().sdk }),
    ).toThrowError(/app_secret/)
  })

  it('cardActionResponse 与回调 toast 一一对应（四种 toast 类型）', () => {
    expect(cardActionResponse({ type: 'warning', content: '无权操作这张卡片' })).toEqual({
      toast: { type: 'warning', content: '无权操作这张卡片' },
    })
    expect(cardActionResponse({ type: 'info', content: '该事项已处理，无需重复操作' })).toEqual({
      toast: { type: 'info', content: '该事项已处理，无需重复操作' },
    })
    expect(cardActionResponse({ type: 'error', content: '平台暂时不可用，请稍后重试' })).toEqual({
      toast: { type: 'error', content: '平台暂时不可用，请稍后重试' },
    })
  })
})
