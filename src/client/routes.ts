/**
 * 面板内 hash 路由（方案 §4.1 的五行表）：解析 / 生成都在这一个文件，纯函数、不碰 window。
 *
 * 五条路由：
 * | `#/products`                                | 产品列表 |
 * | `#/products/:productId/projects`            | 产品下的项目列表 |
 * | `#/projects/:projectId/board`               | 项目看板（可带 `?to=…&state=…` 筛选） |
 * | `#/projects/:projectId/workitems/:workitemId` | WorkItem 详情 |
 * | `#/inbox`                                   | 收件箱 |
 *
 * 方案没写死、这里定下的边界（交付说明的未覆盖项里有记）：
 * - 空 hash / 不认识的路径 → 落到产品列表（`#/products`）：面板从侧栏打开时 hash 通常为空；
 * - 路径段按 `/` 切、逐段 `decodeURIComponent`（生成时逐段 `encodeURIComponent`），产品 / 项目 id
 *   里常见的 `-` / `_` 不受影响；
 * - 筛选参数只认 `to`（非空串）与 `state`（六个状态之一），其余 query 键忽略、非法值当没传；
 *   生成的 query 顺序固定为 `to` 在前、`state` 在后，便于复制链接比对。
 */
import { WORKITEM_STATES, type WorkitemState } from '../domain/workitem.js'

/** 五条路由（`board` 的筛选用单独的 `BoardFilters`，不混进路由身份）。 */
export type Route =
  | { name: 'products' }
  | { name: 'projects'; productId: string }
  | { name: 'board'; projectId: string }
  | { name: 'workitem'; projectId: string; workitemId: string }
  | { name: 'inbox' }

/** 看板的两个筛选（写进 URL query，可分享）。 */
export interface BoardFilters {
  to?: string
  state?: WorkitemState
}

/** 解析结果：路由 + 看板筛选（非看板路由的筛选恒为空）。 */
export interface ParsedHash {
  route: Route
  board: BoardFilters
}

/** 六个状态的固定顺序（看板六列，方案 §4.4）；直接取领域的 `WORKITEM_STATES`，不另抄一份。 */
export const BOARD_COLUMNS: readonly WorkitemState[] = WORKITEM_STATES

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function readQuery(query: string): BoardFilters {
  const filters: BoardFilters = {}
  for (const part of query.split('&')) {
    if (part.length === 0) continue
    const eq = part.indexOf('=')
    const rawKey = eq === -1 ? part : part.slice(0, eq)
    const rawValue = eq === -1 ? '' : part.slice(eq + 1)
    const key = decodeSegment(rawKey)
    const value = decodeSegment(rawValue)
    if (key === 'to') {
      if (value.length > 0) filters.to = value
      continue
    }
    if (key === 'state') {
      if ((WORKITEM_STATES as readonly string[]).includes(value)) {
        filters.state = value as WorkitemState
      }
    }
  }
  return filters
}

/**
 * 解析一个 hash（带不带前导 `#` 都行）成路由 + 看板筛选。
 * 空 hash、不认识的路径、缺参数的路径都落到产品列表（见文件头的边界）。
 */
export function parseHash(hash: string): ParsedHash {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const queryAt = raw.indexOf('?')
  const pathPart = queryAt === -1 ? raw : raw.slice(0, queryAt)
  const queryPart = queryAt === -1 ? '' : raw.slice(queryAt + 1)
  const segments = pathPart.split('/').filter((segment) => segment.length > 0).map(decodeSegment)
  const board: BoardFilters = readQuery(queryPart)
  const fallback: ParsedHash = { route: { name: 'products' }, board: {} }

  if (segments.length === 1 && segments[0] === 'products') return { route: { name: 'products' }, board: {} }
  if (segments.length === 1 && segments[0] === 'inbox') return { route: { name: 'inbox' }, board: {} }
  if (segments.length === 3 && segments[0] === 'products' && segments[2] === 'projects') {
    const productId = segments[1] as string
    if (productId.length > 0) return { route: { name: 'projects', productId }, board: {} }
    return fallback
  }
  if (segments.length === 3 && segments[0] === 'projects' && segments[2] === 'board') {
    const projectId = segments[1] as string
    if (projectId.length > 0) return { route: { name: 'board', projectId }, board }
    return fallback
  }
  if (segments.length === 4 && segments[0] === 'projects' && segments[2] === 'workitems') {
    const projectId = segments[1] as string
    const workitemId = segments[3] as string
    if (projectId.length > 0 && workitemId.length > 0) {
      return { route: { name: 'workitem', projectId, workitemId }, board: {} }
    }
    return fallback
  }
  return fallback
}

/** 看板筛选 → query 串（空筛选给空串；顺序固定 `to` → `state`）。 */
export function boardQuery(filters: BoardFilters = {}): string {
  const parts: string[] = []
  if (filters.to !== undefined && filters.to.length > 0) parts.push('to=' + encodeURIComponent(filters.to))
  if (filters.state !== undefined) parts.push('state=' + encodeURIComponent(filters.state))
  return parts.length === 0 ? '' : '?' + parts.join('&')
}

/** 五条路由的 hash 生成（`#` 开头，可直接赋给 `location.hash`）。 */
export function hashFor(route: Route, filters: BoardFilters = {}): string {
  switch (route.name) {
    case 'products':
      return '#/products'
    case 'projects':
      return '#/products/' + encodeURIComponent(route.productId) + '/projects'
    case 'board':
      return '#/projects/' + encodeURIComponent(route.projectId) + '/board' + boardQuery(filters)
    case 'workitem':
      return (
        '#/projects/' +
        encodeURIComponent(route.projectId) +
        '/workitems/' +
        encodeURIComponent(route.workitemId)
      )
    case 'inbox':
      return '#/inbox'
  }
}
