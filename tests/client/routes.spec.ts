/**
 * 面板 hash 路由（`src/client/routes.ts`）：五条路由的解析 / 生成、query 边界与错误兜底。
 */
import { describe, expect, it } from 'vitest'
import { BOARD_COLUMNS, boardQuery, hashFor, parseHash } from '../../src/client/routes.js'

describe('hash 路由', () => {
  it('五条路由各自解析成对应页面', () => {
    expect(parseHash('#/products').route).toEqual({ name: 'products' })
    expect(parseHash('#/products/prod-1/projects').route).toEqual({ name: 'projects', productId: 'prod-1' })
    expect(parseHash('#/projects/prod-1-1/board').route).toEqual({ name: 'board', projectId: 'prod-1-1' })
    expect(parseHash('#/projects/prod-1-1/workitems/w1').route).toEqual({
      name: 'workitem',
      projectId: 'prod-1-1',
      workitemId: 'w1',
    })
    expect(parseHash('#/inbox').route).toEqual({ name: 'inbox' })
  })

  it('带不带前导 # 都认，多斜杠 / 空段忽略', () => {
    expect(parseHash('/products').route).toEqual({ name: 'products' })
    expect(parseHash('#/products/').route).toEqual({ name: 'products' })
    expect(parseHash('#//inbox').route).toEqual({ name: 'inbox' })
  })

  it('hashFor 与 parseHash 往返一致（含 URL 编码的 id）', () => {
    const routes = [
      { name: 'products' as const },
      { name: 'projects' as const, productId: 'prod 1' },
      { name: 'board' as const, projectId: 'prod-1-1' },
      { name: 'workitem' as const, projectId: 'prod-1-1', workitemId: 'w 1' },
      { name: 'inbox' as const },
    ]
    for (const route of routes) {
      const hash = hashFor(route)
      expect(parseHash(hash).route).toEqual(route)
    }
    expect(hashFor({ name: 'projects', productId: 'prod 1' })).toBe('#/products/prod%201/projects')
    expect(hashFor({ name: 'workitem', projectId: 'p', workitemId: 'w 1' })).toBe('#/projects/p/workitems/w%201')
  })

  it('看板筛选进 query：to 在前、state 在后，往返一致', () => {
    const hash = hashFor({ name: 'board', projectId: 'prod-1-1' }, { to: 'dev', state: 'in_review' })
    expect(hash).toBe('#/projects/prod-1-1/board?to=dev&state=in_review')
    const parsed = parseHash(hash)
    expect(parsed.route).toEqual({ name: 'board', projectId: 'prod-1-1' })
    expect(parsed.board).toEqual({ to: 'dev', state: 'in_review' })
    expect(hashFor({ name: 'board', projectId: 'prod-1-1' }, { state: 'done', to: 'human:web' })).toBe(
      '#/projects/prod-1-1/board?to=human%3Aweb&state=done',
    )
    expect(parseHash('#/projects/p/board?to=human%3Aweb&state=done').board).toEqual({
      to: 'human:web',
      state: 'done',
    })
  })

  it('空筛选 / 非法筛选值不当筛选：空 to 忽略、非法 state 忽略、其它键忽略', () => {
    expect(parseHash('#/projects/p/board?to=&state=nope&x=1').board).toEqual({})
    expect(parseHash('#/projects/p/board').board).toEqual({})
    expect(boardQuery({})).toBe('')
    expect(boardQuery({ to: '', state: undefined })).toBe('')
    expect(boardQuery({ state: 'queued' })).toBe('?state=queued')
    expect(hashFor({ name: 'board', projectId: 'p' }, {})).toBe('#/projects/p/board')
  })

  it('非看板路由不带筛选（query 被忽略也解析得到 route）', () => {
    expect(parseHash('#/products?state=done').board).toEqual({})
    expect(parseHash('#/inbox?to=dev').route).toEqual({ name: 'inbox' })
    expect(parseHash('#/products?state=done').route).toEqual({ name: 'products' })
  })

  it('空 hash / 不认识的路径 / 缺参数路径都落产品列表', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/products/p', '#/projects/p', '#/projects//board', '#/projects/p/workitems', '#/inbox/x']) {
      expect(parseHash(hash)).toEqual({ route: { name: 'products' }, board: {} })
    }
  })

  it('六列顺序就是领域 WORKITEM_STATES（queued…cancelled）', () => {
    expect([...BOARD_COLUMNS]).toEqual(['queued', 'working', 'in_review', 'done', 'failed', 'cancelled'])
  })
})
