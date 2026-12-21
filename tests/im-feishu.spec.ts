/**
 * 飞书出站客户端（`src/im/feishu.ts`）：发卡 / patch 两个动作，**每次调用自带超时**。
 *
 * 传输层注入假 `fetch`（不连真网络、不用真实凭据）：验请求形状（token → 发卡 / patch）、
 * 业务错误翻可读错、超时中止、凭据缺失构造期就报。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FEISHU_TIMEOUT_MS,
  FEISHU_BASE_URL,
  FeishuClientError,
  createFeishuMessenger,
} from '../src/im/feishu.js'

interface RecordedRequest {
  readonly url: string
  readonly method: string
  readonly body: unknown
  readonly headers: Record<string, string>
}

/** 假 fetch：按 URL 前缀回放预设响应，并记录每次请求。 */
function fakeFetch(
  handler: (url: string, method: string) => { status?: number; json: unknown },
  requests: RecordedRequest[],
): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const method = init?.method ?? 'GET'
    requests.push({
      url: input,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    })
    const reply = handler(input, method)
    const text = JSON.stringify(reply.json)
    return {
      status: reply.status ?? 200,
      async text() {
        return text
      },
    } as unknown as Response
  }
}

describe('飞书卡片客户端', () => {
  it('sendCard：先取 tenant_access_token，再按 chat_id 发 interactive 卡，返回 message_id', async () => {
    const requests: RecordedRequest[] = []
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      fetchImpl: fakeFetch((url) => {
        if (url.includes('tenant_access_token')) {
          return { json: { code: 0, msg: 'ok', tenant_access_token: 't-fake', expire: 7200 } }
        }
        return { json: { code: 0, msg: 'ok', data: { message_id: 'om_1' } } }
      }, requests),
    })
    const messageId = await messenger.sendCard('oc_chat', '{"header":{}}')
    expect(messageId).toBe('om_1')
    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toBe(FEISHU_BASE_URL + '/open-apis/auth/v3/tenant_access_token/internal')
    expect(requests[0]!.method).toBe('POST')
    expect(requests[0]!.body).toEqual({ app_id: 'cli_fake', app_secret: 'secret_fake' })
    expect(requests[1]!.url).toBe(FEISHU_BASE_URL + '/open-apis/im/v1/messages?receive_id_type=chat_id')
    expect(requests[1]!.method).toBe('POST')
    expect(requests[1]!.headers.authorization).toBe('Bearer t-fake')
    expect(requests[1]!.body).toEqual({
      receive_id: 'oc_chat',
      msg_type: 'interactive',
      content: '{"header":{}}',
    })

    // 第二次动作复用 token（token 没过期不重取）
    await messenger.patchCard('om_1', '{"header":{"template":"grey"}}')
    expect(requests).toHaveLength(3)
    expect(requests[2]!.method).toBe('PATCH')
    expect(requests[2]!.url).toBe(FEISHU_BASE_URL + '/open-apis/im/v1/messages/om_1')
    expect(requests[2]!.body).toEqual({ content: '{"header":{"template":"grey"}}' })
  })

  it('业务错误（code != 0）翻成可读错：带动作、路径、code 与 msg', async () => {
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      fetchImpl: fakeFetch((url) => {
        if (url.includes('tenant_access_token')) {
          return { json: { code: 0, msg: 'ok', tenant_access_token: 't-fake', expire: 7200 } }
        }
        return { json: { code: 230002, msg: 'bot not in chat' } }
      }, []),
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(FeishuClientError)
      const message = (error as Error).message
      expect(message).toContain('发卡 失败')
      expect(message).toContain('code=230002')
      expect(message).toContain('bot not in chat')
      return true
    })
  })

  it('发卡响应缺 data.message_id：报可读错（不把空 id 记进 im_card 投影）', async () => {
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      fetchImpl: fakeFetch((url) => {
        if (url.includes('tenant_access_token')) {
          return { json: { code: 0, tenant_access_token: 't-fake', expire: 7200 } }
        }
        return { json: { code: 0, data: {} } }
      }, []),
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/data\.message_id/)
  })

  it('每次调用自带超时：超过 timeoutMs 中止并报可读错（不会把一轮轮询挂住）', async () => {
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      timeoutMs: 20,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'))
          })
        }),
    })
    const started = Date.now()
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/超过 20ms 未返回/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('传输层抛错（网络失败）：报可读错并带原始原因', async () => {
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED')
      },
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/ECONNREFUSED/)
  })

  it('凭据缺失 / 非法超时：构造期就报（不等到第一次发卡）', () => {
    expect(() => createFeishuMessenger({ appId: ' ', appSecret: 'x' })).toThrow(/app_id/)
    expect(() => createFeishuMessenger({ appId: 'x', appSecret: '' })).toThrow(/app_secret/)
    expect(() => createFeishuMessenger({ appId: 'x', appSecret: 'y', timeoutMs: 0 })).toThrow(/timeoutMs/)
    expect(DEFAULT_FEISHU_TIMEOUT_MS).toBe(10_000)
  })

  it('响应不是 JSON：报可读错（不把解析异常原样抛出去）', async () => {
    const messenger = createFeishuMessenger({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      fetchImpl: async () =>
        ({
          status: 502,
          async text() {
            return '<html>bad gateway</html>'
          },
        }) as unknown as Response,
    })
    await expect(messenger.sendCard('oc_chat', '{}')).rejects.toThrow(/响应不是 JSON/)
  })
})
