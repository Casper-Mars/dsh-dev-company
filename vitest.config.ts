import { defineConfig } from 'vitest/config'

/**
 * Vitest 配置。
 *
 * `passWithNoTests: false`：用例集为空必须失败。否则 include 写错、测试文件被
 * 误删都会静默变绿，CI 失去意义。
 *
 * 客户端测试（`tests/client/*.tsx`，jsdom）与宿主侧测试共用这一个配置：
 * - `*.tsx` 用例靠 include 的第二 / 四条覆盖（缺了它们会被静默漏跑）；
 * - `esbuild.jsx` 固定成 classic 变换（`React.createElement`），与 `scripts/build-client.mjs`
 *   的客户端 bundle 同一套变换——两边都只 require `react`，不依赖 `react/jsx-runtime`；
 * - jsdom 环境由用例头部的 `// @vitest-environment jsdom` 逐文件声明，既有宿主侧用例仍是 node 环境。
 */
export default defineConfig({
  esbuild: {
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
  },
  test: {
    include: [
      'tests/**/*.spec.ts',
      'tests/**/*.test.ts',
      'tests/**/*.spec.tsx',
      'tests/**/*.test.tsx',
    ],
    passWithNoTests: false,
  },
})
