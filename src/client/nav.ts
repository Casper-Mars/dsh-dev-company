/**
 * 页面之间共用的跳转契约：页面只拿到 `api` 与 `navigate`（不碰 window、不碰 ctx），
 * 所以组件测试可以直接塞 spy。真正的 `location.hash` 赋值在 `panel.tsx` 里。
 */
import type { DevCompanyApi } from './api.js'
import type { BoardFilters, Route } from './routes.js'

/** 跳转到某条路由（看板可带 `to` / `state` 筛选）。 */
export interface NavigateFn {
  (route: Route, filters?: BoardFilters): void
}

/** 五个页面的公共 props。 */
export interface PageProps {
  api: DevCompanyApi
  navigate: NavigateFn
}
