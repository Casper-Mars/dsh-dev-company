/**
 * 管理面板壳（方案 §4.1「布局：顶部标题栏 + 页签（产品 / 项目 / 收件箱）+ 内容区；面板内 hash 路由」）：
 * 读 `location.hash` → `parseHash` 选页，`navigate` 把路由写回 `location.hash`（可复制、可刷新还原）。
 *
 * 路由边界（方案没写死，见 `routes.ts` 文件头）：空 hash / 不认识的路径都落产品列表；
 * 挂载时若 hash 为空就把它规范成 `#/products`（`replaceState`，不产生历史记录），刷新 / 重挂后由 URL 还原同一视图。
 *
 * 组件自己订阅 `hashchange`（浏览器前进 / 后退与外部改 hash 都会触发），不依赖宿主的导航服务。
 *
 * 两个面板级的小口径：
 * - **回跳带看板筛选**：从看板点进详情再点「← 看板」时，把进详情前看板上的 `to` / `state` 筛选带回去
 *   （`lastBoardFilters` 记住最近一次看板路由的筛选；深链接直接开详情时没有筛选，回跳就是不带筛选的看板）；
 * - **页签**：`产品` 与 `收件箱` 永远可用；`项目` 要知道是哪个产品的项目列表——进过项目列表就回到那个产品，
 *   深链接直接开看板 / 详情（没有 productId）时跳产品列表（不把页签做成点不动的 disabled）。
 * 页头顺带显示当前 Web 人身份 `human:web`（只展示；写操作的 actor 由宿主写死）。
 */
import React, { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { WEB_ACTOR, type DevCompanyApi } from './api.js'
import { styles } from './components.js'
import type { NavigateFn } from './nav.js'
import { BoardPage } from './pages/board.js'
import { InboxPage } from './pages/inbox.js'
import { ProductsPage } from './pages/products.js'
import { ProjectsPage } from './pages/projects.js'
import { WorkitemPage } from './pages/workitem.js'
import { hashFor, parseHash, type BoardFilters } from './routes.js'

function readHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash
}

interface TabSpec {
  key: string
  label: string
  active: boolean
  onClick?: () => void
}

/** 管理面板本体（`main` 的 keyed occupant 渲染它，`api` 由注册项的 `inject` face 传进来）。 */
export function DevCompanyPanel({ api }: { api: DevCompanyApi }): JSX.Element {
  const [parsed, setParsed] = useState(() => parseHash(readHash()))
  // 当前所在产品：项目页能直接知道；看板 / 详情页沿用上一次进过的产品，供「项目」页签跳回。
  const [lastProductId, setLastProductId] = useState<string | null>(null)
  // 最近一次看板路由上的筛选：从看板进详情后，「← 看板」回跳时带上它（深链接直接开详情时是空筛选）。
  const [lastBoardFilters, setLastBoardFilters] = useState<BoardFilters>({})

  useEffect(() => {
    if (readHash() === '' || readHash() === '#') window.history.replaceState(null, '', '#/products')
    const onHashChange = (): void => setParsed(parseHash(readHash()))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const navigate = useCallback<NavigateFn>((route, filters?: BoardFilters) => {
    const hash = hashFor(route, filters)
    if (readHash() !== hash) window.location.hash = hash
    setParsed(parseHash(hash))
  }, [])

  const route = parsed.route
  useEffect(() => {
    if (route.name === 'projects') setLastProductId(route.productId)
  }, [route])
  const boardFilters = parsed.board
  useEffect(() => {
    if (route.name === 'board') setLastBoardFilters(boardFilters)
  }, [route, boardFilters])

  const activeProductId = route.name === 'projects' ? route.productId : lastProductId
  const tabs: TabSpec[] = [
    {
      key: 'products',
      label: '产品',
      active: route.name === 'products' || route.name === 'projects',
      onClick: () => navigate({ name: 'products' }),
    },
    {
      key: 'projects',
      label: '项目',
      active: route.name === 'projects' || route.name === 'board' || route.name === 'workitem',
      // 不知道是哪个产品的项目时跳产品列表（深链接直接开看板 / 详情的情况），不把页签做成点不动的 disabled。
      onClick:
        activeProductId === null
          ? () => navigate({ name: 'products' })
          : () => navigate({ name: 'projects', productId: activeProductId }),
    },
    {
      key: 'inbox',
      label: '收件箱',
      active: route.name === 'inbox',
      onClick: () => navigate({ name: 'inbox' }),
    },
  ]

  let content: ReactNode
  if (route.name === 'products') {
    content = <ProductsPage api={api} navigate={navigate} />
  } else if (route.name === 'projects') {
    content = <ProjectsPage key={route.productId} api={api} navigate={navigate} productId={route.productId} />
  } else if (route.name === 'board') {
    content = (
      <BoardPage
        key={route.projectId}
        api={api}
        navigate={navigate}
        projectId={route.projectId}
        filters={parsed.board}
        onFiltersChange={(next) => navigate({ name: 'board', projectId: route.projectId }, next)}
      />
    )
  } else if (route.name === 'workitem') {
    content = (
      <WorkitemPage
        key={route.projectId + '/' + route.workitemId}
        api={api}
        navigate={navigate}
        projectId={route.projectId}
        workitemId={route.workitemId}
        boardFilters={lastBoardFilters}
      />
    )
  } else {
    content = <InboxPage api={api} navigate={navigate} />
  }

  return (
    <div data-testid="dev-company-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto' }}>
      <div style={{ ...styles.pageHeader, padding: '12px 20px 0' }}>
        <div style={styles.row}>
          <h1 style={{ ...styles.pageTitle, fontSize: '16px' }}>研发公司</h1>
          <span style={{ ...styles.muted, ...styles.mono }} data-testid="web-actor">
            当前身份 {WEB_ACTOR}
          </span>
        </div>
        <nav style={styles.toolbar} aria-label="面板页签">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              data-testid={'tab-' + tab.key}
              style={tab.active ? styles.buttonPrimary : styles.button}
              aria-pressed={tab.active}
              disabled={tab.onClick === undefined}
              onClick={tab.onClick}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>
      {content}
    </div>
  )
}
