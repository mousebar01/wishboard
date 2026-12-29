# 从愿望生成一个新工程

在仓库根目录先运行 `npm ci && npm run build`，再运行以下命令。只想验证安装时，先跑 [README 的离线案例](../README.md#三个复现案例)。

## 先检查规格

以下命令适用于 Bash 和 Zsh。`mktemp` 为每次练习创建独立目录。

```bash
run=$(mktemp -d)
node dist/cli.js plan "USB-C 供电的红色 LED 指示灯板" --out "$run/spec.json"
node dist/cli.js inspect "$run/spec.json"
node dist/cli.js compile "$run/spec.json" --out "$run/offline"
```

检查 `inspect` 输出中的两个功能块、6 个器件和网络。打开 `$run/offline/bom.csv` 核对选型。若输入含电压、预算或尺寸要求，先逐项核对 [WishSpec](../docs/blocks.md)，不要假定 `plan` 已理解这些条件。

## 连接客户端

1. 安装并打开[嘉立创 EDA 专业版](https://pro.lceda.cn/)，确认系统库可用。将 `lceda-pro` 加入 PATH。若改用 `LCEDA_PRO_CLI`，设为可执行文件绝对路径，并用该路径执行 `doctor`。
2. 运行 `lceda-pro doctor`，确认 `connected:true`。本地基线为 Linux x64、Node.js 26.13.0 和 `lceda-pro` 4.1.140.8cc86230。
3. 在上一步的同一个终端运行：

```bash
node dist/cli.js build "$run/spec.json" --out "$run/live"
```

用专业版打开 `$run/live/project/wish-usb-led.eprj3`。移动时保留整个 `project/`。查看 [build-report.json 的判据](../docs/verification.md)。

`plan --out` 指定新文件。`compile` 和 `build` 的 `--out` 指定新目录或空目录。省略目录时，每次会在规格旁的 `out/run-*/` 中生成结果。遇到非空目录错误时换一个目录，不要删除已有工程。

## 复现指定案例

```bash
node tests/run-cases.mjs --offline --only wish-usb-led
node tests/run-cases.mjs --live --only wish-usb-led
```

可替换为 `wish-usb-charger` 或 `wish-555-breath`。省略 `--only` 及名称可运行全部案例。批次目录在 `artifacts/` 下，终端会打印具体路径。未知案例名返回 2，不能用空测试集表示通过。

## 更新系统库几何

仅当确实需要更新基线时运行 `npm run lib:refresh`。它会用官方库数据替换 `src/geometry-cache.json`。先保留旧缓存，刷新后重新执行离线和现场检查。复现实测基线时不要先刷新。
