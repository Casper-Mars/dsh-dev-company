# 模块：本地文件存储与文件处理器（files）
这页回答：文件本体存哪里、路径怎么归一与越界怎么拒、files.list / read / upload 与 workitem 元数据怎么配合

## 回答什么

- `filesDir` 默认是什么、布局长什么样、为什么没有版本链
- 路径归一为什么只有一处实现，规则是什么
- 越界为什么在「访问时」判而不是在「建工单时」判
- `files.list` / `files.read` / `files.upload` 各自吃什么、回什么，跟 `{ id, title, kind, path }` 怎么对上
- 错误模型与遗漏的边界

## 结论

- **布局 = `<filesDir>/<workitem_id>/<归一后的相对路径>`，无版本链**：方案第一节与「已确认」写明文件本体存本地、无对象存储、无版本链，返工直接覆盖同名文件。`filesDir` 是文件根目录，缺省 `<cwd>/.dev-company/files`（工作区根由接线卡传入，配置注入是 `createLocalFileService({ filesDir })` 的构造参数，配置接线归 dev09）；每个工单在它下面占 `<workitem_id>/` 子目录。同名覆盖走「同目录临时文件 + rename」：原子替换、不留版本、不跟随目标符号链接；覆盖后旧内容不可读。
- **名单点归一只有 `normalizeFilePath` 一处**：Unicode NFC（非 ASCII 的分解 / 合成写法归一）+ `\\` → `/`（Windows 分隔符按同一规则拆段）+ 折叠 `.` 与空段；拒绝 `..` 段、绝对路径（`/` 开头或盘符）、以 `/` 结尾、控制字符、空路径。`workitem_id` 当目录名时复用同一个函数并要求单级段（不能含 `/`），别在别处另写一遍 NFC / 分隔符转换（`tests/files-service.spec.ts` 静态断言整个 `src/` 只有这一处实现）。
- **越界判在访问时**：workitem 的 `inputs` / `outputs` 元数据只校验 `path` 非空（见 `src/domain/validation.ts`），所以元数据里的 `path` 是不可信输入——`files.read` / `files.list` 每次用之前都过 `normalizeFilePath`，读文件前再比对 resolve 前缀与 realpath：`..`、绝对路径、符号链接指到根外一律 `invalid_path`，不读、不写、不建目录。写路径在归一与校验全过之后才 `mkdir`。
- **三个处理器与元数据配合（`src/tools/files-tools.ts`）**：
  - `files.list({ workitem_id })` → 按工单的 inputs + outputs 元数据列文件（先 inputs 后 outputs，同 id 只留第一条），`path` 归一后回包，`size` 取盘上实际字节数（不在盘上给 `null`）；工单没有文件时返回 `[]` 不报错。
  - `files.read({ workitem_id, id })` → 按文件 id 在元数据里找到 `path` 再读（方案 §4.8 写 `files.read(id)`，这里多带 `workitem_id` 用来定位工单目录与做越界边界）；回包是元数据 + 归一后的 `path` + `size` + `content_base64`。
  - `files.upload({ workitem_id, path, content_base64, id?, title?, kind? })` → 落盘并回一条 `{ id, title, kind, path, size }`（`WorkitemFile` 形状 + `size`），调用方把它放进 inputs / outputs 交给 workitem 工具（`validateFiles` 只取四个字段）；缺省 `id = f_<uuid>`、`title = 归一后路径的文件名`、`kind = 小写扩展名`（无扩展名或 `.env` 这类隐藏文件用 `file`）。内容一律 base64（二进制安全），严格校验字母表与补位，空串表示空文件；上传前工单必须已存在（不存在给 `not_found`，不建孤儿目录）。
  - 方法名就是方案 §4.8 的 Remote 方法名（对象键是 `'files.list'` / `'files.read'` / `'files.upload'`）；真正的 Typert Remote 接线与 `dsh.client` 归 dev08 / dev09，本模块不改库、不动 patch。
- **错误模型（`FileError`）**：`code` = `invalid_argument`（入参 / base64 / 空串 / 控制字符 / 目标为目录）/ `invalid_path`（`..`、绝对路径、结尾斜杠、workitem_id 含分隔符、符号链接越界）/ `not_found`（工单不存在、id 不在元数据、文件不在盘上）/ `io_error`（磁盘操作失败）；`field` 指到入参（含 `inputs[0].path` / `outputs[1].path` 这种下标路径），`message` 带字段名与收到的值。程序按 code / field 分支，调用方靠 message 自纠。
- **本卡不做的**：不写 workitem 元数据（列表替换仍走 `workitem_update` / `workitem_submit`）、不建版本 / 历史、不做对象存储、不校验文件内容与大小上限（方案没规定）；`files.list` 与磁盘实际文件不双向对账（盘上有、元数据没登记的孤儿文件只在 `createLocalFileService().list` 里能看到）。
- **事实源**在 `src/files/file-service.ts`、`src/tools/files-tools.ts` 与 `tests/files-*.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` 第一节与 §4.8。

## 锚点

- `src/files/file-service.ts#normalizeFilePath` — 文件名单点归一（NFC + 分隔符统一 + 折叠 `.` 与空段 + 拒绝 `..` / 绝对路径）
- `src/files/file-service.ts#normalizeWorkitemId` — 工单目录名复用同一归一，只允许单级段
- `src/files/file-service.ts#createLocalFileService` — 本地文件服务构造（`filesDir` 默认 / 可配置、落盘 / 读取 / 列目录）
- `src/files/file-service.ts#FileError` — 文件服务错误模型（code / field / message）
- `src/tools/files-tools.ts#createFilesTools` — `files.list` / `files.read` / `files.upload` 三个处理器
- `src/tools/files-tools.ts#FilesTools` — 处理器签名（按方案 §4.8 的 Remote 方法名）
- `src/domain/workitem.ts#WorkitemFile` — inputs / outputs 元数据形状 `{ id, title, kind, path }`
- `docs/tech-design-workitem-v1.6.md#一、WorkItem` — 方案第一节：文件本体存本地、`filesDir` 默认、无版本链
- `docs/tech-design-workitem-v1.6.md#组件与数据（示意）` — 方案 §4.8：`files.list / read / upload` Remote 方法
- `tests/files-service.spec.ts` — 文件级：归一单点、越界拒绝、覆盖不产生版本、filesDir 默认与可配置
- `tests/files-tools.spec.ts` — 文件级：三处理器与 metadata 配合、空集、覆盖语义、越界与错误路径
