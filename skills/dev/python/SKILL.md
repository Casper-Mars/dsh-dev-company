---
name: python
description: Python 技术栈：仓库根有 pyproject.toml 或 requirements.txt 时加载——虚拟环境与锁文件、构建、ruff / mypy、pytest 命令、通过口径、失败判据、常见坑；写代码前读 references/coding-practices.md，评审前读 references/review.md。要定环境 / 静态检查 / 测试命令或评审异常与安全时用；不用于没有 Python 工程清单的仓库（只有 Makefile 的系统包构建）。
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

## 按角色读什么

本文件是三个角色共用的命令层与口径；按栈细则在同目录的 references 里，**用到才读**：

| 谁、什么时候 | 读哪份 |
|---|---|
| Developer 动手写代码前 | `references/coding-practices.md` —— 类型与结构 / 异常与错误链 / 可变默认值与副作用 / 异步 / 资源 / 配置 / 测试 / 工具，附反模式清单 |
| Reviewer 做代码评审前 | `references/review.md` —— 按栈关注点与 blocker / major / minor 判据 |
| Tester 只跑构建与测试、给证据 | 两份都不用读，本文件已够 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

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
