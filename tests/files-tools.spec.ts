/**
 * files.list / files.read / files.upload 三个处理器（src/tools/files-tools.ts）：
 * 与 workitem inputs / outputs 元数据配合、落盘布局、路径越界拒绝、覆盖语义与空集。
 *
 * 对应卡片行为清单：
 * ① 上传后经 files.read 读回内容一致，输出文件按 workitem 分目录存放（<filesDir>/<workitem_id>/）；
 * ② 含 ../ 或绝对路径的读写请求被拒（可读错误、不落盘）；
 * ③ 无文件时 files.list 返回空集（[]）不报错；
 * ④ 覆盖同名文件不产生新版本、旧内容不再可读；
 * ⑤ 元数据里非 ASCII / 路径分隔符写法不同的 path 按同一规则命中原文件（单点归一见 files-service.spec.ts）。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkItem } from '../src/domain/workitem.js'
import { FileError, createLocalFileService } from '../src/files/file-service.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import {
  createFilesTools,
  type FilesListArgs,
  type FilesToolDeps,
  type FilesTools,
} from '../src/tools/files-tools.js'
import {
  createWorkitemTools,
  type WorkitemCreateArgs,
  type WorkitemTools,
} from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const SRC_ROOT = path.join(REPO_ROOT, 'src')

let dir: string
let filesDir: string
let db: DatabaseSync
let workitems: WorkitemTools
let files: FilesTools
let workitemIdSeq: number
let fileIdSeq: number

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-files-tools-'))
  filesDir = path.join(dir, 'files')
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1')
  seedProject(db, 'proj-1', 'prod-1')
  workitemIdSeq = 0
  fileIdSeq = 0
  workitems = createWorkitemTools({
    db,
    from: 'human:web',
    now: () => new Date(NOW),
    nextId: () => 'w' + ++workitemIdSeq,
  })
  const deps: FilesToolDeps = {
    db,
    files: createLocalFileService({ filesDir }),
    nextId: () => 'f' + ++fileIdSeq,
  }
  files = createFilesTools(deps)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string, seqNo = 1): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, '项目 ' + projectId, NOW, NOW)
}

function createWorkitem(overrides: Partial<WorkitemCreateArgs> = {}): WorkItem {
  return workitems.workitem_create({
    project_id: 'proj-1',
    title: '写方案',
    input_content: '背景：文件本地存储',
    to: 'human:web',
    ...overrides,
  })
}

function b64(content: string | Buffer): string {
  return (typeof content === 'string' ? Buffer.from(content, 'utf8') : content).toString('base64')
}

async function fileErrorAsync(run: () => Promise<unknown>): Promise<FileError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof FileError) return error
    throw error
  }
  throw new Error('期望抛 FileError，但没有抛')
}

describe('处理器契约（方案 §4.8）', () => {
  it('方法名就是 files.list / files.read / files.upload，不多不少', () => {
    expect(Object.keys(files).sort()).toEqual(['files.list', 'files.read', 'files.upload'])
  })
})

describe('AC① 上传 → 元数据 → files.read 读回一致，按工单分目录', () => {
  it('输出文件落在 <filesDir>/<workitem_id>/，放进 outputs 后按 id 读回同样字节', async () => {
    const wi = createWorkitem()
    expect(wi.id).toBe('w1')
    const payload = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x68, 0x69])

    const uploaded = await files['files.upload']({
      workitem_id: wi.id,
      path: 'docs\\交付.md',
      content_base64: payload.toString('base64'),
      id: 'f-custom',
      title: '交付说明',
      kind: 'markdown',
    })
    expect(uploaded).toEqual({
      id: 'f-custom',
      title: '交付说明',
      kind: 'markdown',
      path: 'docs/交付.md',
      size: payload.byteLength,
    })

    const onDisk = path.join(filesDir, wi.id, 'docs', '交付.md')
    expect(existsSync(onDisk)).toBe(true)
    expect(readFileSync(onDisk).equals(payload)).toBe(true)

    const submitted = workitems.workitem_submit({
      id: wi.id,
      output_content: '交付完成',
      outputs: [uploaded],
    })
    expect(submitted.outputs).toEqual([
      { id: 'f-custom', title: '交付说明', kind: 'markdown', path: 'docs/交付.md' },
    ])

    const readBack = await files['files.read']({ workitem_id: wi.id, id: 'f-custom' })
    expect(readBack.content_base64).toBe(payload.toString('base64'))
    expect(Buffer.from(readBack.content_base64, 'base64').equals(payload)).toBe(true)
    expect(readBack).toEqual({
      id: 'f-custom',
      title: '交付说明',
      kind: 'markdown',
      path: 'docs/交付.md',
      size: payload.byteLength,
      content_base64: payload.toString('base64'),
    })
  })

  it('上传缺省补 id / title / kind：title 取文件名，kind 取小写扩展名，无扩展名用 file', async () => {
    const wi = createWorkitem()
    const a = await files['files.upload']({
      workitem_id: wi.id,
      path: '方案/报告.PDF',
      content_base64: b64('x'),
    })
    expect(a).toMatchObject({ id: 'f1', title: '报告.PDF', kind: 'pdf', path: '方案/报告.PDF' })

    const b = await files['files.upload']({
      workitem_id: wi.id,
      path: 'README',
      content_base64: b64('y'),
    })
    expect(b).toMatchObject({ id: 'f2', title: 'README', kind: 'file' })

    const c = await files['files.upload']({
      workitem_id: wi.id,
      path: '.env',
      content_base64: '',
    })
    expect(c).toMatchObject({ id: 'f3', title: '.env', kind: 'file', size: 0 })
  })

  it('输入文件（inputs 元数据）同样能按 id 读回', async () => {
    const wi = createWorkitem({
      inputs: [{ id: 'f-in', title: '输入材料', kind: 'md', path: 'in/brief.md' }],
    })
    await files['files.upload']({
      workitem_id: wi.id,
      path: 'in/brief.md',
      content_base64: b64('输入正文'),
      id: 'f-real',
    })
    const readBack = await files['files.read']({ workitem_id: wi.id, id: 'f-in' })
    expect(readBack).toMatchObject({
      id: 'f-in',
      title: '输入材料',
      kind: 'md',
      path: 'in/brief.md',
      size: Buffer.byteLength('输入正文'),
      content_base64: b64('输入正文'),
    })
  })
})

describe('AC③ 无文件时 files.list 返回空集', () => {
  it('工单没有 inputs / outputs：返回 [] 不报错，也不建目录', async () => {
    const wi = createWorkitem()
    await expect(files['files.list']({ workitem_id: wi.id })).resolves.toEqual([])
    expect(existsSync(path.join(filesDir, wi.id))).toBe(false)
  })

  it('元数据里的文件不在盘上：仍列出，size 为 null；盘上有文件的给字节数', async () => {
    const wi = createWorkitem({
      inputs: [{ id: 'missing', title: '未上传', kind: 'md', path: 'a/b.md' }],
    })
    await files['files.upload']({ workitem_id: wi.id, path: 'docs/c.txt', content_base64: b64('abc'), id: 'ok' })
    workitems.workitem_submit({
      id: wi.id,
      output_content: '完成',
      outputs: [{ id: 'ok', title: '已上传', kind: 'txt', path: 'docs/c.txt' }],
    })
    await expect(files['files.list']({ workitem_id: wi.id })).resolves.toEqual([
      { id: 'missing', title: '未上传', kind: 'md', path: 'a/b.md', size: null },
      { id: 'ok', title: '已上传', kind: 'txt', path: 'docs/c.txt', size: 3 },
    ])
  })
})

describe('AC⑤ 元数据里不同的写法按同一规则归一到同一个文件', () => {
  it('元数据 path 是 NFD + 反斜杠，上传用 NFC + 斜杠，read / list 仍命中原文件', async () => {
    const wi = createWorkitem({
      inputs: [{ id: 'f-in', title: '输入', kind: 'md', path: 'docs\\cafe\u0301.md' }],
    })
    const uploaded = await files['files.upload']({
      workitem_id: wi.id,
      path: 'docs/café.md',
      content_base64: b64('内容'),
      id: 'f-real',
    })
    expect(uploaded.path).toBe('docs/café.md')

    const readBack = await files['files.read']({ workitem_id: wi.id, id: 'f-in' })
    expect(readBack.path).toBe('docs/café.md')
    expect(readBack.content_base64).toBe(b64('内容'))

    await expect(files['files.list']({ workitem_id: wi.id })).resolves.toEqual([
      { id: 'f-in', title: '输入', kind: 'md', path: 'docs/café.md', size: Buffer.byteLength('内容') },
    ])
  })
})

describe('AC② 路径越界拒绝', () => {
  it('上传路径含 ../ 或绝对路径被拒：可读错误、不落盘、不建工单目录', async () => {
    const wi = createWorkitem()
    const outside = path.join(dir, 'abs.md')
    const badPaths = [
      '../escape.md',
      'docs/../../escape.md',
      'docs\\..\\..\\escape.md',
      outside,
      '/etc/passwd',
      'C:\\x.md',
      path.join(filesDir, 'escape.md'),
    ]
    for (const bad of badPaths) {
      const error = await fileErrorAsync(() =>
        files['files.upload']({ workitem_id: wi.id, path: bad, content_base64: b64('x') }),
      )
      expect(error.code).toBe('invalid_path')
      expect(error.field).toBe('path')
      expect(error.message.length).toBeGreaterThan(0)
    }
    expect(existsSync(path.join(dir, 'escape.md'))).toBe(false)
    expect(existsSync(path.join(filesDir, 'escape.md'))).toBe(false)
    expect(existsSync(outside)).toBe(false)
    expect(existsSync(path.join(filesDir, wi.id))).toBe(false)
  })

  it('读请求的路径来自元数据：../ 或绝对路径同样被拒，不读出根外文件', async () => {
    writeFileSync(path.join(dir, 'secret.md'), '根外秘密', 'utf8')
    mkdirSync(filesDir, { recursive: true })
    writeFileSync(path.join(filesDir, 'secret.md'), '根下秘密', 'utf8')
    const wi = createWorkitem({
      inputs: [
        { id: 'up', title: '上跳', kind: 'md', path: '../secret.md' },
        { id: 'abs', title: '绝对', kind: 'md', path: '/etc/passwd' },
      ],
    })
    const upError = await fileErrorAsync(() => files['files.read']({ workitem_id: wi.id, id: 'up' }))
    expect(upError.code).toBe('invalid_path')
    expect(upError.field).toBe('inputs[0].path')
    expect(upError.message).toContain('..')

    const absError = await fileErrorAsync(() => files['files.read']({ workitem_id: wi.id, id: 'abs' }))
    expect(absError.code).toBe('invalid_path')
    expect(absError.field).toBe('inputs[1].path')
    expect(absError.message).toContain('绝对路径')
  })

  it('workitem_id 含 ../ 或分隔符时三个处理器都拒', async () => {
    const listError = await fileErrorAsync(() => files['files.list']({ workitem_id: '../w1' }))
    expect(listError.code).toBe('invalid_path')
    expect(listError.field).toBe('workitem_id')

    const readError = await fileErrorAsync(() => files['files.read']({ workitem_id: 'a/b', id: 'f1' }))
    expect(readError.code).toBe('invalid_path')

    const uploadError = await fileErrorAsync(() =>
      files['files.upload']({ workitem_id: '../w1', path: 'a.md', content_base64: b64('x') }),
    )
    expect(uploadError.code).toBe('invalid_path')
    expect(existsSync(path.join(dir, 'w1'))).toBe(false)
  })
})

describe('AC④ 覆盖同名文件：不产生新版本，旧内容不再可读', () => {
  it('同 path 再上传覆盖旧内容：磁盘只有一份，旧 id 读到的也是新内容', async () => {
    const wi = createWorkitem()
    const v1 = await files['files.upload']({
      workitem_id: wi.id,
      path: 'out/report.md',
      content_base64: b64('第一版'),
      id: 'f1',
    })
    workitems.workitem_submit({ id: wi.id, output_content: '第一版交付', outputs: [v1] })
    const first = await files['files.read']({ workitem_id: wi.id, id: 'f1' })
    expect(first.content_base64).toBe(b64('第一版'))

    const v2 = await files['files.upload']({
      workitem_id: wi.id,
      path: 'out/report.md',
      content_base64: b64('第二版-更长'),
      id: 'f2',
    })
    expect(v2.path).toBe('out/report.md')

    // 旧 id 元数据还指向同一个 path，读回的是新内容（旧内容不再可读）
    const readOld = await files['files.read']({ workitem_id: wi.id, id: 'f1' })
    expect(readOld.content_base64).toBe(b64('第二版-更长'))

    const onDisk = readdirSync(path.join(filesDir, wi.id), { recursive: true, encoding: 'utf8' })
    expect(onDisk.filter((entry) => entry.endsWith('report.md')).length).toBe(1)
    expect(onDisk.some((entry) => entry.includes('.tmp-'))).toBe(false)

    await expect(files['files.list']({ workitem_id: wi.id })).resolves.toEqual([
      {
        id: 'f1',
        title: 'report.md',
        kind: 'md',
        path: 'out/report.md',
        size: Buffer.byteLength('第二版-更长'),
      },
    ])
  })
})

describe('错误路径与入参校验', () => {
  it('工单不存在 / 文件 id 不在元数据 / 元数据文件缺盘 / 非法 base64 / 入参不是对象', async () => {
    const wi = createWorkitem()
    const noWorkitem = await fileErrorAsync(() => files['files.list']({ workitem_id: 'w-missing' }))
    expect(noWorkitem).toMatchObject({ code: 'not_found', field: 'workitem_id' })

    const badId = await fileErrorAsync(() => files['files.read']({ workitem_id: wi.id, id: 'nope' }))
    expect(badId).toMatchObject({ code: 'not_found', field: 'id' })

    const badBase64 = await fileErrorAsync(() =>
      files['files.upload']({ workitem_id: wi.id, path: 'a.txt', content_base64: '不是base64' }),
    )
    expect(badBase64).toMatchObject({ code: 'invalid_argument', field: 'content_base64' })
    expect(existsSync(path.join(filesDir, wi.id, 'a.txt'))).toBe(false)

    const badInput = await fileErrorAsync(() =>
      files['files.list'](undefined as unknown as FilesListArgs),
    )
    expect(badInput).toMatchObject({ code: 'invalid_argument', field: 'input' })

    const missingFileWi = createWorkitem({
      inputs: [{ id: 'f-missing', title: '缺', kind: 'md', path: 'gone.md' }],
    })
    const missingFile = await fileErrorAsync(() =>
      files['files.read']({ workitem_id: missingFileWi.id, id: 'f-missing' }),
    )
    expect(missingFile).toMatchObject({ code: 'not_found', field: 'path' })
  })
})

describe('共享 helper 单点定义（评审返工）', () => {
  it('describeValue / requireText / optionalText 在整个 src 各只有一处定义，files 模块只 import', () => {
    const files = readdirSync(SRC_ROOT, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .sort()
      .map((file) => ({
        rel: file.split(path.sep).join('/'),
        text: readFileSync(path.join(SRC_ROOT, file), 'utf8'),
      }))
    const definedIn = (name: string): string[] =>
      files
        .filter((file) => new RegExp('function ' + name + '\\(').test(file.text))
        .map((file) => file.rel)
    expect(definedIn('describeValue')).toEqual(['domain/error-text.ts'])
    expect(definedIn('requireText')).toEqual(['domain/validation.ts'])
    expect(definedIn('optionalText')).toEqual(['domain/validation.ts'])

    const toolsText = readFileSync(path.join(SRC_ROOT, 'tools', 'files-tools.ts'), 'utf8')
    const serviceText = readFileSync(path.join(SRC_ROOT, 'files', 'file-service.ts'), 'utf8')
    expect(toolsText).toContain("from '../domain/error-text.js'")
    expect(toolsText).toContain("from '../domain/validation.js'")
    expect(serviceText).toContain("from '../domain/error-text.js'")
    for (const text of [toolsText, serviceText]) {
      expect(text).not.toMatch(/function (describeValue|requireText|optionalText)\(/)
    }
  })
})

describe('评审返工：坏条目降级与文件 id 冲突', () => {
  it('元数据里一条越界 path 不拖垮整份 files.list：该条带 error 与原 path，其余正常', async () => {
    const wi = createWorkitem({
      inputs: [{ id: 'bad', title: '坏', kind: 'md', path: '../secret.md' }],
    })
    await files['files.upload']({
      workitem_id: wi.id,
      path: 'ok.md',
      content_base64: b64('ok'),
      id: 'good',
    })
    workitems.workitem_submit({
      id: wi.id,
      output_content: '完成',
      outputs: [{ id: 'good', title: 'ok.md', kind: 'md', path: 'ok.md' }],
    })
    const listed = await files['files.list']({ workitem_id: wi.id })
    expect(listed).toHaveLength(2)
    expect(listed[0]).toMatchObject({
      id: 'bad',
      title: '坏',
      kind: 'md',
      path: '../secret.md',
      size: null,
    })
    expect(listed[0]?.error).toContain('..')
    expect(listed[1]).toEqual({ id: 'good', title: 'ok.md', kind: 'md', path: 'ok.md', size: 2 })
  })

  it('上传 id 已在该工单元数据里 → conflict，不落盘', async () => {
    const wi = createWorkitem({
      inputs: [{ id: 'f-dup', title: '已登记', kind: 'md', path: 'in.md' }],
    })
    const error = await fileErrorAsync(() =>
      files['files.upload']({
        workitem_id: wi.id,
        path: 'new.md',
        content_base64: b64('x'),
        id: 'f-dup',
      }),
    )
    expect(error).toMatchObject({ code: 'conflict', field: 'id' })
    expect(existsSync(path.join(filesDir, wi.id, 'new.md'))).toBe(false)
  })
})
