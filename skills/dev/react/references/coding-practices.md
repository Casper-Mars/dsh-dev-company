# React 技术栈 · 编码实践

`react` 栈 skill 的按需细则，动手写代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 组件与 props

- 一个组件一个职责；展示组件只吃 props，取数放在容器或查询层；
- props 用显式类型；布尔开关超过一个时收成 `variant` / `size` 这类联合类型；
- `children` 与插槽形态写清类型（`ReactNode` / render prop），不用 `any`；
- 组件名与文件名一致，导出面收窄（只导公开的组件与类型）。

## hooks 与状态

- 只放真正需要的 state：能算出来的用派生，能放 URL 的放 URL，服务端给的别在本地再存一份；
- 依赖数组写全；要 `useMemo` / `useCallback` 就得能说出为什么（先量再优化）；
- `useEffect` 只用来同步外部系统（订阅、DOM、网络），事件与渲染期计算不进 effect；
- 自定义 hook 以 `use` 开头、返回类型明确；副作用与清理成对出现；
- 状态就低不就高：只有多个兄弟要读时才往上提。

## 渲染

- 列表 key 用稳定 id，不用数组下标（静态列表除外）；
- 条件渲染早返回，避免嵌套三元；
- 受控与非受控不混用（有 `value` 无 `onChange` 会变只读）；
- render 里不写状态、不发起请求、不创建订阅。

## 数据流与副作用

- 全局状态保持最小；服务端数据交给查询库，缓存与失效不手写；
- 渲染期异常用错误边界兜住；异步错误在调用点处理并给出重试路径；
- 订阅的取消写在 `useEffect` 的返回函数里；
- 竞态要处理：后发的请求不许覆盖先发的状态（取消上次或比对请求序号）。

## 可访问性

- 用语义元素（`button` / `a` / `nav`），图标按钮必须有 `aria-label`；
- 表单控件与 `<label>` 关联，错误信息绑定 `aria-describedby`；
- 焦点管理：弹层打开把焦点移进去，关闭还给触发元素；不到处写 `outline: none`；
- 交互不能只靠 hover 或只靠鼠标。

## 测试

- 用 Testing Library 按用户可见的查询（`getByRole` / `getByLabelText`），不查实现细节与 class 名；
- 交互用 `userEvent`，不直接 `fireEvent`（除非确实要测底层）；
- 异步断言用 `findBy*`，`act` 警告当失败处理；
- 不测内部状态名与 `useMemo` 次数。

## 性能

- 先量再优化：Profiler 或 `performance.mark`，说得出是哪一刀生效的；
- `memo` 只在 props 稳定且确实重渲染时加；
- 路由级代码分割，不把首屏做大。

## 反模式（见一条改一条）

- 在 `render` 里取数或写状态；
- 用 `useEffect` 同步两份额外状态；
- `key={index}` 配可增删的列表；
- 把 `window` / `localStorage` 直接读在组件顶层（SSR 会炸）；
- 全局状态泛滥：一个表单写进 store；
- 用 `dangerouslySetInnerHTML` 渲染未净化的富文本。
