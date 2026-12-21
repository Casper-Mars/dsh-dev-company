/**
 * WorkItem 领域模型：状态机、实体校验与 blocked_by 无环。
 *
 * 对应卡片 AC①（queued → working → in_review → done 与 queued → cancelled 两条链路走通）、
 * AC②（blocked_by 成环被拒绝并给出可读错误，非法状态迁移被拒绝）、AC③ 的领域侧（免审提交落 done）。
 *
 * 期望的迁移边按方案（docs/tech-design-workitem-v1.6.md 第一节状态图）硬编码，不从实现里读：
 * 从实现读等于拿实现证明实现，实现写错了断言照样绿。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_ATTEMPTS,
  WORKITEM_STATES,
  WORKITEM_TRANSITIONS,
  WorkitemError,
  assertTransition,
  canTransition,
  isHumanTarget,
  isWorkitemState,
  nextStateOnSubmit,
  resolveSubmitTarget,
  type WorkitemState,
} from '../src/domain/workitem.js'
import {
  assertBlockedByAcyclic,
  findBlockedByCycle,
  optionalText,
  requireText,
  validateBlockedBy,
  validateFiles,
  validateInputContent,
  validateLimit,
  validateOutputContent,
  validateReason,
  validateRequiresReview,
  validateState,
  validateTitle,
  validateTo,
} from '../src/domain/validation.js'

/**
 * 方案第一节状态图逐条：from → 可去的状态。
 * queued → in_review / done 是「人承接的提交路径」（Leader 裁定 2026-12-20，非人工拍板；方案状态图原本漏了这两条边）。
 */
const DIAGRAM: Record<WorkitemState, WorkitemState[]> = {
  queued: ['working', 'in_review', 'done', 'cancelled'],
  working: ['in_review', 'done', 'queued', 'failed', 'cancelled'],
  in_review: ['done', 'queued'],
  done: [],
  failed: [],
  cancelled: [],
}

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('期望抛错，但没有抛')
}

/** 入参 / 实体校验失败：断言是 WorkitemError('invalid_argument') 并返回它。 */
function invalidArgument(run: () => unknown): WorkitemError {
  const error = thrown(run)
  expect(error).toBeInstanceOf(WorkitemError)
  const workitemError = error as WorkitemError
  expect(workitemError.code).toBe('invalid_argument')
  return workitemError
}

describe('状态机（方案第一节状态图）', () => {
  it('六个状态，顺序同方案第一节与看板六列；max_attempts 默认 300', () => {
    expect(WORKITEM_STATES).toEqual([
      'queued',
      'working',
      'in_review',
      'done',
      'failed',
      'cancelled',
    ])
    expect(DEFAULT_MAX_ATTEMPTS).toBe(300)
    expect(isWorkitemState('queued')).toBe(true)
    expect(isWorkitemState('running')).toBe(false)
  })

  it('合法迁移边与状态图逐条一致，其余组合都非法（36 个组合全查）', () => {
    for (const from of WORKITEM_STATES) {
      expect(WORKITEM_TRANSITIONS[from], from + ' 的出边').toEqual(DIAGRAM[from])
      for (const to of WORKITEM_STATES) {
        expect(canTransition(from, to), from + ' → ' + to).toBe(DIAGRAM[from].includes(to))
      }
    }
  })

  it('AC① queued → working → in_review → done 链路走通', () => {
    expect(() => {
      assertTransition('queued', 'working', 'w1')
      assertTransition('working', 'in_review', 'w1')
      assertTransition('in_review', 'done', 'w1')
    }).not.toThrow()
  })

  it('AC① queued → cancelled 链路走通', () => {
    expect(() => assertTransition('queued', 'cancelled', 'w1')).not.toThrow()
  })

  it('AC② 非法迁移被拒绝，错误带工单、状态与允许的迁移', () => {
    const error = thrown(() => assertTransition('queued', 'failed', 'w1'))
    expect(error).toBeInstanceOf(WorkitemError)
    const failure = error as WorkitemError
    expect(failure.code).toBe('invalid_transition')
    expect(failure.field).toBe('state')
    expect(failure.message).toContain('w1')
    expect(failure.message).toContain('queued')
    expect(failure.message).toContain('failed')
    expect(failure.message).toContain('允许的迁移：working / in_review / done / cancelled')
  })

  it('终态没有出边；同状态重复迁移单独说清楚', () => {
    const terminal = thrown(() => assertTransition('done', 'working', 'w1'))
    expect((terminal as WorkitemError).code).toBe('invalid_transition')
    expect(terminal.message).toContain('done')
    expect(terminal.message).toContain('终态没有可用的迁移')

    const same = thrown(() => assertTransition('done', 'done', 'w1'))
    expect((same as WorkitemError).code).toBe('invalid_transition')
    expect(same.message).toContain('已经在 done 状态')
  })

  it('nextStateOnSubmit：requires_review=true 落 in_review，false 直接 done（AC③）', () => {
    expect(nextStateOnSubmit(true)).toBe('in_review')
    expect(nextStateOnSubmit(false)).toBe('done')
  })

  it('isHumanTarget 认 human 与 human:<actor>，不认别的', () => {
    expect(isHumanTarget('human')).toBe(true)
    expect(isHumanTarget('human:web')).toBe(true)
    expect(isHumanTarget('humanoid')).toBe(false)
    expect(isHumanTarget('dev')).toBe(false)
    // 空 actor 不算人（'human:' 是坏值）——收紧后按 agent 口径走
    expect(isHumanTarget('human:')).toBe(false)
  })
})

describe('提交路径的状态门（Leader 裁定 2026-12-20：人承接可从 queued / working 提交）', () => {
  it('人承接：queued 与 working 都能提交，需审落 in_review、免审落 done', () => {
    for (const state of ['queued', 'working'] as const) {
      expect(resolveSubmitTarget({ id: 'w1', state, to: 'human:web', requires_review: true }), state).toBe(
        'in_review',
      )
      expect(resolveSubmitTarget({ id: 'w1', state, to: 'human', requires_review: false }), state).toBe(
        'done',
      )
    }
  })

  it('agent 承接：只能从 working 提交，queued 被拒且错误可读', () => {
    expect(resolveSubmitTarget({ id: 'w1', state: 'working', to: 'dev', requires_review: true })).toBe(
      'in_review',
    )
    expect(resolveSubmitTarget({ id: 'w1', state: 'working', to: 'dev', requires_review: false })).toBe(
      'done',
    )

    const error = thrown(() =>
      resolveSubmitTarget({ id: 'w1', state: 'queued', to: 'dev', requires_review: true }),
    )
    expect(error).toBeInstanceOf(WorkitemError)
    const failure = error as WorkitemError
    expect(failure.code).toBe('invalid_transition')
    expect(failure.field).toBe('state')
    expect(failure.message).toContain('queued')
    expect(failure.message).toContain('agent 承接的工单只能从 working 提交')
    expect(failure.message).toContain('in_review')
  })

  it('人承接也不能从 in_review 或终态提交', () => {
    for (const state of ['in_review', 'done', 'failed', 'cancelled'] as const) {
      const error = thrown(() =>
        resolveSubmitTarget({ id: 'w1', state, to: 'human:web', requires_review: true }),
      )
      expect(error).toBeInstanceOf(WorkitemError)
      expect((error as WorkitemError).code, state).toBe('invalid_transition')
    }
  })
})

describe('实体校验', () => {
  it('title 必填、去首尾空白；报错带字段名与收到的值', () => {
    expect(validateTitle('  写方案  ')).toBe('写方案')

    const blank = invalidArgument(() => validateTitle('   '))
    expect(blank.field).toBe('title')
    expect(blank.message).toContain('title')

    const wrongType = invalidArgument(() => validateTitle(42))
    expect(wrongType.field).toBe('title')
    expect(wrongType.message).toContain('title')
    expect(wrongType.message).toContain('42')
  })

  it('input_content / output_content 必填，保留原文空白', () => {
    expect(validateInputContent('  背景\n- 约束  ')).toBe('  背景\n- 约束  ')
    expect(validateOutputContent('完成')).toBe('完成')

    const blankInput = invalidArgument(() => validateInputContent('  '))
    expect(blankInput.field).toBe('input_content')
    expect(blankInput.message).toContain('input_content')

    const blankOutput = invalidArgument(() => validateOutputContent(''))
    expect(blankOutput.field).toBe('output_content')
    expect(blankOutput.message).toContain('output_content')
  })

  it('to 必填、去首尾空白', () => {
    expect(validateTo('  dev  ')).toBe('dev')
    const blank = invalidArgument(() => validateTo(''))
    expect(blank.field).toBe('to')
    expect(blank.message).toContain('to')
  })

  it('requires_review 可选布尔，传了非布尔报错带字段名', () => {
    expect(validateRequiresReview(undefined)).toBeUndefined()
    expect(validateRequiresReview(null)).toBeUndefined()
    expect(validateRequiresReview(true)).toBe(true)
    expect(validateRequiresReview(false)).toBe(false)

    const wrong = invalidArgument(() => validateRequiresReview('yes'))
    expect(wrong.field).toBe('requires_review')
    expect(wrong.message).toContain('requires_review')
    expect(wrong.message).toContain('"yes"')
  })

  it('reason 可选；纯空白按没带，值去首尾空白', () => {
    expect(validateReason(undefined)).toBeUndefined()
    expect(validateReason('   ')).toBeUndefined()
    expect(validateReason(' 需求已撤回 ')).toBe('需求已撤回')
  })

  it('optionalText / requireText 的边界', () => {
    expect(optionalText('', 'lease_id')).toBeUndefined()
    expect(optionalText('   ', 'lease_id')).toBeUndefined()
    expect(optionalText(' lease-1 ', 'lease_id')).toBe('lease-1')
    expect(optionalText(null, 'lease_id')).toBeUndefined()
    const wrong = invalidArgument(() => optionalText(42, 'lease_id'))
    expect(wrong.field).toBe('lease_id')
    expect(wrong.message).toContain('lease_id')

    expect(requireText('x', 'id')).toBe('x')
    const typeError = invalidArgument(() => requireText(undefined, 'id'))
    expect(typeError.field).toBe('id')
    expect(typeError.message).toContain('id')
  })

  it('inputs / outputs 元素：四项必填非空，报错带下标路径', () => {
    expect(
      validateFiles([{ id: ' f1 ', title: ' 需求 ', kind: 'md', path: 'docs/a.md' }], 'inputs'),
    ).toEqual([{ id: 'f1', title: '需求', kind: 'md', path: 'docs/a.md' }])
    expect(validateFiles([], 'inputs')).toEqual([])

    const notArray = invalidArgument(() => validateFiles({ id: 'f1' }, 'inputs'))
    expect(notArray.field).toBe('inputs')
    expect(notArray.message).toContain('inputs')

    const badItem = invalidArgument(() => validateFiles(['not-an-object'], 'outputs'))
    expect(badItem.field).toBe('outputs[0]')
    expect(badItem.message).toContain('outputs[0]')

    const missingPath = invalidArgument(() =>
      validateFiles([{ id: 'f1', title: '说明', kind: 'md', path: '' }], 'inputs'),
    )
    expect(missingPath.field).toBe('inputs[0].path')
    expect(missingPath.message).toContain('inputs[0].path')
  })

  it('blocked_by：去重 + 排序；非数组 / 空 id 报错带字段名', () => {
    expect(validateBlockedBy(['w2', ' w1 ', 'w2'])).toEqual(['w1', 'w2'])
    expect(validateBlockedBy([])).toEqual([])

    const notArray = invalidArgument(() => validateBlockedBy('w1'))
    expect(notArray.field).toBe('blocked_by')
    expect(notArray.message).toContain('blocked_by')

    const blankItem = invalidArgument(() => validateBlockedBy(['w1', '  ']))
    expect(blankItem.field).toBe('blocked_by[1]')
    expect(blankItem.message).toContain('blocked_by[1]')
  })

  it('state 过滤值必须是六个状态之一；limit 必须是正整数', () => {
    expect(validateState('queued')).toBe('queued')
    const badState = invalidArgument(() => validateState('running'))
    expect(badState.field).toBe('state')
    expect(badState.message).toContain('state')
    expect(badState.message).toContain('running')

    expect(validateLimit(10)).toBe(10)
    for (const value of [0, -1, 1.5, '10', null]) {
      const badLimit = invalidArgument(() => validateLimit(value))
      expect(badLimit.field).toBe('limit')
      expect(badLimit.message).toContain('limit')
    }
  })
})

describe('blocked_by 无环（AC②）', () => {
  /** a → b 表示 a 被 b 阻塞（a 依赖 b）。 */
  function edgesOf(pairs: Record<string, string[]>): Map<string, string[]> {
    return new Map(Object.entries(pairs))
  }

  it('无依赖、链、菱形 DAG 都不算环', () => {
    expect(findBlockedByCycle(edgesOf({}), 'a', [])).toBeUndefined()
    expect(findBlockedByCycle(edgesOf({}), 'a', ['b'])).toBeUndefined()
    expect(findBlockedByCycle(edgesOf({ b: ['c'], c: [] }), 'a', ['b'])).toBeUndefined()
    // 菱形：d → b / c → a，a 再加依赖 d 之前的图本身无环
    const diamond = edgesOf({ d: ['b', 'c'], b: ['a'], c: ['a'] })
    expect(findBlockedByCycle(diamond, 'x', ['d'])).toBeUndefined()
    // 别处的环不涉及 a，不算 a 的环
    expect(findBlockedByCycle(edgesOf({ x: ['y'], y: ['x'] }), 'a', ['z'])).toBeUndefined()
  })

  it('二环、三环、自环都能找出来，环上 id 首尾都是本工单', () => {
    expect(findBlockedByCycle(edgesOf({ b: ['a'] }), 'a', ['b'])).toEqual(['a', 'b', 'a'])
    expect(findBlockedByCycle(edgesOf({ b: ['c'], c: ['a'] }), 'a', ['b'])).toEqual([
      'a',
      'b',
      'c',
      'a',
    ])
    expect(findBlockedByCycle(edgesOf({}), 'a', ['a'])).toEqual(['a', 'a'])
    // 多条路径里只要有一条走回来就算环
    const multi = edgesOf({ b: ['d'], d: [], c: ['a'] })
    expect(findBlockedByCycle(multi, 'a', ['b', 'c'])).toEqual(['a', 'c', 'a'])
  })

  it('update 是整份替换：旧出边不算，换成空依赖后不再成环', () => {
    // 库里已是 a ↔ b 的坏数据；把 a 的 blocked_by 换成空，旧边 a → b 不再参与
    expect(findBlockedByCycle(edgesOf({ a: ['b'], b: ['a'] }), 'a', [])).toBeUndefined()
    // 换成 d 之后只看 a → d
    expect(findBlockedByCycle(edgesOf({ a: ['b'], b: ['a'], d: [] }), 'a', ['d'])).toBeUndefined()
  })

  it('assertBlockedByAcyclic 成环时抛 blocked_by_cycle，消息画出环并点名字段', () => {
    const error = thrown(() => assertBlockedByAcyclic(edgesOf({ b: ['a'] }), 'a', ['b']))
    expect(error).toBeInstanceOf(WorkitemError)
    const failure = error as WorkitemError
    expect(failure.code).toBe('blocked_by_cycle')
    expect(failure.field).toBe('blocked_by')
    expect(failure.message).toContain('blocked_by 成环：a → b → a')
    expect(failure.message).toContain('无环')

    expect(() => assertBlockedByAcyclic(edgesOf({ b: ['c'] }), 'a', ['b'])).not.toThrow()
  })
})
