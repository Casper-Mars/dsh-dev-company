import fs from 'node:fs'
import path from 'node:path'
const root = '/workspace/repos/dsh-dev-company'
const targets = []
function walk(dir) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir + '/' + e.name
    if (e.isDirectory()) { walk(rel); continue }
    if (!/\.(md|ts)$/.test(e.name)) continue
    if (rel === 'wiki/pitfalls/platform-coupling.md') continue
    targets.push(rel)
  }
}
walk('skills'); walk('src/roles'); walk('wiki')
const RULES = [
  ['requirement / design 卡', '需求单 / 设计交付物'],
  ['requirement 卡', '需求单'],
  ['design 卡', '设计交付物'],
  ['需求卡', '需求单'],
  ['任务卡', '任务'],
  ['一张 dev 卡', '一个开发任务'],
  ['1 张 dev 卡', '1 个开发任务'],
  ['张 dev 卡', '个开发任务'],
  ['dev 卡', '开发任务'],
  ['一张卡最多 6 条行为项', '一个任务最多 6 条行为项'],
  ['一卡一屏或一卡一态组', '一个任务一屏或一态组'],
  ['响应式专项卡', '响应式专项任务'],
  ['最后一张卡', '最后一个任务'],
  ['卡片合并测试', '任务合并测试'],
  ['拆卡', '拆任务'],
  ['切卡', '切分任务'],
  ['派单卡', '派发单'],
  ['派单消息', '任务说明'],
  ['平台任务正文', '任务说明'],
  ['派单', '分派'],
  ['租约', '领取记录'],
  ['回合', '本轮'],
  ['工作项', '任务'],
]
let changed = 0
for (const rel of targets) {
  const file = path.join(root, rel)
  let text = fs.readFileSync(file, 'utf8')
  const before = text
  for (const [from, to] of RULES) text = text.split(from).join(to)
  if (text !== before) { fs.writeFileSync(file, text); changed++ }
}
console.log('files touched:', changed, '/', targets.length)
