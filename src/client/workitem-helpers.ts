/**
 * 面板里对 WorkItem 列表做的纯计算（看板分列 / 依赖判定 / 排序 / 筛选选项），不碰 React、不碰 DOM。
 *
 * 口径：
 * - 列内排序：`created_at` 升序，同刻按 `id` 升序（与宿主 `workitem_list` 的 `ORDER BY created_at ASC, id ASC` 一致）；
 * - 阻塞判定（方案 §4.4「`blocked_by` 未满足时显示阻塞标记」）：依赖指向的工单状态是 `done` 或
 *   `cancelled` 才算已满足；指向的工单在当前项目列表里读不到时按**未满足**算（宁可显示阻塞，
 *   不误报解锁）；
 * - 依赖都满足且 `blocked_by` 非空 → 已解锁（看板 / 详情都显示「已解锁」）。
 */
import type { WorkItem } from './api.js'

/** `id` → 工单 的索引（详情页依赖区、看板阻塞标记用）。 */
export function indexWorkitems(list: readonly WorkItem[]): Map<string, WorkItem> {
  const index = new Map<string, WorkItem>()
  for (const item of list) index.set(item.id, item)
  return index
}

/** 列内 / 区块内的 FIFO 排序（不改入参）。 */
export function sortByCreatedAsc(list: readonly WorkItem[]): WorkItem[] {
  return [...list].sort((left, right) =>
    left.created_at === right.created_at
      ? left.id.localeCompare(right.id)
      : left.created_at.localeCompare(right.created_at),
  )
}

/** 一个依赖状态算不算已满足（终态里的 done / cancelled 算满足；别的都算未满足）。 */
export function isDependencySatisfied(state: string | undefined): boolean {
  return state === 'done' || state === 'cancelled'
}

/** `blocked_by` 里还没满足的依赖 id（读不到的工单也算未满足）。 */
export function unresolvedBlockers(workitem: WorkItem, index: ReadonlyMap<string, WorkItem>): string[] {
  return workitem.blocked_by.filter((id) => !isDependencySatisfied(index.get(id)?.state))
}

/** 看板 `to` 筛选的下拉选项：当前项目里出现过的 `to` 值（去重 + 排序）。 */
export function distinctTargets(list: readonly WorkItem[]): string[] {
  const targets = new Set<string>()
  for (const item of list) targets.add(item.to)
  return [...targets].sort((left, right) => left.localeCompare(right))
}
