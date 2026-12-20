/**
 * 产品 / 项目的五个工具（方案 §4.2 / §4.3 的操作 + §4.8 的 `products.list / create`、`projects.list / create / close`）。
 *
 * 签名照方案第四节，唯一多出来的东西是构造时的依赖：`now`（时钟，注入后单测可钉死时间）。
 *
 * **写路径收敛到单一写入入口 `writeProduct` / `writeProject`（都已导出）**：三个写工具
 * （`product_create` / `project_create` / `project_close`）都只经过它们——一个 `BEGIN IMMEDIATE` 事务里
 * 「读现状 → 领域校验 → 落库 → 读回」，校验抛错就整笔回滚。后续写路径（dev03 的串行队列包装、
 * 改产品 / 重开项目等）也走同两个入口；**别在工具外另开写事务或直接写这两个表**。
 *
 * 本卡的判定口径：
 * - `product_create`：`product_id` 必填 + 格式（§4.2），`name` / `git_url` 必填，`description` / `license` 可选；
 *   同一 `product_id` 再建一次报 `conflict`（id 是主键，不是覆盖面）；
 * - `project_create`：入参只有 `product_id` / `name` / `context_md`（§4.3 的弹窗字段）——`project_id` 与
 *   `seq_no` 由写入入口在**写事务里**分配（`seq_no = MAX+1`，`project_id = <product_id>-<seq_no>`）；
 *   产品不存在报 `not_found`（`field = 'product_id'`）；
 * - `project_close`：只有 `open → closed` 一条边（§4.3），写 `closed_at` 与 `update_time`；已关闭再关报
 *   `invalid_transition`；不碰该项目下的 WorkItem（方案没有 force 取消活动任务的语义）；
 * - `product_list` / `project_list`：新建倒序；`project_list` 可按 `product_id` 与 `status` 过滤，
 *   查不到返回空数组（不报错）。
 *
 * 跨模块的一条（不在这里实现）：**已关闭的项目不能再新建 WorkItem**——由 `workitem_create` 自己判，
 * 报 `WorkitemError('project_closed')`（Leader 追认 2026-12-20，非人工拍板；只拦新建）。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  ProductProjectError,
  assertProjectTransition,
  projectIdOf,
  validateProductCreate,
  validateProjectCreate,
  validateProjectId,
  validateProjectList,
  type Product,
  type Project,
} from '../domain/product-project.js'
import { withImmediateTransaction } from '../store/connection.js'
import {
  listProducts,
  listProjects,
  nextProjectSeqNo,
  persistProduct,
  persistProject,
  productExists,
  readProduct,
  readProject,
} from './product-project-rows.js'

/** 构造五个工具的依赖。 */
export interface ProductProjectToolDeps {
  /** store 连接（要已 migrate）；工具不自己开 / 关连接。 */
  db: DatabaseSync
  /** 时钟；缺省 `() => new Date()`，时间一律 `toISOString()`（RFC3339 毫秒 UTC）。 */
  now?: () => Date
}

/** `product_create` 入参（§4.2 弹窗五个字段）。 */
export interface ProductCreateArgs {
  product_id: string
  name: string
  git_url: string
  description?: string
  license?: string
}

/** `project_create` 入参（§4.3 弹窗字段 + 所属产品）。 */
export interface ProjectCreateArgs {
  product_id: string
  name: string
  context_md?: string
}

/** `project_list` 入参（§4.3 的筛选：所属产品 + 状态）。 */
export interface ProjectListArgs {
  product_id?: string
  status?: string
}

/** `project_close` 入参（要关的项目）。 */
export interface ProjectCloseArgs {
  project_id: string
}

/** 五个工具（方法名就是工具名，接线卡直接按名注册）。 */
export interface ProductProjectTools {
  product_create(input: ProductCreateArgs): Product
  product_list(): Product[]
  project_create(input: ProjectCreateArgs): Project
  project_list(input?: ProjectListArgs): Project[]
  project_close(input: ProjectCloseArgs): Project
}

/**
 * 唯一写入入口（产品，已导出）：所有 `products` 写路径都只经过它。
 *
 * 一个 `BEGIN IMMEDIATE` 事务里：读现状（`current`，新建是 `null`）→ `plan` 做领域校验并给出下一版
 * 整行 → 落库 → 读回；`plan` 抛错就整段回滚，不留半写的行。
 *
 * `plan` 里可以放心调领域校验并返回改好的整行；不要在别的模块另开写事务或直接写 `products`。
 */
export function writeProduct(
  db: DatabaseSync,
  productId: string,
  plan: (current: Product | null, productId: string) => Product,
): Product {
  return withImmediateTransaction(db, () => {
    const current = readProduct(db, productId)
    const record = plan(current, productId)
    persistProduct(db, record, current !== null)
    const saved = readProduct(db, productId)
    if (saved === null) {
      throw new ProductProjectError('not_found', '产品 ' + productId + ' 写入后读不到', 'product_id')
    }
    return saved
  })
}

/**
 * 唯一写入入口（项目，已导出）：所有 `projects` 写路径（本卡的 create / close，以及后续的重开等）
 * 都只经过它，口径同 `writeProduct`。
 *
 * `projectId` 传字符串就按它读现状（关闭项目）；传生成函数就在事务里取一个 id（新建项目——
 * `seq_no = MAX+1` 只在持写锁时稳定，所以 id 与 seq_no 都必须在事务里定）。`plan` 拿到的是
 * 「按这个 id 读到的现状」与「这次要写的 id」，返回改好的整行。
 */
export function writeProject(
  db: DatabaseSync,
  projectId: string | (() => string),
  plan: (current: Project | null, projectId: string) => Project,
): Project {
  return withImmediateTransaction(db, () => {
    const id = typeof projectId === 'function' ? projectId() : projectId
    const current = readProject(db, id)
    const record = plan(current, id)
    persistProject(db, record, current !== null)
    const saved = readProject(db, id)
    if (saved === null) {
      throw new ProductProjectError('not_found', '项目 ' + id + ' 写入后读不到', 'project_id')
    }
    return saved
  })
}

/** 创建五个工具。同一份 deps 建出来的工具实例都走同一个 `db` 与同两个写入入口。 */
export function createProductProjectTools(deps: ProductProjectToolDeps): ProductProjectTools {
  const { db } = deps
  const now = deps.now ?? ((): Date => new Date())

  const product_create = (input: ProductCreateArgs): Product => {
    const values = validateProductCreate(input)
    return writeProduct(db, values.product_id, (current, productId) => {
      if (current !== null) {
        throw new ProductProjectError(
          'conflict',
          '产品 ' + productId + ' 已存在：product_id 是主键，换一个 id 再建',
          'product_id',
        )
      }
      const createdAt = now().toISOString()
      return {
        product_id: productId,
        name: values.name,
        git_url: values.git_url,
        description: values.description ?? null,
        license: values.license ?? null,
        create_time: createdAt,
        update_time: createdAt,
      }
    })
  }

  const product_list = (): Product[] => listProducts(db)

  const project_create = (input: ProjectCreateArgs): Project => {
    const values = validateProjectCreate(input)
    // seq_no 在写事务里取（MAX+1 只在持写锁时稳定），project_id 由它拼出——两者都在事务里，
    // 所以 id 生成器顺带把 seq_no 交给 plan（同一个闭包对象，同一笔事务内一写一读）
    const allocation = { seqNo: 0 }
    return writeProject(
      db,
      () => {
        allocation.seqNo = nextProjectSeqNo(db, values.product_id)
        return projectIdOf(values.product_id, allocation.seqNo)
      },
      (current, projectId) => {
        if (!productExists(db, values.product_id)) {
          throw new ProductProjectError(
            'not_found',
            'product_id: 产品 ' + values.product_id + ' 不存在，先建产品再建项目',
            'product_id',
          )
        }
        // 防御：seq_no 由 MAX+1 在写锁里分配，正常永远撞不上；只有绕过写入口手插了同 id 的行
        // 才会走到这里——报 conflict，而不是静默覆盖别人的行
        if (current !== null) {
          throw new ProductProjectError(
            'conflict',
            '项目 ' + projectId + ' 已存在：seq_no 分配撞上了库里已有的行',
            'project_id',
          )
        }
        const createdAt = now().toISOString()
        return {
          project_id: projectId,
          product_id: values.product_id,
          seq_no: allocation.seqNo,
          name: values.name,
          context_md: values.context_md,
          status: 'open',
          create_time: createdAt,
          update_time: createdAt,
          closed_at: null,
        }
      },
    )
  }

  const project_list = (input: ProjectListArgs = {}): Project[] => {
    const filters = validateProjectList(input)
    return listProjects(db, { product_id: filters.product_id, status: filters.status })
  }

  const project_close = (input: ProjectCloseArgs): Project => {
    const projectId = validateProjectId(input.project_id)
    return writeProject(db, projectId, (current) => {
      if (current === null) {
        throw new ProductProjectError('not_found', '项目 ' + projectId + ' 不存在', 'project_id')
      }
      assertProjectTransition(current.status, 'closed', projectId)
      // 只改项目自己这一行：不读也不改该项目下的 WorkItem（方案 §4.3 只有 open → closed 一条边，
      // 没有平台原实现那个 force 取消活动任务的语义）。关完之后「不能再新建工单」由 workitem_create
      // 自己拦（`project_closed`），已有工单照常 update / submit / cancel。
      const closedAt = now().toISOString()
      return {
        ...current,
        status: 'closed',
        closed_at: closedAt,
        update_time: closedAt,
      }
    })
  }

  return { product_create, product_list, project_create, project_list, project_close }
}
