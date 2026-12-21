/**
 * 探针清单与包内真源一致（防探针过期导致假绿）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  EXPECTED_ASSET_PLUGINS,
  EXPECTED_DEFAULT_PRESET,
  EXPECTED_PRESETS,
  EXPECTED_SKILLS,
} from '../scripts/compat-probe.mjs'
import { EXPECTED_SKILLS as VERIFY_SKILLS } from '../scripts/verify-install.mjs'

const PATCH_FILE = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))

describe('compat-probe 清单一致性', () => {
  it('Skill 清单与 verify-install 一致（48 角色 + 1 共享 = 49 项）', () => {
    expect(EXPECTED_SKILLS).toEqual(VERIFY_SKILLS)
    expect(EXPECTED_SKILLS).toHaveLength(49)
  })

  it('7 个 preset 与 cordis.patch.yml 及默认值一致', () => {
    const parsed = parse(readFileSync(PATCH_FILE, 'utf8')) as Array<{ insert?: Array<{ id?: string }> }>
    const inserted = parsed.flatMap((entry) => entry.insert ?? [])
    const ids = inserted.filter((item) => item.id?.startsWith('preset-')).map((item) => item.id!.slice('preset-'.length))
    expect(ids).toEqual(EXPECTED_PRESETS)
    expect(EXPECTED_DEFAULT_PRESET).toBe('cto')
    expect(Object.keys(EXPECTED_ASSET_PLUGINS)).toEqual(EXPECTED_PRESETS)
  })
})
