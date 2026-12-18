# Python 技术栈 · 编码实践

`python` 栈 skill 的按需细则，动手写代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 类型与结构

- 新代码带类型标注：函数签名全标，局部变量可省；
- `Any` 必须写注释说明理由；拿不准就用 `object` + 运行时校验，或用 `Protocol` 描述行为；
- 结构化数据用 `dataclass` / `TypedDict` / `NamedTuple`，不用裸 dict 到处传；
- 包用 src layout（`src/<pkg>/`），配置集中在 `pyproject.toml`，不散落 setup.cfg / setup.py；
- `__all__` 声明公开面；内部模块以 `_` 起头或放子包。

## 异常与错误链

- 抛具体异常类型（包内定义异常基类），不抛裸 `Exception`；
- 重抛写 `raise NewError(...) from err` 保留链；`except Exception` 只在边界收口并记日志；
- 不吞异常：`except ...: pass` 后面必须有注释与理由；
- 错误信息写清哪个值不对、期望什么；
- 不用异常做正常控制流。

## 可变默认值与副作用

- 参数默认值不写 `[]` / `{}` / `set()`，用 `None` 再在函数里初始化；
- 闭包里用循环变量要显式固定（`functools.partial` 或默认参数）；
- 与 `None` / 哨兵比较用 `is`，不用 `==`；
- 模块导入时不做 I/O、网络与打印。

## 异步

- 事件循环里不调阻塞 API（用 `asyncio.to_thread` / `run_in_executor`）；
- 并发子任务用 `asyncio.TaskGroup`，外部调用加 `asyncio.timeout`；
- 不在 async 函数里混用同步客户端：要改就改整条调用链；
- 取消要接住：`CancelledError` 不该被宽泛的 `except` 吃掉。

## 资源

- 文件、连接、会话用 `with`，不依赖析构；
- 读写文本显式写 `encoding="utf-8"`；
- 子进程用 `subprocess.run([...], check=True)`，不 `shell=True` 拼字符串；
- 大文件用流式读，不一次 `read()`。

## 配置与日志

- 配置在一处读（环境变量 / `pydantic-settings`），入口校验一次；
- 日志配置在入口做，库代码不调 `basicConfig`，不打 print；
- 密钥只从环境读，不进日志与异常消息。

## 测试与工具

- `tmp_path` 代替固定目录，`monkeypatch` 代替手改全局；
- 参数化用 `@pytest.mark.parametrize`；一个用例一个意图；
- 不等时间：注入时钟或用 `freeze_time`，不 `time.sleep`；
- 依赖用锁文件管理（`uv add` / `uv sync`），不手动改锁；
- lint / 类型检查用仓库既有配置（ruff / mypy）；`# noqa` 必须带原因。

## 反模式（见一条改一条）

- 裸 `except:` 或 `except Exception: pass`；
- 用 `assert` 做输入校验（`-O` 会被优化掉）；
- 用可变对象当默认参数；
- 在 `__init__.py` 里做重活；
- 用 `os.system` / `shell=True` 拼命令；
- 用全局状态传配置（显式参数或注入）。
