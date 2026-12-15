/**
 * `scripts/verify-install.mjs` 的契约测试。
 */
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  EXPECTED_ASSETS,
  EXPECTED_CHECK_COUNT,
  EXPECTED_FILES,
  EXPECTED_REFERENCES,
  EXPECTED_SKILLS,
  ROLE_SKILLS,
  exitCode,
  verifyInstall,
} from '../scripts/verify-install.mjs'

const SKILLS_ROOT = fileURLToPath(new URL('../skills', import.meta.url))

describe('verify-install', () => {
  it('清单计数：49 个 Skill + 13 assets + 18 references = 80 项', () => {
    expect(EXPECTED_SKILLS).toHaveLength(49)
    expect(EXPECTED_ASSETS).toHaveLength(13)
    expect(EXPECTED_REFERENCES).toHaveLength(18)
    expect(EXPECTED_FILES).toHaveLength(31)
    expect(EXPECTED_CHECK_COUNT).toBe(80)
    expect(Object.values(ROLE_SKILLS).flat()).toHaveLength(49)
  })

  it('包内资产全部通过（80/80）', () => {
    const result = verifyInstall({ skillsRoot: SKILLS_ROOT })
    const failed = result.checks.filter((item: { ok: boolean }) => !item.ok)
    expect(failed).toEqual([])
    expect(result.passed).toBe(80)
    expect(result.failed).toBe(0)
    expect(exitCode(result)).toBe(0)
  })
})
