/**
 * uiux 人设正文在 `persona.md`（源码态与编译态由 copy-assets 保持同一相对路径）。
 */
import { readPersonaFile } from '../persona-file.js'

export const UIUX_PERSONA = readPersonaFile(new URL('./persona.md', import.meta.url))
