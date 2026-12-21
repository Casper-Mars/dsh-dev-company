/**
 * 随包资源的引用完整性（补 `pnpm verify:install` 的覆盖空白）。
 *
 * verify:install 只核对一张手写清单（49 份 SKILL.md + 45 个文件），其余 70 多份 assets /
 * references 删了也不会红。这里从正文反推：SKILL.md 里点到的 `assets/x.md` 与
 * `references/x.md` 必须存在；反过来目录里的辅助 md 也必须被正文点到（防孤立文件）。
 *
 * 防空转：先证扫描面非空（Skill 数、引用数、辅助文件数），再断言结论。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../skills', import.meta.url))
const AUX_EXT = '.md'

interface SkillDir {
  id: string
  dir: string
}

function skillDirs(): SkillDir[] {
  const out: SkillDir[] = []
  for (const role of readdirSync(ROOT)) {
    for (const name of readdirSync(path.join(ROOT, role))) {
      const dir = path.join(ROOT, role, name)
      if (!existsSync(path.join(dir, 'SKILL.md'))) continue
      out.push({ id: role + '/' + name, dir })
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1))
}

function referencesOf(dir: string): Set<string> {
  const text = readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:assets|references)\/[\w.-]+\.md/g)) found.add(match[0])
  return found
}

function auxFilesOf(dir: string): string[] {
  const out: string[] = []
  for (const sub of ['assets', 'references']) {
    const abs = path.join(dir, sub)
    if (!existsSync(abs)) continue
    for (const entry of readdirSync(abs)) {
      if (entry.endsWith(AUX_EXT)) out.push(sub + '/' + entry)
    }
  }
  return out.sort()
}

describe('随包资源的引用完整性', () => {
  it('扫描面非空：49 条 Skill、有引用、有辅助文件', () => {
    const dirs = skillDirs()
    expect(dirs.length).toBe(49)
    const refs = dirs.reduce((sum, d) => sum + referencesOf(d.dir).size, 0)
    const aux = dirs.reduce((sum, d) => sum + auxFilesOf(d.dir).length, 0)
    expect(refs, '一条引用都没扫到，正则会静默失效').toBeGreaterThan(50)
    expect(aux, '一个辅助文件都没扫到，目录口径可能写错了').toBeGreaterThan(50)
  })

  it('正文点到的 assets / references 都存在（断链即红）', () => {
    const broken: string[] = [];
    for (const d of skillDirs()) {
      for (const ref of referencesOf(d.dir)) {
        if (!existsSync(path.join(d.dir, ref))) broken.push([d.id, ref].join(' :: '))
      }
    }
    expect(broken, 'SKILL.md 引用的文件不存在：' + broken.join(' | ')).toEqual([])
  })

  it('目录里的辅助 md 都被正文点到（不留孤立文件）', () => {
    const orphan: string[] = [];
    for (const d of skillDirs()) {
      const refs = referencesOf(d.dir);
      for (const file of auxFilesOf(d.dir)) {
        if (!refs.has(file)) orphan.push([d.id, file].join(' :: '))
      }
    }
    expect(orphan, '辅助文件没有任何 SKILL.md 引用它：' + orphan.join(' | ')).toEqual([])
  })
})
