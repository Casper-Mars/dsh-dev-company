/**
 * 客户端测试的内存版 `DevCompanyApi`（宿主数据通道的替身）：数据、失败注入、挂起（loading 态）与调用记录。
 *
 * 语义照宿主 `src/web/data-service.ts` 的读 / 写口径（写操作的 actor 由宿主写死成 `human:web`，
 * 这里只是把客户端送来的入参记进 `calls`，**不补也不改**——测试据此断言客户端没自己传 actor）。
 */
import {
  DevCompanyError,
  type CreateProductInput,
  type CreateProjectInput,
  type CreateWorkitemInput,
  type DecideReviewInput,
  type DevCompanyApi,
  type InboxSections,
  type ListFilesInput,
  type Product,
  type Project,
  type ProjectListFilter,
  type ReadFileResult,
  type SubmitWorkitemInput,
  type UpdateWorkitemInput,
  type WorkitemListFilter,
  type WorkitemFile,
  type WorkItem,
} from '../../src/client/api.js'

/** 一条调用记录：方法名 + 原样入参（深拷贝，断言不受后续改动影响）。 */
export interface FakeCall {
  method: string
  args: unknown
  signal?: AbortSignal
}

/** 构造测试数据的小工具。 */
export function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    product_id: 'prod-1',
    name: '研发公司',
    git_url: 'https://example.com/dev-company.git',
    description: null,
    license: null,
    create_time: '2026-01-01T00:00:00.000Z',
    update_time: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    project_id: 'prod-1-1',
    product_id: 'prod-1',
    seq_no: 1,
    name: '首个项目',
    context_md: '',
    status: 'open',
    create_time: '2026-01-01T00:00:00.000Z',
    update_time: '2026-01-01T00:00:00.000Z',
    closed_at: null,
    ...overrides,
  }
}

export function makeWorkitem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'w1',
    project_id: 'prod-1-1',
    title: '写文档',
    input_content: '## 背景\n做完就行',
    inputs: [],
    from: 'human:web',
    to: 'dev',
    state: 'queued',
    requires_review: false,
    blocked_by: [],
    lease_id: null,
    lease_until: null,
    attempt: 0,
    max_attempts: 3,
    reason: null,
    output_content: '',
    outputs: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    started_at: null,
    finished_at: null,
    ...overrides,
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function base64Size(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  return Math.floor((value.length * 3) / 4) - padding
}

function baseName(relativePath: string): string {
  const index = relativePath.lastIndexOf('/')
  return index === -1 ? relativePath : relativePath.slice(index + 1)
}

function kindOf(relativePath: string): string {
  const base = baseName(relativePath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'file'
  return base.slice(dot + 1).toLowerCase()
}

/** 内存版数据通道。 */
export class FakeApi implements DevCompanyApi {
  products: Product[] = []
  projects: Project[] = []
  workitems: WorkItem[] = []
  /** `<workitem_id>/<file_id>` → 可读文件。 */
  files = new Map<string, ReadFileResult>()
  calls: FakeCall[] = []
  /** 下一次该方法的调用失败（一次性）。 */
  failNext = new Map<string, string>()
  /** 该方法一直失败。 */
  failAlways = new Map<string, string>()
  /** 该方法一直挂起（看加载骨架用）。 */
  hang = new Set<string>()
  private clock = Date.parse('2026-01-01T00:00:00.000Z')
  private counter = 0

  private now(): string {
    this.clock += 1000
    return new Date(this.clock).toISOString()
  }

  private async invoke<T>(
    method: string,
    args: unknown,
    signal: AbortSignal | undefined,
    run: () => T,
  ): Promise<T> {
    this.calls.push({ method, args: clone(args), ...(signal === undefined ? {} : { signal }) })
    if (this.hang.has(method)) {
      return new Promise<T>((_, reject) => {
        if (signal === undefined) return
        if (signal.aborted) {
          reject(new DevCompanyError('aborted', '请求已取消：' + method))
          return
        }
        signal.addEventListener('abort', () => reject(new DevCompanyError('aborted', '请求已取消：' + method)), {
          once: true,
        })
      })
    }
    const oneShot = this.failNext.get(method)
    if (oneShot !== undefined) {
      this.failNext.delete(method)
      throw new DevCompanyError('conflict', oneShot)
    }
    const always = this.failAlways.get(method)
    if (always !== undefined) throw new DevCompanyError('conflict', always)
    return run()
  }

  callsOf(method: string): FakeCall[] {
    return this.calls.filter((call) => call.method === method)
  }

  /** 预置工单（`title` 省略时用默认值）。 */
  seedWorkitem(overrides: Partial<WorkItem> = {}): WorkItem {
    const item = makeWorkitem({ id: 'w' + String(this.workitems.length + 1), ...overrides })
    this.workitems.push(item)
    return item
  }

  async listProducts(signal?: AbortSignal): Promise<Product[]> {
    return this.invoke('products.list', {}, signal, () => clone(this.products))
  }

  async createProduct(input: CreateProductInput, signal?: AbortSignal): Promise<Product> {
    return this.invoke('products.create', input, signal, () => {
      if (this.products.some((product) => product.product_id === input.product_id)) {
        throw new DevCompanyError('conflict', '产品 ' + input.product_id + ' 已存在', 'product_id')
      }
      const time = this.now()
      const product = makeProduct({
        product_id: input.product_id,
        name: input.name,
        git_url: input.git_url,
        description: input.description ?? null,
        license: input.license ?? null,
        create_time: time,
        update_time: time,
      })
      this.products.unshift(product)
      return clone(product)
    })
  }

  async listProjects(filter?: ProjectListFilter, signal?: AbortSignal): Promise<Project[]> {
    return this.invoke('projects.list', filter ?? {}, signal, () =>
      clone(
        this.projects.filter(
          (project) =>
            (filter?.product_id === undefined || project.product_id === filter.product_id) &&
            (filter?.status === undefined || project.status === filter.status),
        ),
      ),
    )
  }

  async createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<Project> {
    return this.invoke('projects.create', input, signal, () => {
      const siblings = this.projects.filter((project) => project.product_id === input.product_id)
      const seqNo = siblings.reduce((max, project) => Math.max(max, project.seq_no), 0) + 1
      const time = this.now()
      const project = makeProject({
        project_id: input.product_id + '-' + String(seqNo),
        product_id: input.product_id,
        seq_no: seqNo,
        name: input.name,
        context_md: input.context_md ?? '',
        status: 'open',
        create_time: time,
        update_time: time,
        closed_at: null,
      })
      this.projects.unshift(project)
      return clone(project)
    })
  }

  async closeProject(projectId: string, signal?: AbortSignal): Promise<Project> {
    return this.invoke('projects.close', { project_id: projectId }, signal, () => {
      const project = this.projects.find((item) => item.project_id === projectId)
      if (project === undefined) throw new DevCompanyError('not_found', '项目 ' + projectId + ' 不存在', 'project_id')
      const time = this.now()
      project.status = 'closed'
      project.closed_at = time
      project.update_time = time
      return clone(project)
    })
  }

  async listWorkitems(filter?: WorkitemListFilter, signal?: AbortSignal): Promise<WorkItem[]> {
    return this.invoke('workitems.list', filter ?? {}, signal, () =>
      clone(
        this.workitems.filter(
          (item) =>
            (filter?.project_id === undefined || item.project_id === filter.project_id) &&
            (filter?.state === undefined || item.state === filter.state) &&
            (filter?.to === undefined || item.to === filter.to),
        ),
      ),
    )
  }

  async getWorkitem(id: string, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('workitems.get', { id }, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === id)
      if (item === undefined) throw new DevCompanyError('not_found', 'WorkItem ' + id + ' 不存在', 'id')
      return clone(item)
    })
  }

  async createWorkitem(input: CreateWorkitemInput, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('workitems.create', input, signal, () => {
      this.counter += 1
      const time = this.now()
      const inputs: WorkitemFile[] = (input.input_files ?? []).map((file, index) => ({
        id: 'fi' + String(this.counter) + '-' + String(index),
        title: baseName(file.path),
        kind: kindOf(file.path),
        path: file.path,
      }))
      const item = makeWorkitem({
        id: 'w-new-' + String(this.counter),
        project_id: input.project_id,
        title: input.title,
        input_content: input.input_content,
        inputs,
        from: 'human:web',
        to: input.to,
        state: 'queued',
        requires_review: input.requires_review ?? false,
        blocked_by: input.blocked_by ?? [],
        created_at: time,
        updated_at: time,
      })
      this.workitems.push(item)
      return clone(item)
    })
  }

  async updateWorkitem(input: UpdateWorkitemInput, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('workitems.update', input, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === input.id)
      if (item === undefined) throw new DevCompanyError('not_found', 'WorkItem ' + input.id + ' 不存在', 'id')
      if (input.title !== undefined) item.title = input.title
      if (input.input_content !== undefined) item.input_content = input.input_content
      if (input.requires_review !== undefined) item.requires_review = input.requires_review
      if (input.blocked_by !== undefined) item.blocked_by = input.blocked_by
      item.updated_at = this.now()
      return clone(item)
    })
  }

  async submitWorkitem(input: SubmitWorkitemInput, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('workitems.submit', input, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === input.id)
      if (item === undefined) throw new DevCompanyError('not_found', 'WorkItem ' + input.id + ' 不存在', 'id')
      const time = this.now()
      item.output_content = input.output_content
      item.outputs = (input.output_files ?? []).map((file, index) => ({
        id: 'fo-' + String(index),
        title: baseName(file.path),
        kind: kindOf(file.path),
        path: file.path,
      }))
      item.state = item.requires_review ? 'in_review' : 'done'
      item.updated_at = time
      if (item.state === 'done') item.finished_at = time
      if (item.started_at === null) item.started_at = time
      return clone(item)
    })
  }

  async cancelWorkitem(id: string, reason?: string, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('workitems.cancel', reason === undefined ? { id } : { id, reason }, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === id)
      if (item === undefined) throw new DevCompanyError('not_found', 'WorkItem ' + id + ' 不存在', 'id')
      const time = this.now()
      item.state = 'cancelled'
      item.reason = reason ?? item.reason
      item.updated_at = time
      item.finished_at = time
      return clone(item)
    })
  }

  async listInbox(signal?: AbortSignal): Promise<InboxSections> {
    return this.invoke('reviews.list', {}, signal, () => {
      const awaitReview = this.workitems.filter(
        (item) => item.state === 'in_review' && item.requires_review,
      )
      const toMe = this.workitems.filter(
        (item) => item.to === 'human:web' && (item.state === 'queued' || item.state === 'working'),
      )
      return clone({ await_review: awaitReview, to_me: toMe })
    })
  }

  async decideReview(input: DecideReviewInput, signal?: AbortSignal): Promise<WorkItem> {
    return this.invoke('reviews.decide', input, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === input.workitem_id)
      if (item === undefined) {
        throw new DevCompanyError('not_found', 'WorkItem ' + input.workitem_id + ' 不存在', 'workitem_id')
      }
      if (input.decision === 'reject' && (input.reason === undefined || input.reason.trim().length === 0)) {
        throw new DevCompanyError('invalid_argument', '驳回必须填写 reason', 'reason')
      }
      const time = this.now()
      if (input.decision === 'approve') {
        item.state = 'done'
        item.reason = null
        item.finished_at = time
      } else {
        item.state = 'queued'
        item.reason = input.reason ?? null
      }
      item.updated_at = time
      return clone(item)
    })
  }

  async listFiles(input: ListFilesInput, signal?: AbortSignal): Promise<WorkitemFile[]> {
    return this.invoke('files.list', input, signal, () => {
      const item = this.workitems.find((candidate) => candidate.id === input.workitem_id)
      if (item === undefined) {
        throw new DevCompanyError('not_found', '工单 ' + input.workitem_id + ' 不存在', 'workitem_id')
      }
      return clone([...item.inputs, ...item.outputs])
    })
  }

  async uploadFile(input: {
    workitem_id: string
    path: string
    content_base64: string
    title?: string
    kind?: string
  }, signal?: AbortSignal): Promise<WorkitemFile & { size: number }> {
    return this.invoke('files.upload', input, signal, () => {
      const file: WorkitemFile = {
        id: 'f' + String(this.files.size + 1),
        title: input.title ?? baseName(input.path),
        kind: input.kind ?? kindOf(input.path),
        path: input.path,
      }
      const size = base64Size(input.content_base64)
      this.files.set(input.workitem_id + '/' + file.id, { ...file, size, content_base64: input.content_base64 })
      return { ...file, size }
    })
  }

  async readFile(input: { workitem_id: string; id: string }, signal?: AbortSignal): Promise<ReadFileResult> {
    return this.invoke('files.read', input, signal, () => {
      const file = this.files.get(input.workitem_id + '/' + input.id)
      if (file === undefined) throw new DevCompanyError('not_found', '文件 ' + input.id + ' 不存在', 'id')
      return clone(file)
    })
  }
}
