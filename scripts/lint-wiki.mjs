/**
 * 知识库结构校验（pnpm lint:wiki）：按技术方案 v0.1 §7.3 查四项。
 *
 * 1 目录名 / 2 一级标题 / 3 锚点存活 / 4 索引与链接一致。
 * 仓库根从脚本自身位置取（不看 cwd），无参数，每次全量扫 wiki/；全程只读不写文件。
 * 退出码：0 四项全过，1 结构失败（含 wiki/ 缺失），2 命令没跑成（未知参数、依赖加载失败、定位不到仓库根）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** 允许的分类目录（精确小写）。 */
const CATEGORY_DIRS = ['concepts', 'modules', 'ops', 'pitfalls']
/** 不参与页面枚举、也不接受为锚点目标的目录段。 */
const EXCLUDED_SEGMENTS = new Set(['.git', 'node_modules', 'dist', 'dist-server'])
/** 锚点路径允许的扩展名（§6.1）。 */
const ANCHOR_EXTENSIONS = new Set(['md', 'ts', 'tsx', 'mjs', 'js', 'cjs', 'sh', 'json', 'yml', 'yaml'])
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'mjs', 'js', 'cjs'])
const CONFIG_EXTENSIONS = new Set(['json', 'yml', 'yaml'])
const INDEX_PAGE = 'wiki/index.md'
const ANCHOR_HEADING = '锚点'
const PASS_LINE = 'wiki 结构校验通过'

/** 命令没跑成（退出码 2）。 */
class CommandError extends Error {}

const messageOf = (error) => (error instanceof Error ? error.message : String(error))

/** 仓库根：脚本自身位置的上一级，不看 process.cwd()。 */
function resolveRepoRoot() {
  let root
  try {
    root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  } catch (error) {
    throw new CommandError('定位不到仓库根：' + messageOf(error))
  }
  let info
  try {
    info = statSync(root)
  } catch {
    throw new CommandError('定位不到仓库根：' + root)
  }
  if (!info.isDirectory()) throw new CommandError('定位不到仓库根：' + root + ' 不是目录')
  return root
}

/** 解析参数：本命令不接受任何参数。 */
function parseArgs(argv) {
  if (argv.length > 0) {
    throw new CommandError('未知参数 "' + argv[0] + '"：本命令不接受参数，每次全量校验 wiki/')
  }
}

/** 校验用依赖从本 worktree 的 node_modules 加载；加载不到算命令没跑成。 */
async function loadDependencies() {
  let typescript
  try {
    const mod = await import('typescript')
    typescript = mod.default ?? mod
  } catch (error) {
    throw new CommandError('typescript 加载失败（先 pnpm install）：' + messageOf(error))
  }
  let yaml
  try {
    yaml = await import('yaml')
  } catch (error) {
    throw new CommandError('yaml 加载失败（先 pnpm install）：' + messageOf(error))
  }
  return { typescript, yaml }
}

/**
 * 逐行状态：围栏代码块（三个及以上反引号或波浪线）内的行标 fenced。
 *
 * 闭合按**开启时的字符与长度**判：开四个反引号，就得四个及以上反引号闭合；
 * 闭合行除同字符与空白外不得有其它内容（带尾随文字的行不算闭合）。
 */
function lineStates(text) {
  const lines = text.split(/\r?\n/)
  const fenced = new Array(lines.length).fill(false)
  let open = null
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (open === null) {
      const match = /^(`{3,}|~{3,})/.exec(trimmed)
      if (match) {
        open = { char: match[1][0], length: match[1].length }
        fenced[index] = true
      }
      continue
    }
    fenced[index] = true
    const closing = new RegExp('^' + open.char + '{' + open.length + ',}\\s*$')
    if (closing.test(trimmed)) open = null
  }
  return { lines, fenced }
}

/**
 * 去掉标题前的编号（4. / 2.1 / 3、 之类）。
 *
 * 只在数字确实是**编号**时才剥：单级编号必须紧跟 . / 、 / ) / ）；多级编号（2.1）
 * 允许后面只有空白。「3D 打印」「2024 年总结」这类以数字开头的标题原样保留，
 * 免得符号写成被剥后的残缺文本还判绿。
 */
function stripHeadingNumber(title) {
  const match = /^(?:\d+(?:\.\d+)+[.、)）]?|\d+[.、)）])\s*/.exec(title)
  return match ? title.slice(match[0].length).trim() : title
}

/** 收集 ATX 标题（跳过围栏代码块）。 */
function headingsOf(text) {
  const { lines, fenced } = lineStates(text)
  const collected = []
  lines.forEach((line, index) => {
    if (fenced[index]) return
    const match = /^(#{1,6})\s+(.*)$/.exec(line)
    if (!match) return
    collected.push({
      level: match[1].length,
      title: match[2].replace(/\s+#+\s*$/, '').trim(),
      line: index + 1,
    })
  })
  return collected
}

const isAnchorHeading = (title) => title === ANCHOR_HEADING || stripHeadingNumber(title) === ANCHOR_HEADING

/** 取一段文本里第一个行内代码的内容。 */
function firstInlineCode(text) {
  const match = /`([^`\n]+)`/.exec(text)
  return match ? match[1] : null
}

/** 判定路径是否存在：按段精确大小写比对。 */
function resolveExact(root, relPath) {
  const segments = relPath.split('/')
  let current = root
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    let entries
    try {
      entries = readdirSync(current)
    } catch {
      return { ok: false, kind: 'missing' }
    }
    if (entries.includes(segment)) {
      current = path.join(current, segment)
      if (index < segments.length - 1) {
        try {
          if (!statSync(current).isDirectory()) return { ok: false, kind: 'missing' }
        } catch {
          return { ok: false, kind: 'missing' }
        }
      }
      continue
    }
    const variant = entries.find((name) => name.toLowerCase() === segment.toLowerCase())
    if (variant) {
      const actual = [...segments.slice(0, index), variant, ...segments.slice(index + 1)].join('/')
      return { ok: false, kind: 'case', actual }
    }
    return { ok: false, kind: 'missing' }
  }
  try {
    const info = statSync(current)
    return { ok: true, isFile: info.isFile(), isDirectory: info.isDirectory() }
  } catch {
    return { ok: false, kind: 'missing' }
  }
}

/** 目录里真正的子目录名（跳过隐藏目录，不跟符号链接；§7.2）。 */
function subdirectories(absDir) {
  return readdirSync(absDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
}

/** 枚举 wiki/ 下所有 *.md（跳过隐藏项与排除目录，不跟符号链接）。 */
function listPages(wikiDir) {
  const pages = []
  const walk = (absDir, relDir) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      if (EXCLUDED_SEGMENTS.has(entry.name)) continue
      if (entry.isSymbolicLink()) continue
      const rel = relDir + '/' + entry.name
      if (entry.isDirectory()) walk(path.join(absDir, entry.name), rel)
      else if (entry.isFile() && entry.name.endsWith('.md')) pages.push(rel)
    }
  }
  walk(wikiDir, 'wiki')
  return pages.sort()
}

function createContext(root) {
  const failures = []
  const textCache = new Map()
  const addFailure = (check, kind, relPath, line, message) => {
    failures.push({ check, kind, path: relPath, line: line ?? null, message })
  }
  const readRel = (relPath) => {
    if (textCache.has(relPath)) return textCache.get(relPath)
    let text = null
    try {
      text = readFileSync(path.join(root, relPath), 'utf8')
    } catch {
      text = null
    }
    textCache.set(relPath, text)
    return text
  }
  return { root, failures, addFailure, readRel }
}

/** 检查 1 · 目录名。 */
function checkDirectories(ctx) {
  const { root, addFailure } = ctx
  let rootDirs
  try {
    rootDirs = subdirectories(root)
  } catch (error) {
    // 结构失败不是「命令没跑成」：I/O 异常归检查 1，不冒到 main 变成退出码 2。
    addFailure(1, '目录', '.', null, '读不到仓库根：' + messageOf(error))
    return false
  }
  const caseVariants = rootDirs.filter((name) => name !== 'wiki' && name.toLowerCase() === 'wiki')
  for (const name of caseVariants) {
    addFailure(1, '目录', name, null, '知识库目录名必须是小写 wiki')
  }
  if (!rootDirs.includes('wiki')) {
    if (caseVariants.length === 0) addFailure(1, '目录', 'wiki', null, '知识库目录不存在')
    return false
  }
  const wikiDir = path.join(root, 'wiki')
  let cats
  try {
    cats = subdirectories(wikiDir)
  } catch (error) {
    addFailure(1, '目录', 'wiki', null, '读不到 wiki 目录：' + messageOf(error))
    return false
  }
  const allowed = new Set(CATEGORY_DIRS)
  const present = new Set()
  for (const name of cats) {
    if (allowed.has(name)) {
      present.add(name)
      continue
    }
    addFailure(1, '目录', 'wiki/' + name, null, '分类目录名不在允许集合（concepts / modules / ops / pitfalls）')
  }
  for (const name of CATEGORY_DIRS) {
    if (present.has(name)) continue
    // 大小写变异体已在上一循环报过，同一处问题不重复报。
    if (cats.some((entry) => entry.toLowerCase() === name)) continue
    addFailure(1, '目录', 'wiki/' + name, null, '缺少分类目录（concepts / modules / ops / pitfalls 四个都要有）')
  }
  for (const name of CATEGORY_DIRS) {
    if (!present.has(name)) continue
    const walk = (absDir, relDir) => {
      let children
      try {
        children = subdirectories(absDir)
      } catch (error) {
        addFailure(1, '目录', relDir, null, '读不到目录：' + messageOf(error))
        return
      }
      for (const child of children) {
        addFailure(1, '目录', relDir + '/' + child, null, '分类目录下不允许子目录')
        walk(path.join(absDir, child), relDir + '/' + child)
      }
    }
    walk(path.join(wikiDir, name), 'wiki/' + name)
  }
  return true
}

/** 检查 2 · 一级标题。 */
function checkHeadings(ctx, pages) {
  for (const page of pages) {
    const text = ctx.readRel(page)
    if (text === null) {
      ctx.addFailure(2, '标题', page, null, '读不到页面')
      continue
    }
    const { lines } = lineStates(text)
    const firstIndex = lines.findIndex((line) => line.trim() !== '')
    if (firstIndex === -1) {
      ctx.addFailure(2, '标题', page, 1, '缺少一级标题：整页为空')
      continue
    }
    const isH1 = /^#\s+\S/.test(lines[firstIndex])
    if (!isH1) {
      ctx.addFailure(2, '标题', page, firstIndex + 1, '缺少一级标题：第一个非空行应为 "# 标题"')
    }
    const h1s = headingsOf(text).filter((heading) => heading.level === 1)
    for (const heading of h1s.slice(1)) {
      ctx.addFailure(2, '标题', page, heading.line, '一级标题不唯一：整页只能有一个一级标题')
    }
  }
}

/** 页面的「## 锚点」段列表：{ line, endLine }，endLine 为下一个二级及更浅标题的行号。 */
function anchorSections(text) {
  const headings = headingsOf(text)
  const sections = []
  headings.forEach((heading, index) => {
    if (heading.level !== 2 || !isAnchorHeading(heading.title)) return
    let endLine = Infinity
    for (const next of headings.slice(index + 1)) {
      if (next.level <= 2) {
        endLine = next.line
        break
      }
    }
    sections.push({ line: heading.line, endLine })
  })
  return sections
}

/** 「## 锚点」段里的条目（以「- 」开头的行）。 */
function anchorItems(text, section) {
  const { lines, fenced } = lineStates(text)
  const last = Number.isFinite(section.endLine) ? section.endLine - 1 : lines.length
  const items = []
  for (let index = section.line; index < Math.min(last, lines.length); index += 1) {
    if (fenced[index]) continue
    const line = lines[index]
    if (!/^\s*-\s+/.test(line)) continue
    items.push({ line: index + 1, text: line })
  }
  return items
}

/** 把锚点原文拆成路径与符号（§6.1）。 */
function parseAnchor(raw) {
  const trimmed = raw.trim()
  if (trimmed === '') return { error: '锚点为空' }
  const hashIndex = trimmed.indexOf('#')
  const pathPart = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex)
  const symbolPart = hashIndex === -1 ? '' : trimmed.slice(hashIndex + 1).trim()
  if (pathPart === '') return { error: '锚点路径为空：' + trimmed }
  if (/\s/.test(pathPart)) return { error: '锚点路径不能含空白：' + trimmed }
  if (pathPart.startsWith('/')) return { error: '锚点路径不能以 / 开头：' + trimmed }
  const segments = pathPart.split('/')
  if (segments.some((segment) => segment === '')) return { error: '锚点路径含空段：' + trimmed }
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return { error: '锚点路径不能含 . 或 ..：' + trimmed }
  }
  if (segments.some((segment) => segment.startsWith('.') || EXCLUDED_SEGMENTS.has(segment))) {
    return { error: '锚点落在排除目录：' + pathPart }
  }
  const extension = path.extname(pathPart).slice(1).toLowerCase()
  if (!ANCHOR_EXTENSIONS.has(extension)) return { error: '扩展名不支持：' + pathPart }
  if (hashIndex !== -1 && symbolPart === '') return { error: '锚点符号为空：' + trimmed }
  return { path: pathPart, segments, extension, symbol: symbolPart }
}

/** 顶层声明的名字（TS / JS，不看注释与字符串）。 */
function collectCodeNames(ts, extension, text, file) {
  const kind = extension === 'ts' ? ts.ScriptKind.TS : extension === 'tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.JS
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const names = new Set()
  const collectBinding = (name) => {
    if (ts.isIdentifier(name)) {
      names.add(name.text)
      return
    }
    if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const element of name.elements) {
        if (ts.isBindingElement(element)) collectBinding(element.name)
      }
    }
  }
  const collectNamedDeclaration = (node) => {
    const modifiers = node.modifiers ?? []
    if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) names.add('default')
    const name = node.name
    if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))) {
      names.add(name.text)
    }
  }
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) collectBinding(declaration.name)
      continue
    }
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) names.add(element.name.text)
      }
      continue
    }
    if (ts.isExportAssignment(statement)) {
      names.add('default')
      continue
    }
    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      collectNamedDeclaration(statement)
    }
  }
  return names
}

/** 顶层函数名（shell）：逐行正则，只认行首（可含缩进）的函数定义。 */
function collectShellFunctions(text) {
  const names = new Set()
  for (const line of text.split(/\r?\n/)) {
    const bare = /^\s*(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)/.exec(line)
    if (bare) names.add(bare[1])
    const keyword = /^\s*function\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line)
    if (keyword) names.add(keyword[1])
  }
  return names
}

/** 配置键路径：段用 . 分隔，段后可跟 [序号] 或 [键=值] 选择器。 */
function parseKeyPath(symbol) {
  const segments = []
  let index = 0
  while (index < symbol.length) {
    let key = ''
    while (index < symbol.length && symbol[index] !== '.' && symbol[index] !== '[') {
      key += symbol[index]
      index += 1
    }
    const selectors = []
    while (index < symbol.length && symbol[index] === '[') {
      const close = symbol.indexOf(']', index)
      if (close === -1) throw new Error('选择器没有闭合：' + symbol)
      selectors.push(symbol.slice(index + 1, close))
      index = close + 1
    }
    if (key === '' && selectors.length === 0) throw new Error('键路径有空段：' + symbol)
    segments.push({ key, selectors })
    if (index < symbol.length) {
      if (symbol[index] !== '.') throw new Error('键路径无法解析：' + symbol)
      index += 1
      if (index >= symbol.length) throw new Error('键路径以 . 结尾：' + symbol)
    }
  }
  if (segments.length === 0) throw new Error('键路径为空：' + symbol)
  return segments
}

const joinKeyPath = (prefix, key) => (prefix === '' ? key : prefix + '.' + key)

/** 按段下行；返回 null 表示命中，字符串表示失败说明。 */
function walkConfig(rootValue, segments, file) {
  let current = rootValue
  let consumed = ''
  for (const { key, selectors } of segments) {
    if (key !== '') {
      // 段遇到数组（如 cordis.patch.yml 顶层是操作列表）：按元素展开，命中必须恰好 1 个。
      if (Array.isArray(current)) {
        const candidates = current.filter(
          (item) =>
            item !== null &&
            typeof item === 'object' &&
            !Array.isArray(item) &&
            Object.prototype.hasOwnProperty.call(item, key),
        )
        if (candidates.length === 0) {
          return '配置键不存在：' + file + ' 的 ' + (consumed === '' ? '根' : consumed) + ' 里没有 ' + key
        }
        if (candidates.length !== 1) {
          return '配置键路径段命中 ' + candidates.length + ' 个：' + file + ' 的 ' + joinKeyPath(consumed, key)
        }
        current = candidates[0][key]
        consumed = joinKeyPath(consumed, key)
      } else {
        if (current === null || typeof current !== 'object') {
          return '配置键不存在：' + file + ' 的 ' + (consumed === '' ? '根' : consumed) + ' 不是对象'
        }
        if (!Object.prototype.hasOwnProperty.call(current, key)) {
          return '配置键不存在：' + file + ' 里没有 ' + joinKeyPath(consumed, key)
        }
        current = current[key]
        consumed = joinKeyPath(consumed, key)
      }
    }
    for (const selector of selectors) {
      if (!Array.isArray(current)) {
        return '配置选择器不适用：' + file + ' 的 ' + consumed + ' 不是数组'
      }
      if (/^\d+$/.test(selector.trim())) {
        const position = Number(selector.trim())
        if (position >= current.length) {
          return '选择器命中 0 个：' + file + ' 的 ' + consumed + '[' + selector + ']'
        }
        current = current[position]
        consumed = consumed + '[' + selector + ']'
        continue
      }
      const eq = selector.indexOf('=')
      if (eq === -1) return '配置选择器无法解析：' + file + ' 的 ' + consumed + '[' + selector + ']'
      const filterKey = selector.slice(0, eq).trim()
      const filterValue = selector.slice(eq + 1).trim()
      const hits = current.filter(
        (item) => item !== null && typeof item === 'object' && String(item[filterKey]) === filterValue,
      )
      if (hits.length !== 1) {
        return '选择器命中 ' + hits.length + ' 个：' + file + ' 的 ' + consumed + '[' + selector + ']'
      }
      current = hits[0]
      consumed = consumed + '[' + selector + ']'
    }
  }
  return null
}

/** 单个锚点的存活判定：返回失败说明列表（空 = 活）。 */
function validateAnchor(ctx, deps, raw) {
  const locatedByParse = parseAnchor(raw)
  if (locatedByParse.error) return [locatedByParse.error]
  const located = resolveExact(ctx.root, locatedByParse.path)
  if (!located.ok) {
    if (located.kind === 'case') return ['路径大小写不符：' + locatedByParse.path + ' 实际是 ' + located.actual]
    return ['路径不存在：' + locatedByParse.path]
  }
  if (!located.isFile) return ['路径不是文件：' + locatedByParse.path]
  const symbol = locatedByParse.symbol
  if (symbol === '') return []
  const text = ctx.readRel(locatedByParse.path)
  if (text === null) return ['读不到文件：' + locatedByParse.path]
  if (CODE_EXTENSIONS.has(locatedByParse.extension)) {
    const names = collectCodeNames(deps.typescript, locatedByParse.extension, text, locatedByParse.path)
    if (!names.has(symbol)) return ['符号不存在：' + locatedByParse.path + ' 顶层声明里没有 ' + symbol]
    return []
  }
  if (locatedByParse.extension === 'sh') {
    const names = collectShellFunctions(text)
    if (!names.has(symbol)) return ['符号不存在：' + locatedByParse.path + ' 里没有函数 ' + symbol]
    return []
  }
  if (CONFIG_EXTENSIONS.has(locatedByParse.extension)) {
    let value
    try {
      value = locatedByParse.extension === 'json' ? JSON.parse(text) : deps.yaml.parse(text)
    } catch (error) {
      return ['锚点目标解析失败：' + locatedByParse.path + '（' + messageOf(error) + '）']
    }
    let segments
    try {
      segments = parseKeyPath(symbol)
    } catch (error) {
      return ['配置键路径无法解析：' + locatedByParse.path + '#' + symbol + '（' + messageOf(error) + '）']
    }
    const failure = walkConfig(value, segments, locatedByParse.path)
    return failure === null ? [] : [failure]
  }
  if (locatedByParse.extension === 'md') {
    const found = headingsOf(text).some(
      (heading) => heading.title === symbol || stripHeadingNumber(heading.title) === symbol,
    )
    if (!found) return ['小节标题不存在：' + locatedByParse.path + ' 里没有标题「' + symbol + '」']
    return []
  }
  return ['扩展名不支持：' + locatedByParse.path]
}

function splitCells(line) {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim())
}

/** 索引页的表格数据行（跳过表头与分隔行）。 */
function tableDataRows(text) {
  const { lines, fenced } = lineStates(text)
  const isTableLine = (value) => /^\s*\|/.test(value)
  const isSeparator = (value) =>
    isTableLine(value) &&
    value
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell))
  const rows = []
  for (let index = 0; index < lines.length; index += 1) {
    if (fenced[index]) continue
    const line = lines[index]
    if (!isTableLine(line)) continue
    if (isSeparator(line)) continue
    const next = index + 1 < lines.length && !fenced[index + 1] ? lines[index + 1] : ''
    if (isSeparator(next)) continue
    rows.push({ line: index + 1, cells: splitCells(line) })
  }
  return rows
}

/** 索引里算「页面表」的五个二级节（§7.3 检查 3 只查页面表的数据行）。 */
const INDEX_PAGE_SECTIONS = ['概念', '模块', '运维', '陷阱', '决策']

/** 只取五个页面表节里的数据行；别节的表格不算页面表，不参与列数 / 主锚点判定。 */
function indexPageTableRows(text) {
  const headings = headingsOf(text)
  const spans = []
  headings.forEach((heading, index) => {
    if (heading.level !== 2) return
    let endLine = Infinity
    for (const next of headings.slice(index + 1)) {
      if (next.level <= 2) {
        endLine = next.line
        break
      }
    }
    spans.push({ title: stripHeadingNumber(heading.title), line: heading.line, endLine })
  })
  const tables = spans.filter((span) => INDEX_PAGE_SECTIONS.includes(span.title))
  return tableDataRows(text).filter((row) => tables.some((span) => row.line > span.line && row.line < span.endLine))
}

/** 页面里的 Markdown 链接（跳过围栏代码块与行内代码）。 */
function extractLinks(text) {
  const { lines, fenced } = lineStates(text)
  const links = []
  lines.forEach((line, index) => {
    if (fenced[index]) return
    const stripped = line.replace(/`[^`]*`/g, '')
    const pattern = /\[[^\]]*\]\(([^)]*)\)/g
    let match
    while ((match = pattern.exec(stripped)) !== null) {
      let target = match[1].trim()
      if (target.startsWith('<') && target.includes('>')) target = target.slice(1, target.indexOf('>'))
      const space = target.search(/\s/)
      if (space !== -1) target = target.slice(0, space)
      if (target === '') continue
      links.push({ target, line: index + 1 })
    }
  })
  return links
}

const isExternalTarget = (target) => /^[a-z][a-z0-9+.-]*:/i.test(target)

/** 检查 3 · 锚点存活。 */
function checkAnchors(ctx, deps, pages) {
  for (const page of pages) {
    const text = ctx.readRel(page)
    if (text === null) continue
    if (page === INDEX_PAGE) {
      for (const row of indexPageTableRows(text)) {
        if (row.cells.length < 3) {
          ctx.addFailure(3, '锚点', page, row.line, '索引页面表列数少于 3（页面 / 一句话 / 主锚点）')
          continue
        }
        const raw = firstInlineCode(row.cells[2])
        if (raw === null) {
          ctx.addFailure(3, '锚点', page, row.line, '主锚点：第三列没有行内代码锚点')
          continue
        }
        for (const failure of validateAnchor(ctx, deps, raw)) {
          ctx.addFailure(3, '锚点', page, row.line, '主锚点：' + failure)
        }
      }
      continue
    }
    const sections = anchorSections(text)
    if (sections.length === 0) {
      ctx.addFailure(3, '锚点', page, null, '缺少「## 锚点」段')
      continue
    }
    for (const extra of sections.slice(1)) {
      ctx.addFailure(3, '锚点', page, extra.line, '出现多个「## 锚点」段（只能有一个）')
    }
    const items = anchorItems(text, sections[0])
    if (items.length === 0) {
      ctx.addFailure(3, '锚点', page, sections[0].line, '锚点段没有条目：每条写成「- 路径#符号 — 说明」')
      continue
    }
    items.forEach((item, order) => {
      const raw = firstInlineCode(item.text)
      if (raw === null) {
        ctx.addFailure(3, '锚点', page, item.line, '锚点段第 ' + (order + 1) + ' 条：条目里没有行内代码锚点')
        return
      }
      for (const failure of validateAnchor(ctx, deps, raw)) {
        ctx.addFailure(3, '锚点', page, item.line, '锚点段第 ' + (order + 1) + ' 条：' + failure)
      }
    })
  }
}

/** 检查 4 · 索引与链接一致。 */
function checkIndexAndLinks(ctx, pages) {
  const indexText = pages.includes(INDEX_PAGE) ? ctx.readRel(INDEX_PAGE) : null
  const linkedPages = new Set()
  if (indexText !== null) {
    for (const link of extractLinks(indexText)) {
      const target = link.target
      if (target.startsWith('#') || isExternalTarget(target)) continue
      if (target.includes('#')) {
        ctx.addFailure(4, '索引', INDEX_PAGE, link.line, '索引链接带 # 片段：' + target)
        continue
      }
      if (!target.endsWith('.md')) {
        ctx.addFailure(4, '索引', INDEX_PAGE, link.line, '索引链接目标不是 .md：' + target)
        continue
      }
      const resolved = path.posix.normalize('wiki/' + target)
      if (resolved.startsWith('..') || !resolved.startsWith('wiki/')) {
        ctx.addFailure(4, '索引', INDEX_PAGE, link.line, '索引链接指向 wiki/ 之外：' + target)
        continue
      }
      linkedPages.add(resolved)
      const located = resolveExact(ctx.root, resolved)
      if (!located.ok) {
        const detail = located.kind === 'case' ? '（大小写不符：实际为 ' + located.actual + '）' : ''
        ctx.addFailure(4, '索引', INDEX_PAGE, link.line, '链接 ' + target + ' 指向的页不存在' + detail)
      }
    }
  }
  for (const page of pages) {
    if (page === INDEX_PAGE) continue
    if (!linkedPages.has(page)) {
      ctx.addFailure(4, '索引', page, null, '孤儿页：wiki/index.md 里没有指向它的链接')
    }
  }
  if (indexText !== null) {
    for (const row of indexPageTableRows(indexText)) {
      if (row.cells.length < 3) continue
      const rowText = row.cells[0] + ' ' + row.cells[1] + ' ' + row.cells[2]
      const rowLinks = extractLinks(rowText).filter(
        (link) => !isExternalTarget(link.target) && !link.target.startsWith('#'),
      )
      if (rowLinks.length === 0) continue
      const target = rowLinks[0].target.split('#')[0]
      if (!target.endsWith('.md')) continue
      const resolved = path.posix.normalize('wiki/' + target)
      if (resolved.startsWith('..') || !resolved.startsWith('wiki/')) continue
      const targetText = ctx.readRel(resolved)
      if (targetText === null) continue
      const raw = firstInlineCode(row.cells[2])
      if (raw === null) continue
      const sections = anchorSections(targetText)
      if (sections.length === 0) continue
      // 精确比对：只认该页锚点段条目里的行内代码原文（子串包含不算，scripts 不能冒充 scripts.compat）。
      const claimed = anchorItems(targetText, sections[0])
        .map((item) => firstInlineCode(item.text))
        .filter((code) => code !== null)
      if (!claimed.includes(raw.trim())) {
        ctx.addFailure(
          4,
          '索引',
          INDEX_PAGE,
          row.line,
          '主锚点不在该页锚点段里：' + resolved + ' 的「## 锚点」段里没有 ' + raw.trim(),
        )
      }
    }
  }
  for (const page of pages) {
    if (page === INDEX_PAGE) continue
    const text = ctx.readRel(page)
    if (text === null) continue
    const baseDir = path.posix.dirname(page)
    for (const link of extractLinks(text)) {
      const target = link.target
      if (target.startsWith('#') || isExternalTarget(target)) continue
      const targetPath = target.split('#')[0]
      if (targetPath === '') continue
      const resolved = path.posix.normalize(baseDir + '/' + targetPath)
      if (resolved.startsWith('..')) {
        ctx.addFailure(4, '索引', page, link.line, '链接目标在仓库之外：' + target)
        continue
      }
      const located = resolveExact(ctx.root, resolved)
      if (!located.ok) {
        const detail = located.kind === 'case' ? '（大小写不符：实际为 ' + located.actual + '）' : ''
        ctx.addFailure(4, '索引', page, link.line, '链接 ' + target + ' 目标不存在' + detail)
      }
    }
  }
}

function sortFailures(failures) {
  const keyed = failures.map((failure) => ({ ...failure }))
  keyed.sort((left, right) => {
    if (left.check !== right.check) return left.check - right.check
    if (left.path !== right.path) return left.path < right.path ? -1 : 1
    return (left.line ?? 0) - (right.line ?? 0)
  })
  return keyed
}

function formatFailure(failure) {
  const location = failure.line === null ? failure.path : failure.path + ':' + failure.line
  return 'FAIL [' + failure.check + '/' + failure.kind + '] ' + location + ' ' + failure.message
}

async function main(argv) {
  try {
    parseArgs(argv)
    const root = resolveRepoRoot()
    const deps = await loadDependencies()
    const ctx = createContext(root)
    const hasWiki = checkDirectories(ctx)
    let pages = []
    if (hasWiki) {
      try {
        pages = listPages(path.join(root, 'wiki'))
      } catch (error) {
        // 枚举失败按结构失败（检查 2）记一条，不让它冒成退出码 2。
        ctx.addFailure(2, '标题', 'wiki', null, '读不到 wiki 目录，无法枚举页面：' + messageOf(error))
        pages = []
      }
      checkHeadings(ctx, pages)
      checkAnchors(ctx, deps, pages)
      checkIndexAndLinks(ctx, pages)
    }
    const seen = new Set()
    const failures = sortFailures(ctx.failures).filter((failure) => {
      const line = formatFailure(failure)
      if (seen.has(line)) return false
      seen.add(line)
      return true
    })
    if (failures.length === 0) {
      console.log(PASS_LINE)
      return 0
    }
    for (const failure of failures) console.log(formatFailure(failure))
    // 结果行口径：通过项数 = 执行过的检查项数 − 有失败记录的项数（全过时那一行走 PASS_LINE，不在这里）。
    // 方案 §7.4 的示例行把「4 项检查通过」与「共 7 处失败」写在一起，示例与描述矛盾；本脚本取
    // 「4 项里通过的项数」这一口径，wiki/ 缺失时只算检查 1 执行过（totalChecks = 1）。
    const failedChecks = new Set(failures.map((failure) => failure.check))
    const totalChecks = hasWiki ? 4 : 1
    console.log('结果：' + (totalChecks - failedChecks.size) + ' 项检查通过 / 共 ' + failures.length + ' 处失败')
    return 1
  } catch (error) {
    console.error('[lint-wiki] ' + messageOf(error))
    return 2
  }
}

process.exitCode = await main(process.argv.slice(2))
