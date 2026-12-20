/**
 * 产品 / 项目领域层（`src/domain/product-project.ts`）：
 * `product_id` 格式、必填 / 可选字段、项目状态机与 `project_id` 拼接规则。
 *
 * 对应卡片行为清单：
 * ② 非法 `product_id`（不符合 `^[A-Za-z][A-Za-z0-9_-]{0,31}$` / 缺必填）被拒，报错可读且含字段名；
 * ③ 项目状态只有 open → closed 一条边（关闭后的状态与 closed_at 在 tools 的用例里验）。
 *
 * 这一层不碰数据库：写的都是纯函数断言。
 */
import { describe, expect, it } from 'vitest'
import {
  PRODUCT_ID_PATTERN,
  PROJECT_STATUSES,
  PROJECT_TRANSITIONS,
  ProductProjectError,
  assertProjectTransition,
  canTransitionProject,
  isProjectStatus,
  projectIdOf,
  validateProductCreate,
  validateProductId,
  validateProjectCreate,
  validateProjectId,
  validateProjectList,
} from '../src/domain/product-project.js'

/** 断言抛出 `ProductProjectError` 并返回它（顺带检查 code / field / message 三项）。 */
function catches(body: () => unknown): ProductProjectError {
  try {
    body()
  } catch (error) {
    if (error instanceof ProductProjectError) return error
    throw error
  }
  throw new Error('期望抛 ProductProjectError，实际没有抛')
}

describe('product_id 格式（^[A-Za-z][A-Za-z0-9_-]{0,31}$）', () => {
  it('接受字母开头、字母 / 数字 / 下划线 / 连字符、最长 32 个字符的 id', () => {
    for (const id of ['a', 'Z', 'dev-company', 'P_1', 'a' + 'b'.repeat(31)]) {
      expect(validateProductId(id)).toBe(id)
    }
    expect('a' + 'b'.repeat(31)).toHaveLength(32)
  })

  it('去首尾空白后再校验', () => {
    expect(validateProductId('  dev-company  ')).toBe('dev-company')
  })

  it('拒掉非法格式，错误带字段名与收到的值', () => {
    const bad = ['1abc', '_abc', '-abc', 'a b', 'a.b', '中文', 'a' + 'b'.repeat(32)]
    for (const id of bad) {
      const error = catches(() => validateProductId(id))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('product_id')
      expect(error.message).toContain('product_id')
      expect(error.message).toContain(PRODUCT_ID_PATTERN.source)
    }
  })

  it('缺必填 / 不是字符串都拒：字段名指向 product_id', () => {
    for (const value of [undefined, null, '', '   ', 42, ['x']]) {
      const error = catches(() => validateProductId(value))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('product_id')
      expect(error.message).toContain('product_id')
    }
  })
})

describe('validateProductCreate', () => {
  it('product_id / name / git_url 必填，description / license 可选', () => {
    const values = validateProductCreate({
      product_id: 'dev-company',
      name: ' 研发公司 ',
      git_url: ' https://example.com/dev-company.git ',
      description: ' 一句话描述 ',
      license: ' Apache-2.0 ',
    })
    expect(values).toEqual({
      product_id: 'dev-company',
      name: '研发公司',
      git_url: 'https://example.com/dev-company.git',
      description: '一句话描述',
      license: 'Apache-2.0',
    })
  })

  it('可选字段没带 / 纯空白都是 undefined（落库为 NULL）', () => {
    for (const value of [undefined, null, '', '   ']) {
      const values = validateProductCreate({
        product_id: 'dev-company',
        name: '研发公司',
        git_url: 'https://example.com/dev-company.git',
        description: value,
        license: value,
      })
      expect(values.description).toBeUndefined()
      expect(values.license).toBeUndefined()
    }
  })

  it('缺必填时 field 指向缺的那个字段', () => {
    const base = { product_id: 'dev-company', name: '研发公司', git_url: 'https://example.com/x.git' }
    const noName = catches(() => validateProductCreate({ ...base, name: undefined }))
    expect(noName.code).toBe('invalid_argument')
    expect(noName.field).toBe('name')
    expect(noName.message).toContain('name')

    const noGitUrl = catches(() => validateProductCreate({ ...base, git_url: '  ' }))
    expect(noGitUrl.field).toBe('git_url')
    expect(noGitUrl.message).toContain('git_url')

    const noProductId = catches(() => validateProductCreate({ ...base, product_id: undefined }))
    expect(noProductId.field).toBe('product_id')
  })

  it('可选字段给的不是字符串就拒（不静默当没带）', () => {
    const base = { product_id: 'dev-company', name: '研发公司', git_url: 'https://example.com/x.git' }
    const error = catches(() => validateProductCreate({ ...base, description: 42 }))
    expect(error.code).toBe('invalid_argument')
    expect(error.field).toBe('description')
  })
})

describe('validateProjectCreate', () => {
  it('product_id / name 必填，context_md 可选（缺省空串）', () => {
    expect(
      validateProjectCreate({ product_id: ' dev-company ', name: ' 一期 ', context_md: undefined }),
    ).toEqual({ product_id: 'dev-company', name: '一期', context_md: '' })
    expect(
      validateProjectCreate({ product_id: 'dev-company', name: '一期', context_md: ' 背景  ' }),
    ).toEqual({ product_id: 'dev-company', name: '一期', context_md: '背景' })
  })

  it('缺必填时 field 指向缺的那个字段', () => {
    const noProduct = catches(() => validateProjectCreate({ product_id: undefined, name: '一期' }))
    expect(noProduct.code).toBe('invalid_argument')
    expect(noProduct.field).toBe('product_id')

    const noName = catches(() => validateProjectCreate({ product_id: 'dev-company', name: '' }))
    expect(noName.field).toBe('name')
    expect(noName.message).toContain('name')
  })

  it('context_md 给的不是字符串就拒', () => {
    const error = catches(() =>
      validateProjectCreate({ product_id: 'dev-company', name: '一期', context_md: 1 }),
    )
    expect(error.field).toBe('context_md')
  })
})

describe('validateProjectId / validateProjectList', () => {
  it('project_id 必填非空、去首尾空白', () => {
    expect(validateProjectId(' dev-company-1 ')).toBe('dev-company-1')
    const error = catches(() => validateProjectId('   '))
    expect(error.field).toBe('project_id')
    expect(error.message).toContain('project_id')
  })

  it('project_list 过滤条件两项都可省', () => {
    expect(validateProjectList({})).toEqual({ product_id: undefined, status: undefined })
    expect(validateProjectList({ product_id: ' dev-company ', status: 'closed' })).toEqual({
      product_id: 'dev-company',
      status: 'closed',
    })
  })

  it('project_list 的 status 不是 open / closed 就拒，错误带字段名与收到的值', () => {
    for (const status of ['done', 'OPEN', '', 1]) {
      const error = catches(() => validateProjectList({ status }))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('status')
      expect(error.message).toContain('status')
      expect(error.message).toContain('open / closed')
    }
  })
})

describe('项目状态机（只有 open → closed）', () => {
  it('状态取值与迁移表钉死（方案 §4.3 只有「关闭项目」，没有重开）', () => {
    expect([...PROJECT_STATUSES]).toEqual(['open', 'closed'])
    expect(PROJECT_TRANSITIONS).toEqual({ open: ['closed'], closed: [] })
  })

  it('isProjectStatus 只认这两个值', () => {
    expect(isProjectStatus('open')).toBe(true)
    expect(isProjectStatus('closed')).toBe(true)
    for (const value of ['OPEN', 'archived', '', undefined, null, 1]) {
      expect(isProjectStatus(value)).toBe(false)
    }
  })

  it('open → closed 合法；closed 是终态', () => {
    expect(canTransitionProject('open', 'closed')).toBe(true)
    expect(() => assertProjectTransition('open', 'closed', 'dev-company-1')).not.toThrow()

    expect(canTransitionProject('closed', 'open')).toBe(false)
    expect(canTransitionProject('closed', 'closed')).toBe(false)
    expect(canTransitionProject('open', 'open')).toBe(false)
  })

  it('非法迁移抛 invalid_transition，消息画出当前状态与目标状态', () => {
    const alreadyClosed = catches(() => assertProjectTransition('closed', 'closed', 'dev-company-1'))
    expect(alreadyClosed.code).toBe('invalid_transition')
    expect(alreadyClosed.field).toBe('status')
    expect(alreadyClosed.message).toContain('dev-company-1')
    expect(alreadyClosed.message).toContain('已经在 closed 状态')

    const reopen = catches(() => assertProjectTransition('closed', 'open', 'dev-company-1'))
    expect(reopen.code).toBe('invalid_transition')
    expect(reopen.message).toContain('不能从 closed 迁移到 open')
    expect(reopen.message).toContain('终态没有可用的迁移')

    const sameOpen = catches(() => assertProjectTransition('open', 'open'))
    expect(sameOpen.message).toContain('已经在 open 状态')
  })
})

describe('projectIdOf', () => {
  it('拼成 <product_id>-<seq_no>（product_id 自带连字符也不歧义）', () => {
    expect(projectIdOf('dev-company', 1)).toBe('dev-company-1')
    expect(projectIdOf('dev-company', 12)).toBe('dev-company-12')
  })
})
