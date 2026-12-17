---
name: python
description: Python 技术栈（pyproject.toml / requirements.txt）：虚拟环境与锁文件、构建、ruff/mypy、pytest 命令、通过口径、失败判据与按栈评审要点。
---

# Python 技术栈

适用：仓库根有 `pyproject.toml` 或 `requirements.txt` 的库、CLI、服务。
同时命中其它栈信号时按各自的栈 skill 判定，只选一个主栈。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

| 信号 | 说明 |
|------|------|
| `pyproject.toml` | 现代项目配置（PEP 621）；看 `[project]`、`requires-python` 与 `[tool.*]` |
| `requirements.txt` | 旧式依赖清单 |
| `uv.lock` / `poetry.lock` / `Pipfile.lock` | 决定包管理器；也看本次 diff 是否改了锁文件 |
| `.python-version` | 版本约束（pyenv / uv） |
| `tox.ini` / `noxfile.py` | 多环境测试矩阵 |
| `tests/` + `conftest.py` | pytest 项目 |
| `mypy.ini` / `[tool.mypy]` | 已配类型检查 |
| `src/<pkg>/` / `<pkg>/` | 包布局，看 `__init__.py` 是否被当门面滥用 |

```bash
ls pyproject.toml requirements.txt uv.lock poetry.lock .python-version 2>/dev/null
python3 --version
python3 -c "import sys;print(sys.version)"
```

## 环境准备

按锁文件选包管理器，**不要混用**：

| 锁文件 | 安装命令 |
|--------|----------|
| `uv.lock` | `uv sync` |
| `poetry.lock` | `poetry install` |
| `Pipfile.lock` | `pipenv install --deploy` |
| 只有 `requirements.txt` | `python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt` |

```bash
uv sync                       # 推荐；会创建 .venv 并按锁文件安装
uv run python -V              # 在项目环境里执行，避免用错解释器
```

- 一律在虚拟环境内操作，不往系统 Python 装包；开发依赖（如 `requirements-dev.txt`）按仓库实际文件名装；
- 版本以 `.python-version` / `requires-python` 为准，不匹配时先切版本。

## 构建

纯 Python 库通常无构建步骤；需要打包时：

```bash
uv build                      # 产出 dist/*.whl 与 dist/*.tar.gz
python3 -m build              # 未用 uv 时的等价命令
```

服务 / CLI 的「构建」= 可导入性检查：

```bash
uv run python -c "import <package>; print(<package>.__file__)"
```

产物路径：`dist/`（需在 `.gitignore` 中）。

## 静态检查

```bash
uv run ruff check .           # lint（快，替代 flake8/isort）
uv run ruff format --check .  # 格式检查，不写文件
uv run mypy .                 # 类型检查（需已配置）
```

无 uv 时直接执行 `ruff check .` 与 `mypy .`。

- `mypy` 未配置时默认很宽松，判断标准以 `pyproject.toml` 的 `[tool.mypy]` 为准；
- 不要为了让检查通过而全局加 `# type: ignore`。

## 测试

```bash
uv run pytest -q                              # 全部
uv run pytest -q --cov=<package> --cov-report=term-missing   # 覆盖率
uv run pytest tests/test_pack.py -q            # 单文件
uv run pytest tests/test_pack.py::test_seed -q # 单用例
uv run pytest -q -k "references and not slow"  # 按名字筛选
uv run pytest -q -x                            # 首个失败即停
uv run pytest -q --lf                          # 只跑上次失败的
```

失败复跑要点：

- `-q` 保留汇总行（`X passed, Y failed`）作为证据；`--lf` 定位 flaky：连跑 3 次结果不一致即为 flaky，需修而不是重试；
- 集成测试常带 marker：`uv run pytest -q -m integration`（以 `pyproject.toml` 的 markers 为准）；
- 无 uv 时把 `uv run` 换成激活虚拟环境后的直接命令（`pytest -q`）。

## 通过口径（最小样例）

`pyproject.toml`：

```toml
[project]
name = "mini"
version = "0.1.0"
requires-python = ">=3.11"
```

`src/mini/sum.py` 与 `tests/test_sum.py`：

```python
def sum_two(a: int, b: int) -> int:
    return a + b
```

```python
from mini.sum import sum_two

def test_sum_two_positive() -> None:
    assert sum_two(1, 2) == 3

def test_sum_two_negative() -> None:
    assert sum_two(-1, 1) == 0
```

验证：`uv run pytest -q`（或 `pytest -q`）。包未安装时用 `PYTHONPATH=src pytest -q`。

## 失败判据

- `ruff check .` 有输出（E/F 类必须为 0）；
- `mypy .` 有 error；
- `pytest` 有 failed / error，或被 `skip` 且无原因；
- 测试被削弱：`git -C <worktree> diff <base>..<commit> | rg -n "@pytest\.mark\.skip|@pytest\.mark\.skipif|xfail"` 有命中，
  或 `uv run pytest -q` 的用例数较基线下降且无原因说明；
- 覆盖率较基线下降且无说明；
- 测试依赖网络 / 真实外部服务（不可重复）；
- `pyproject.toml` / 锁文件在验证过程中被修改。

## 评审要点

### 读 diff 的入口

- 入口：`__main__.py`、`cli.py`、`app.py`（装配顺序、信号与退出码）；
- 契约：pydantic 模型 / dataclass / OpenAPI 定义，字段改名属于契约破坏；
- 配置：`settings.py`、`os.environ` 读取点、默认值；
- 迁移：`migrations/`、`alembic/`；迁移必须可重复执行。

### 结构与分层

- api / service / repository 是否被打破：路由函数里直接写 SQL、模型里塞业务流程，都算越层；
- 循环导入是否新增（`a` 导入 `b`，`b` 又导入 `a`）；
- 公共工具是否放进通用模块，还是复制到第二个调用方（后者记为 major）。

### 边界与错误路径

- 是否用具体异常类型而非裸 `except:`；`except Exception` 后是否至少记日志再抛；
- 失败路径是否留下半截状态（写文件、写库、发消息的组合）；
- 空值 / 超长 / 非法格式是否有显式分支，而不是靠 `KeyError` 暴露；
- 可变默认参数（`def f(x=[])`）与共享单例状态，都是隐蔽边界缺口。

### 安全

- SQL 是否走参数化；`f"...{x}"` 拼进 `execute()` 即阻断；
- 反序列化是否用 `yaml.safe_load` / `json.loads`，而非 `pickle` / `eval`；
- 子进程是否用列表参数，`shell=True` 需要单独理由；
- 密钥是否从配置 / 环境读取，且不进日志与异常消息。

### 可维护性

- 类型注解是否覆盖新增的公共函数；
- 同一规则是否有第二份实现（两处校验码、两处重试策略）；
- 是否新增隐式全局状态（模块级可变缓存）；
- 注释是否解释原因，而不是复述代码。

### 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 数据损坏或丢失；凭据泄漏；反序列化 RCE 面；拒绝服务级阻塞调用 |
| major | 分层被打破；边界与错误路径缺失；新增行为无测试；依赖升级无理由 |
| minor | 命名、类型注解缺失、日志字段不统一、可读性重构 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。

## 常见坑

1. 用错解释器：`pytest` 来自系统 Python，导入失败或跑的是旧版本代码——始终 `uv run` 或显式 `.venv/bin/pytest`；
2. `src/` 布局未安装：`ModuleNotFoundError`，需 `uv sync`（项目自身以 editable 安装）或设 `PYTHONPATH=src`；
3. `conftest.py` 路径魔法：依赖 cwd 的 fixture 在别的目录跑就失败，用 `tmp_path` 与绝对路径；
4. 可变默认参数（`def f(items=[])`）跨用例共享状态，是隐性 flaky 源；
5. `mypy` 与 `ruff` 规则冲突：行长、import 排序以 `pyproject.toml` 配置为准，不各自为政；
6. 测试污染真实资源：连了真实数据库 / 网络，CI 不稳定——用 `tmp_path`、mock，或标记为 integration；
7. `assert` 被 `-O` 优化掉：不要用 `assert` 做运行时校验（生产代码用显式 raise）；
8. 用 `datetime.now()` / `random` 直接进业务逻辑，导致测试不可重复；
9. `asyncio` 里混用同步阻塞调用，拖住事件循环；
10. 相对导入在脚本入口下失效；
11. `str` / `bytes` 边界未显式编码；
12. 迭代器被消费两次后静默为空。
