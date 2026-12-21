# 模块：本地文件存储与文件处理器（files）
这页回答：文件本体存哪里、路径怎么归一与越界怎么拒、files.list / read / upload 与 workitem 元数据怎么配合、已知边界在哪

## 回答什么

- `filesDir` 默认是什么、布局长什么样、为什么没有版本链
- 路径归一为什么只有一处实现，规则是什么；报错文案与文本 helper 从哪来
- 越界为什么在「访问时」判而不是在「建工单时」判
- `files.list` / `files.read` / `files.upload` 各自吃什么、回什么，跟 `{ id, title, kind, path }` 怎么对上
- 错误码怎么分（哪些算 `invalid_argument`、哪些才是 `io_error`）、已知边界与遗留

## 结论

- **布局 = `<filesDir>/<workitem_id>/<归一后的相对路径>`，无版本链**：方案第一节与「已确认」写明文件本体存本地、无对象存储、无版本链，返工直接覆盖同名文件。`filesDir` 是文件根目录，缺省 `<cwd>/.dev-company/files`（工作区根由接线卡传入，配置注入是 `createLocalFileService({ filesDir })` 的构造参数，配置接线归 dev09）；每个工单在它下面占 `<workitem_id>/` 子目录。同名覆盖走「同目录临时文件 + rename」：原子替换、不留版本、不跟随目标符号链接；覆盖后旧内容不可读。
- **名单点归一只有 `normalizeFilePath` 一处**：Unicode NFC（非 ASCII 的分解 / 合成写法归一）+ `\` → `/`（Windows 分隔符按同一规则拆段）+ 折叠 `.` 与空段；拒绝 `..` 段、绝对路径（`/` 开头或盘符）、以 `/` 结尾、控制字符、空路径。`workitem_id` 当目录名时复用同一个函数并要求单级段（不能含 `/`）。**报错文案与文本 helper 也不另抄**：`describeValue` 用 `src/domain/error-text.ts`，`requireText` / `optionalText` 用 `src/domain/validation.ts`（传 `{ trim: true, invalid }` / `{ invalid }`，`invalid` 返回 `FileError`，照 `product-project.ts`）——别在 files 模块再写第二份（`tests/files-tools.spec.ts` 静态断言整个 `src/` 各只有一处定义，NFC / 分隔符归一同样单点断言在 `tests/files-service.spec.ts`）。
- **越界判在访问时**：workitem 的 `inputs` / `outputs` 元数据只校验 `path` 非空（见 `src/domain/validation.ts`），所以元数据里的 `path` 是不可信输入——`files.read` / `files.list` 每次用之前都过 `normalizeFilePath`，读文件前再比对 resolve 前缀与 realpath：`..`、绝对路径、符号链接指到根外一律 `invalid_path`，不读、不写、不建目录。写路径在归一与校验全过之后才 `mkdir`。
- **三个处理器与元数据配合（`src/tools/files-tools.ts`）**：
  - `files.list({ workitem_id })` → 按工单的 inputs + outputs 元数据列文件（先 inputs 后 outputs，同 id 只留第一条），`path` 归一后回包，`size` 取盘上实际字节数（不在盘上给 `null`）；工单没有文件时返回 `[]` 不报错。**坏条目降级**：某条元数据 `path` 越界 / 非法、或盘上那条符号链接越界时，该条不拖垮整份 list，原样回显元数据里的 `path`、`size: null` 并带 `error` 原因；真正的 `io_error` 仍照抛。
  - `files.read({ workitem_id, id })` → 按文件 id 在元数据里找到 `path` 再读，回包是元数据 + 归一后的 `path` + `size` + `content_base64`。签名按方案 §1 / §4.8 的 **Leader 追认（2026-12-20，非人工拍板）**：文件 id 只在 inputs / outputs 元数据里，不带 `workitem_id` 就定位不到 `<filesDir>/<workitem_id>/` 目录。
  - `files.upload({ workitem_id, path, content_base64, id?, title?, kind? })` → 落盘并回一条 `{ id, title, kind, path, size }`（`WorkitemFile` 形状 + `size`），调用方把它放进 inputs / outputs 交给 workitem 工具（`validateFiles` 只取四个字段）；缺省 `id = f_<uuid>`、`title = 归一后路径的文件名`、`kind = 小写扩展名`（无扩展名或 `.env` 这类隐藏文件用 `file`）。内容一律 base64（二进制安全），严格校验字母表与补位，空串表示空文件；上传前工单必须已存在（不存在给 `not_found`，不建孤儿目录）。**文件 id 在工单内唯一**：上传的 `id` 若已在该工单 inputs / outputs 元数据里，报 `conflict`（`field: id`）且不落盘——覆盖同名文件用新 id 再更新元数据，不要复用旧 id。
  - 方法名就是方案 §4.8 的数据通道方法名（对象键是 `'files.list'` / `'files.read'` / `'files.upload'`）；通道接线（Host Typert Remote 服务 + 生成产物，见 `modules/web-client`）与 `dsh.client` 归 dev08 / dev09，本模块不改库、不动 patch。
- **错误模型（`FileError`）**：`code` = `invalid_argument`（入参 / base64 / 空串 / 控制字符 / 目标为目录 / 路径某段是已存在文件：`ENOTDIR` / `EEXIST` / `EISDIR`）/ `invalid_path`（`..`、绝对路径、结尾斜杠、workitem_id 含分隔符、符号链接越界）/ `not_found`（工单不存在、id 不在元数据、文件不在盘上）/ `conflict`（上传 id 在工单元数据里重复）/ `io_error`（**只留给真正的磁盘 IO 失败**）；`field` 指到入参（含 `inputs[0].path` / `outputs[1].path` 这种下标路径），`message` 带字段名与收到的值，原始 fs 错误放 `cause`。程序按 code / field 分支，调用方靠 message 自纠。
- **磁盘枚举跳过无法归一的文件名**：`LocalFileService.list` 递归扫目录时逐段按系统分隔符累加相对路径，单段名归一后与原名不一致（NFD 非 ASCII、反斜杠、控制字符等）就跳过该条（目录连同子树），不拖垮整份 list；符号链接一律跳过。这与 `files.list`（以元数据为准）不同：后者读的是 inputs / outputs。
- **已知边界（写清取舍，别当 bug 修）**：
  - **没有文件大小 / 类型上限**：方案没规定，本卡不做；`files.read` 回包是 base64（体积约为原文 1.33 倍），超大文件会占内存；上限实现与拒绝策略归 dev08 / dev09 接线卡。
  - **TOCTOU 窗口**：`realpath` 校验与随后的 `readFile` / `rename` 之间文件系统可能被外部进程改动（换符号链接 / 换目录）；本地单写者假设下接受，**威胁模型由接线卡确认**，需要更强隔离时在接线层加锁或改用目录句柄。
  - **`files.list` 以元数据为准**：不核对磁盘孤儿文件（盘上有、元数据没登记的只在 `createLocalFileService().list` 里能看到），也不自动清理。
- **本卡不做的**：不写 workitem 元数据（列表替换仍走 `workitem_update` / `workitem_submit`）、不建版本 / 历史、不做对象存储、不校验文件内容；`FileError` 的 not_found 文案与 workitem 的 `notFound` 各写一份属于已登记遗留（错误类型与任务边界不同，归宿 dev09 接线统一错误映射时再决定是否抽公共工厂）。
- **事实源**在 `src/files/file-service.ts`、`src/tools/files-tools.ts` 与 `tests/files-*.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` 第一节（含 `files.read` 签名的 Leader 追认）与 §4.8。

## 锚点

- `src/files/file-service.ts#normalizeFilePath` — 文件名单点归一（NFC + 分隔符统一 + 折叠 `.` 与空段 + 拒绝 `..` / 绝对路径）
- `src/files/file-service.ts#normalizeWorkitemId` — 工单目录名复用同一归一，只允许单级段
- `src/files/file-service.ts#createLocalFileService` — 本地文件服务构造（`filesDir` 默认 / 可配置、落盘 / 读取 / 列目录）
- `src/files/file-service.ts#FileError` — 文件服务错误模型（code / field / message / cause，含 path 冲突归 invalid_argument）
- `src/files/file-service.ts#ioError` — fs 错误分类：`ENOTDIR` / `EEXIST` / `EISDIR` → invalid_argument，其余 io_error
- `src/files/file-service.ts#canonicalSegment` — 磁盘枚举单段名归一校验，无法归一的条目跳过
- `src/tools/files-tools.ts#createFilesTools` — `files.list` / `files.read` / `files.upload` 三个处理器
- `src/tools/files-tools.ts#FilesTools` — 处理器签名（按方案 §4.8 的数据通道方法名）
- `src/domain/workitem.ts#WorkitemFile` — inputs / outputs 元数据形状 `{ id, title, kind, path }`
- `src/domain/error-text.ts#describeValue` — 错误回显文案唯一实现，files / validation / product-project 共用
- `src/domain/validation.ts#requireText` — 必填文本 helper 唯一实现（files / product-project 传 invalid 换错误类型）
- `src/domain/validation.ts#optionalText` — 可选文本 helper 唯一实现
- `docs/tech-design-workitem-v1.6.md#一、WorkItem` — 方案第一节：文件本体存本地、`filesDir` 默认、`files.read({ workitem_id, id })` 的 Leader 追认
- `docs/tech-design-workitem-v1.6.md#组件与数据（示意）` — 方案 §4.8：`files.list / read / upload` 数据通道方法
- `tests/files-service.spec.ts` — 文件级：归一单点、越界拒绝、覆盖不产生版本、filesDir 默认与可配置、路径冲突归 invalid_argument、磁盘枚举跳过坏名
- `tests/files-tools.spec.ts` — 文件级：三处理器与 metadata 配合、空集、覆盖语义、越界、坏条目降级、id 冲突、共享 helper 单点定义
