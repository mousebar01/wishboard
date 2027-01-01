# WishBoard 许愿板

`#嘉立创EDA AI生态热身赛`

WishBoard 把一份双层板规格编译成原理图、PCB 设计数据和 BOM。连接嘉立创 EDA 专业版后，它会创建可编辑的 `.eprj3` 工程，再重开工程，检查焊盘网络和官方网表是否符合设计。

[需求 Skill](.agents/skills/wishboard/SKILL.md) 默认在对话中整理草案；用户明确要求机器可读结果时，按[候选结果契约](docs/candidate-contract.md)输出 JSON，经 `wishboard candidate` 校验后可交给 `inspect`/`compile`。真实构建仍需另行确认。

> **请勿直接投产或接入锂电池。** 检查通过不代表电路功能、充电安全或机械装配已经验证。三个案例的保存后格式检查仍有错误，见[实测限制](docs/verification.md#实测限制)。

## 先跑指示灯案例

安装 [Node.js](https://nodejs.org/) 20 或更高版本，含 npm。进入源码中含 `package.json` 的目录，安装构建依赖并编译 TypeScript（运行时无第三方依赖）：

```bash
npm ci
npm run build
```

离线运行使用随附的几何缓存，不需要启动 EDA。修改 `src/*.ts` 后需重新 `npm run build`；`npm test`、`npm run test:quick` 等脚本会自动先构建。

```bash
node dist/cli.js compile examples/wish-usb-led/spec.json
```

终端应显示 `6 parts, 16 wires, 24 tracks, 8 vias` 和 `design.json` 路径。同目录还有 `bom.csv`、`route-report.json` 与 `validation-report.json`，其中 `failures` 应为空。重复运行会新建目录。

机器可读候选样例见 [candidate.json](examples/wish-usb-led/candidate.json)，可先用 `node dist/cli.js candidate examples/wish-usb-led/candidate.json --out <spec.json>` 校验并写出规格，再交给 `validate` / `compile`。候选样例不含布局坐标，因此自动布局后的走线数量和带锁定坐标的示例规格可能不同。

## 三个复现案例

| 规格 | 离线运行命令 | 器件数 | 导线数 | PCB 折线数 | 过孔数 |
|---|---|---:|---:|---:|---:|
| [USB-C 指示灯](examples/wish-usb-led/spec.json) | `node dist/cli.js compile examples/wish-usb-led/spec.json` | 6 | 16 | 24 | 8 |
| [TP4056 充电板](examples/wish-usb-charger/spec.json) | `node dist/cli.js compile examples/wish-usb-charger/spec.json` | 10 | 30 | 40 | 12 |
| [555 呼吸灯练习](examples/wish-555-breath/spec.json) | `node dist/cli.js compile examples/wish-555-breath/spec.json` | 19 | 54 | 71 | 19 |

`npm run test:quick` 一次运行三例。要生成实际工程，先[连接客户端](examples/README.md#连接客户端)，再运行 `npm run test:live`。预期三例 PCB 违规和原理图错误均为 0。555 案例另有 1 条原理图警告，其他两例无警告。

## 目标验收表

以下是本版拟验收范围，不代表官方已核准立项。`npm test` 会先编译 TypeScript，再运行本地回归测试。

| 编号 | 任务 | 复现入口 | 判据 |
|---|---|---|---|
| T1 | 将愿望转成候选规格 | [候选结果契约](docs/candidate-contract.md) · [ADR-0018](docs/adr/0018-candidate-contract.md) | 用户请求机器可读结果时，Skill 输出候选 JSON；USB-C 指示灯示例经 `candidate` 校验并离线编译，候选只含电源和指示灯两个功能块 |
| T2 | 生成设计与 BOM | `npm run test:quick` | 三例无路由失败，BOM 数量合计与器件数一致 |
| T3 | 写入并重开工程 | `npm run test:live` | 骨架检查通过，两次保存均返回布尔 true，重开后文档 ID 匹配 |
| T4 | 对照设计检查工程 | [读取现场报告](docs/verification.md) | 五项回读通过，官方 PCB 违规和原理图错误为 0，警告单列 |
| T5 | 拒绝误写与缺测 | `npm test` | 非空目标目录、器件名错配、不完整检查结果均不能通过对应检查 |

异常示例：`node dist/cli.js inspect` 缺少规格路径，应返回 2，不启动 EDA。

## 输入与组合检查

```bash
node dist/cli.js capabilities --json
node dist/cli.js validate examples/wish-usb-led/spec.json --json
```

`capabilities` 列出功能块接口和审核状态；`validate` 在布局布线前检查结构、参数和供电组合。当前四个功能块均标记为 `experimental`；严格审核模式为 `validate <spec.json> --require-reviewed`。

## 按任务查阅

- [从已有规格生成工程、复现单例](examples/README.md)
- [修改 WishSpec、查参数与单位](docs/blocks.md)
- [解读证据、排查验收失败](docs/verification.md)
- [了解设计数据如何写入 EDA](docs/architecture.md)
- [核对参赛材料和演示要求](docs/contest.md)
- [MIT 许可](LICENSE)
