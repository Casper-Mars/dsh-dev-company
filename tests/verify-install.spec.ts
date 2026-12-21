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
  it('清单计数：49 个 Skill（48 角色 + 1 共享）+ 13 assets + 32 references = 94 项', () => {
    expect(EXPECTED_SKILLS).toHaveLength(49)
    expect(EXPECTED_ASSETS).toHaveLength(13)
    expect(EXPECTED_REFERENCES).toHaveLength(32)
    expect(EXPECTED_FILES).toHaveLength(45)
    expect(EXPECTED_CHECK_COUNT).toBe(94)
    expect(Object.values(ROLE_SKILLS).flat()).toHaveLength(48)
  })

  it('包内资产全部通过（94/94）', () => {
    const result = verifyInstall({ skillsRoot: SKILLS_ROOT })
    const failed = result.checks.filter((item: { ok: boolean }) => !item.ok)
    expect(failed).toEqual([])
    expect(result.passed).toBe(94)
    expect(result.failed).toBe(0)
    expect(exitCode(result)).toBe(0)
  })
})
