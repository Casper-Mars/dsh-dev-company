/**
 * 飞书出站客户端（`src/im/feishu.ts`）：发卡 / patch 两个动作走**官方 SDK** 的 `Client`
 * （`im.v1.message.create` / `im.v1.message.patch`），**每次调用自带超时**。
 *
 * SDK 从外面注入（`createFakeLarkSdk` 的假 Client）：验「调了哪个 SDK 方法、带什么入参」、业务错误
 * 翻可读错、缺 message_id、超时、客户端建不起来，**不连真网络、不用真实 app_secret**。
 * 真实 SDK 与请求形状的对照在 `tests/im-lark-sdk.spec.ts`（假传输层 + 真 Client）。
 */
import { describe, expect, it } from 'vitest'
import { FeishuClientError, createFeishuMessenger } from '../src/im/feishu.js'
import { DEFAULT_FEISHU_TIMEOUT_MS } from '../src/im/lark-sdk.js'
import { createFakeLarkClient, createFakeLarkSdk } from './im-fake-sdk.js'

describe('飞书卡片客户端（官方 SDK Client）', () => {
  it('sendCard：调 SDK 的 im.v1.message.create（receive_id_type=chat_id），返回 message_id；patch 调 im.v1.message.patch', async () => {
    const lark = createFakeLarkSdk()
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: lark.sdk,
    })
    const messageId = await messenger.sendCard('oc_chat', '{"header":{}}')
    expect(messageId).toBe('om_1')
    expect(lark.client.calls.messages).toEqual([
      {
        params: { receive_id_type: 'chat_id' },
        data: { receive_id: 'oc_chat', msg_type: 'interactive', content: '{"header":{}}' },
      },
    ])
    expect(lark.clientOptions).toHaveLength(1)
    expect(lark.clientOptions[0]).toMatchObject({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      timeoutMs: DEFAULT_FEISHU_TIMEOUT_MS,
    })

    await messenger.patchCard('om_1', '{"header":{"template":"grey"}}')
    expect(lark.client.calls.patches).toEqual([
      { path: { message_id: 'om_1' }, data: { content: '{"header":{"template":"grey"}}' } },
    ])
    // SDK Client 只建一个（同一 messenger 复用；SDK 的 token 缓存在这个 Client 上）
    expect(lark.clientOptions).toHaveLength(1)
  })

  it('业务错误（code !== 0）翻成可读错：带动作、路径、code 与 msg', async () => {
    const lark = createFakeLarkSdk({
      handlers: { createMessage: () => ({ code: 230002, msg: 'bot not in chat' }) },
    })
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: lark.sdk,
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(FeishuClientError)
      const message = (error as Error).message
      expect(message).toContain('发卡 失败')
      expect(message).toContain('/open-apis/im/v1/messages?receive_id_type=chat_id')
      expect(message).toContain('code=230002')
      expect(message).toContain('bot not in chat')
      return true
    })
  })

  it('patch 的业务错误同样翻可读错（动作是「patch 卡片」，路径带 message_id）', async () => {
    const lark = createFakeLarkSdk({
      handlers: { patchMessage: () => ({ code: 230020, msg: 'message not found' }) },
    })
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: lark.sdk,
    })
    await expect(messenger.patchCard('om_9', '{}')).rejects.toThrow(/patch 卡片 失败.*code=230020/)
  })

  it('发卡响应缺 data.message_id：报可读错（不把空 id 记进 im_card 投影）', async () => {
    const lark = createFakeLarkSdk({ handlers: { createMessage: () => ({ code: 0, data: {} }) } })
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: lark.sdk,
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/data\.message_id/)
  })

  it('每次调用自带超时：SDK 调用超过 timeoutMs 未返回就报可读错（不会把一轮轮询挂住）', async () => {
    const lark = createFakeLarkSdk({
      handlers: { createMessage: () => new Promise<never>(() => {}) },
    })
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      timeoutMs: 20,
      sdk: lark.sdk,
    })
    const started = Date.now()
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/超过 20ms 未返回/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('SDK 调用抛错（传输层失败）：报可读错并带原始原因', async () => {
    const lark = createFakeLarkSdk({
      handlers: {
        createMessage: () => {
          throw new Error('ECONNREFUSED')
        },
      },
    })
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: lark.sdk,
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/ECONNREFUSED/)
  })

  it('SDK 客户端建不起来：第一次调用报可读错、不缓存失败（下一次调用重建并成功）', async () => {
    const fake = createFakeLarkClient()
    let attempts = 0
    const lark = createFakeLarkSdk({ client: fake })
    const flaky = {
      ...lark.sdk,
      createClient: (options: Parameters<typeof lark.sdk.createClient>[0]) => {
        attempts += 1
        if (attempts === 1) throw new Error('SDK 加载失败（测试注入）')
        return lark.sdk.createClient(options)
      },
    }
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      sdk: flaky,
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/客户端建不起来.*SDK 加载失败/)
    expect(await messenger.sendCard('oc_chat', '{}')).toBe('om_1')
    expect(attempts).toBe(2)
    expect(fake.calls.messages).toHaveLength(1)
  })

  it('凭据缺失 / 非法超时：构造期就报（不等到第一次发卡）', () => {
    const lark = createFakeLarkSdk()
    expect(() => createFeishuMessenger({ appId: ' ', appSecret: 'x', sdk: lark.sdk })).toThrow(/app_id/)
    expect(() => createFeishuMessenger({ appId: 'x', appSecret: '', sdk: lark.sdk })).toThrow(/app_secret/)
    expect(() =>
      createFeishuMessenger({ appId: 'x', appSecret: 'y', timeoutMs: 0, sdk: lark.sdk }),
    ).toThrow(/timeoutMs/)
    expect(DEFAULT_FEISHU_TIMEOUT_MS).toBe(10_000)
  })
})
