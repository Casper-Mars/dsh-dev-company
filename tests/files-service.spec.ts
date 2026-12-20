/**
 * 本地文件服务（src/files/file-service.ts）：名单点归一、落盘布局、覆盖语义与路径越界拒绝。
 *
 * 对应卡片行为清单：
 * ① 落盘按 <filesDir>/<workitem_id>/ 分目录，写读内容一致；
 * ② 含 ../ 或绝对路径的读写请求被拒（可读错误、不落盘），符号链接指向根外也拒；
 * ③ 无文件时目录列举返回 [] 不报错；
 * ④ 覆盖同名文件不产生新版本、旧内容不再可读；
 * ⑤ 名单点归一（非 ASCII NFC / 路径分隔符）只有一处实现（本文件静态断言 + 行为断言）。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FileError,
  createLocalFileService,
  normalizeFilePath,
  normalizeWorkitemId,
  type LocalFileService,
} from '../src/files/file-service.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const SRC_ROOT = path.join(REPO_ROOT, 'src')

let root: string
let filesDir: string
let service: LocalFileService

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'dev-company-files-'))
  filesDir = path.join(root, 'files')
  service = createLocalFileService({ filesDir })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function fileError(run: () => unknown): FileError {
  try {
    run()
  } catch (error) {
    if (error instanceof FileError) return error
    throw error
  }
  throw new Error('期望抛 FileError，但没有抛')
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

function listSrcFiles(): Array<{ rel: string; text: string }> {
  return readdirSync(SRC_ROOT, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .sort()
    .map((file) => ({
      rel: file.split(path.sep).join('/'),
      text: readFileSync(path.join(SRC_ROOT, file), 'utf8'),
    }))
}

describe('AC⑤ 名单点归一的规则与单点实现', () => {
  it('NFC 合成、反斜杠转斜杠、折叠 ./ 与空段', () => {
    expect(normalizeFilePath('docs\\cafe\u0301.md')).toBe('docs/café.md')
    expect(normalizeFilePath('./docs//a.md')).toBe('docs/a.md')
    expect(normalizeFilePath('docs\\sub\\a.md')).toBe('docs/sub/a.md')
    expect(normalizeFilePath('a/./b/c.md')).toBe('a/b/c.md')
  })

  it('拒绝 ../、绝对路径、盘符、结尾斜杠、空路径、控制字符与非字符串', () => {
    const invalidPathCases = [
      '../a.md',
      'a/../b.md',
      'a\\..\\b.md',
      '/etc/passwd',
      'C:\\x.md',
      'C:/x.md',
      '\\\\server\\share\\a.md',
      'a/',
      '.',
      'a/./',
    ]
    for (const value of invalidPathCases) {
      const error = fileError(() => normalizeFilePath(value))
      expect(error.code).toBe('invalid_path')
      expect(error.field).toBe('path')
      expect(error.message.length).toBeGreaterThan(0)
    }
    const invalidArgumentCases: unknown[] = ['', 'a\u0000b', 'a\nb', 123, undefined, null, ['a.md']]
    for (const value of invalidArgumentCases) {
      const error = fileError(() => normalizeFilePath(value))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('path')
      expect(error.message.length).toBeGreaterThan(0)
    }
    // 错误里能读出原因与收到的值
    expect(fileError(() => normalizeFilePath('../a.md')).message).toContain('..')
    expect(fileError(() => normalizeFilePath('/etc/passwd')).message).toContain('绝对路径')
  })

  it('workitem_id 复用同一归一，只允许单级目录名', () => {
    expect(normalizeWorkitemId('w_01')).toBe('w_01')
    expect(normalizeWorkitemId('cafe\u0301')).toBe('café')
    expect(fileError(() => normalizeWorkitemId('../w1')).code).toBe('invalid_path')
    expect(fileError(() => normalizeWorkitemId('a/b')).code).toBe('invalid_path')
    expect(fileError(() => normalizeWorkitemId('')).code).toBe('invalid_argument')
    expect(fileError(() => normalizeWorkitemId('../w1')).field).toBe('workitem_id')
  })

  it('NFC 归一与反斜杠转换在整个 src 里各只有一处实现，且都在 file-service.ts', () => {
    const nfcPattern = /\.normalize\('NFC'\)/g
    const slashPattern = /\.replace\(\/\\\\\/g,\s*'\/'\)/g
    const nfcHits: string[] = []
    const slashHits: string[] = []
    for (const file of listSrcFiles()) {
      const nfc = file.text.match(nfcPattern) ?? []
      const slash = file.text.match(slashPattern) ?? []
      if (nfc.length > 0) nfcHits.push(file.rel + ' x' + nfc.length)
      if (slash.length > 0) slashHits.push(file.rel + ' x' + slash.length)
    }
    expect(nfcHits).toEqual(['files/file-service.ts x1'])
    expect(slashHits).toEqual(['files/file-service.ts x1'])
    // 三个处理器不自己再做一遍归一：只 import 归一函数
    const toolsText = readFileSync(path.join(SRC_ROOT, 'tools', 'files-tools.ts'), 'utf8')
    expect(toolsText).toContain('normalizeFilePath')
    expect(toolsText).not.toContain(".normalize('NFC')")
  })
})

describe('filesDir 与落盘布局（AC①）', () => {
  it('filesDir 可配置；缺省是工作区（cwd）下 .dev-company/files', () => {
    expect(service.filesDir).toBe(path.resolve(filesDir))
    expect(createLocalFileService().filesDir).toBe(
      path.resolve(process.cwd(), '.dev-company', 'files'),
    )
  })

  it('写读内容一致，文件落在 <filesDir>/<workitem_id>/ 且按归一后的相对路径分目录', async () => {
    const bytes = Buffer.from('第一版\ncafé\n', 'utf8')
    const written = await service.write('w1', 'docs\\报告.md', bytes)
    expect(written).toEqual({ path: 'docs/报告.md', size: bytes.byteLength })

    const onDisk = path.join(filesDir, 'w1', 'docs', '报告.md')
    expect(existsSync(onDisk)).toBe(true)
    expect(readFileSync(onDisk).equals(bytes)).toBe(true)

    // 读也用同一套归一：./ 与 // 命中同一文件
    const stored = await service.read('w1', './docs//报告.md')
    expect(stored.path).toBe('docs/报告.md')
    expect(stored.size).toBe(bytes.byteLength)
    expect(stored.content.equals(bytes)).toBe(true)

    // 工单之间按目录隔离
    await service.write('w2', 'docs/报告.md', Buffer.from('另一张工单', 'utf8'))
    expect((await service.read('w1', 'docs/报告.md')).content.toString('utf8')).toBe('第一版\ncafé\n')
    expect((await service.read('w2', 'docs/报告.md')).content.toString('utf8')).toBe('另一张工单')

    expect(await service.list('w1')).toEqual([{ path: 'docs/报告.md', size: bytes.byteLength }])
    expect(service.workitemDir('w1')).toBe(path.join(filesDir, 'w1'))
  })

  it('读不存在的文件报 not_found（可读错误），size 返回 null', async () => {
    await service.write('w1', 'a.md', Buffer.from('x'))
    const error = await fileErrorAsync(() => service.read('w1', 'nope.md'))
    expect(error.code).toBe('not_found')
    expect(error.field).toBe('path')
    expect(error.message).toContain('nope.md')
    expect(await service.size('w1', 'nope.md')).toBeNull()
    expect(await service.list('w-no-dir')).toEqual([])
  })
})

describe('AC④ 覆盖同名文件：不产生新版本，旧内容不再可读', () => {
  it('同名再写只留一份文件，读回新内容，list 仍然只有一条', async () => {
    await service.write('w1', 'out/report.md', Buffer.from('第一版', 'utf8'))
    await service.write('w1', 'out/report.md', Buffer.from('第二版-更长', 'utf8'))

    expect((await service.read('w1', 'out/report.md')).content.toString('utf8')).toBe('第二版-更长')
    expect(await service.list('w1')).toEqual([
      { path: 'out/report.md', size: Buffer.byteLength('第二版-更长') },
    ])

    const onDisk = readdirSync(path.join(filesDir, 'w1'), { recursive: true, encoding: 'utf8' })
    const reportFiles = onDisk.filter((entry) => entry.endsWith('report.md'))
    expect(reportFiles.length).toBe(1)
    // 没有版本目录、没有临时文件残留
    expect(onDisk.some((entry) => entry.includes('.tmp-'))).toBe(false)
    expect(readdirSync(path.join(filesDir, 'w1')).sort()).toEqual(['out'])
  })
})

describe('AC② 路径越界拒绝：../ 与绝对路径', () => {
  it('写请求含 ../ 或绝对路径被拒，根外文件不动、不落盘', async () => {
    const outside = path.join(root, 'secret.md')
    writeFileSync(outside, '秘密', 'utf8')

    for (const bad of ['../secret.md', 'docs/../../secret.md', outside, '/etc/passwd', 'C:\\x.md', 'docs\\..\\..\\secret.md']) {
      const error = await fileErrorAsync(() => service.write('w1', bad, Buffer.from('覆盖', 'utf8')))
      expect(error.code).toBe('invalid_path')
      expect(error.field).toBe('path')
      expect(error.message.length).toBeGreaterThan(0)
    }

    expect(readFileSync(outside, 'utf8')).toBe('秘密')
    expect(readdirSync(root).sort()).toEqual(['secret.md'])
    expect(existsSync(path.join(filesDir, 'w1'))).toBe(false)
  })

  it('读请求含 ../ 或绝对路径被拒，不读出根外或根下的文件', async () => {
    writeFileSync(path.join(root, 'secret.md'), '根外秘密', 'utf8')
    mkdirSync(path.join(filesDir, 'w1'), { recursive: true })
    writeFileSync(path.join(filesDir, 'secret.md'), '根下秘密', 'utf8')

    for (const bad of ['../secret.md', '/etc/passwd', path.join(root, 'secret.md')]) {
      const error = await fileErrorAsync(() => service.read('w1', bad))
      expect(error.code).toBe('invalid_path')
      expect(error.field).toBe('path')
    }
    // 同一工单目录内正常文件仍可读
    await service.write('w1', 'ok.md', Buffer.from('ok', 'utf8'))
    expect((await service.read('w1', 'ok.md')).content.toString('utf8')).toBe('ok')
  })

  it('workitem_id 含 ../ 或分隔符时读写都被拒', async () => {
    const writeError = await fileErrorAsync(() => service.write('../escape', 'a.md', Buffer.from('x')))
    expect(writeError.code).toBe('invalid_path')
    expect(writeError.field).toBe('workitem_id')
    expect(existsSync(path.join(root, 'escape'))).toBe(false)

    const readError = await fileErrorAsync(() => service.read('a/b', 'x.md'))
    expect(readError.code).toBe('invalid_path')
    expect(readError.field).toBe('workitem_id')
    expect(fileError(() => service.workitemDir('../w')).code).toBe('invalid_path')
    expect(await fileErrorAsync(() => service.list('../w'))).toMatchObject({ code: 'invalid_path' })
  })

  it('符号链接指向根外时读写都拒（realpath 兜底）', async () => {
    const outsideDir = path.join(root, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(path.join(outsideDir, 'leak.md'), '根外内容', 'utf8')
    mkdirSync(path.join(filesDir, 'w1'), { recursive: true })
    symlinkSync(outsideDir, path.join(filesDir, 'w1', 'link'), 'dir')

    const readError = await fileErrorAsync(() => service.read('w1', 'link/leak.md'))
    expect(readError.code).toBe('invalid_path')
    const writeError = await fileErrorAsync(() => service.write('w1', 'link/evil.md', Buffer.from('x')))
    expect(writeError.code).toBe('invalid_path')
    expect(existsSync(path.join(outsideDir, 'evil.md'))).toBe(false)
    const sizeError = await fileErrorAsync(() => service.size('w1', 'link/leak.md'))
    expect(sizeError.code).toBe('invalid_path')
  })

  it('工单目录本身是指向根外的符号链接时，读写列举都拒且不在根外建目录', async () => {
    const outsideDir = path.join(root, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(path.join(outsideDir, 'leak.md'), '根外内容', 'utf8')
    mkdirSync(filesDir, { recursive: true })
    symlinkSync(outsideDir, path.join(filesDir, 'w-link'), 'dir')

    const readError = await fileErrorAsync(() => service.read('w-link', 'leak.md'))
    expect(readError).toMatchObject({ code: 'invalid_path', field: 'workitem_id' })

    const sizeError = await fileErrorAsync(() => service.size('w-link', 'leak.md'))
    expect(sizeError).toMatchObject({ code: 'invalid_path', field: 'workitem_id' })

    const listError = await fileErrorAsync(() => service.list('w-link'))
    expect(listError).toMatchObject({ code: 'invalid_path', field: 'workitem_id' })

    const writeError = await fileErrorAsync(() =>
      service.write('w-link', 'nested/evil.md', Buffer.from('x')),
    )
    expect(writeError.code).toBe('invalid_path')
    expect(existsSync(path.join(outsideDir, 'nested'))).toBe(false)
    expect(existsSync(path.join(outsideDir, 'evil.md'))).toBe(false)
    expect(readdirSync(outsideDir)).toEqual(['leak.md'])
  })
})

describe('错误分类：路径某段是已存在文件归 invalid_argument', () => {
  it('工单目录被同名文件占用时 read / size / list / write 都报 invalid_argument 而不是 io_error', async () => {
    mkdirSync(filesDir, { recursive: true })
    writeFileSync(path.join(filesDir, 'w-file'), 'not a dir', 'utf8')
    for (const run of [
      () => service.read('w-file', 'a.md'),
      () => service.size('w-file', 'a.md'),
      () => service.list('w-file'),
      () => service.write('w-file', 'a.md', Buffer.from('x')),
    ]) {
      const error = await fileErrorAsync(run)
      expect(error.code).toBe('invalid_argument')
      expect(error.message.length).toBeGreaterThan(0)
    }
    // 没把 w-file 覆盖成文件，也没在里面写东西
    expect(readFileSync(path.join(filesDir, 'w-file'), 'utf8')).toBe('not a dir')
  })

  it('路径中间段是文件时：写 / 读 / size 都报 invalid_argument，不落盘', async () => {
    await service.write('w1', 'a.md', Buffer.from('x'))
    const writeError = await fileErrorAsync(() => service.write('w1', 'a.md/b.md', Buffer.from('y')))
    expect(writeError.code).toBe('invalid_argument')
    const readError = await fileErrorAsync(() => service.read('w1', 'a.md/b.md'))
    expect(readError.code).toBe('invalid_argument')
    const sizeError = await fileErrorAsync(() => service.size('w1', 'a.md/b.md'))
    expect(sizeError.code).toBe('invalid_argument')
    expect(readFileSync(path.join(filesDir, 'w1', 'a.md'), 'utf8')).toBe('x')
    expect(existsSync(path.join(filesDir, 'w1', 'a.md', 'b.md'))).toBe(false)
  })
})

describe('磁盘枚举跳过无法归一的文件名', () => {
  it('控制字符 / 反斜杠 / NFD 名字被跳过，正常文件照列不拖垮整份 list', async () => {
    await service.write('w1', 'ok.md', Buffer.from('ok'))
    const dirW1 = path.join(filesDir, 'w1')
    writeFileSync(path.join(dirW1, 'bad\\name.md'), 'x', 'utf8')
    writeFileSync(path.join(dirW1, 'ctl\u0001.md'), 'x', 'utf8')
    writeFileSync(path.join(dirW1, 'cafe\u0301.md'), 'x', 'utf8')
    mkdirSync(path.join(dirW1, 'sub\\dir'), { recursive: true })
    writeFileSync(path.join(dirW1, 'sub\\dir', 'inner.md'), 'x', 'utf8')

    await expect(service.list('w1')).resolves.toEqual([{ path: 'ok.md', size: 2 }])
  })
})

