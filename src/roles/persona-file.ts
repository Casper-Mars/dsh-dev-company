/**
 * 人设 Markdown 读取：源码态与编译态路径语义一致（build 时 copy-assets 把 `.md` 搬到 dist-server）。
 * 统一转 LF 并去掉尾部空行，导出为模块级 TS 常量。
 */
import { readFileSync } from 'node:fs'

/** 读一份人设文件（`url` 指向 `.md`）→ 规范化文本。 */
export function readPersonaFile(url: URL): string {
  return readFileSync(url, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '')
}
