# WishSpec 与功能块库（v0.1）

从[指示灯规格](../examples/wish-usb-led/spec.json)开始。`wish` 记录原始愿望，实际电路由 `blocks` 指定。机器可读候选结果见[候选结果契约](candidate-contract.md)；功能块采用成熟参考电路而非模型临时发明拓扑的原则见 [ADR-0019](adr/0019-reference-circuit-policy.md)。各功能块的来源和待核实项见[参考电路来源与审查](reference-sources.md)；机器可读记录格式和校验命令也见该页。`validate` 检查结构、参数和功能块组合，`inspect` 展开器件与网络，`compile` 才检查几何并布线。

规格对象、板框对象和功能块对象都拒绝未知字段；把参数写错层级（例如把 `chargeCurrentMa` 写在块对象上）会作为错误返回，不会静默回退到默认值。模型候选还不能指定 `origin`，普通 WishSpec 仍可用于手工布局。

## 输入与组合校验

```bash
node dist/cli.js capabilities --json
node dist/cli.js validate examples/wish-usb-led/spec.json --json
node dist/cli.js validate examples/wish-usb-led/spec.json --require-reviewed --json
```

`capabilities` 输出每个功能块的接口、默认参数、数量限制、来源编号、限制和审核状态。`validate` 只做规格结构、参数构建和功能块组合检查，不创建布局、不写工程、不启动 EDA。`compile` 会在输出目录写入 `validation-report.json`，记录同一组检查结果和实验性功能块警告。

当前功能块接口：

| 功能块 | 需要 | 提供 | 数量限制 | 审核状态 |
|---|---|---|---|---|
| `usb-c-power` | — | VBUS 5 V | 1 | `experimental` |
| `usb-led-indicator` | VBUS 5 V | — | — | `experimental` |
| `li-ion-charger` | VBUS 5 V | VBAT（电池接口） | 1 | `experimental` |
| `ne555-astable-led` | VBAT（电池接口） | — | — | `experimental` |

缺少供电来源、电压接口不匹配、多个功能块声明提供同一电源或超过实例限制时，`validate`、`candidate` 校验和 `compile` 都会在布线前失败。实验性功能块会给出 `BLOCK_EXPERIMENTAL` 警告；`--require-reviewed` 可禁止实验性块。当前四个块均未完成完整人工审核和硬件验证，因此不会声称它们满足正式审核准入。

## WishSpec 核心字段

| 字段 | 含义 |
|---|---|
| `schemaVersion` | 省略时使用 `0.1`，暂不支持其他版本 |
| `name` / `title` / `wish` | 工程名与原始愿望必填，标题默认为工程名 |
| `requirements` | 需求备注，不替代 `board`、`rules` 或块参数 |
| `board` | `{width, height, layers}`；单位 mil，v0.1 仅支持 2 层 |
| `rules` | `clearance`、`trackWidth`、`edgeClearance` 默认 8、10、12 mil，均为正数。`minDrill`、`minRing`、`minAngle` 仅接受 12 mil、4 mil、45°，不代表已完成规则验证 |
| `blocks[]` | `{id, type, params, origin?}`；`origin` 为块锚点世界坐标（mil） |
| `locks[]` | 锁定约束记录（当前仅持久化与随设计输出，尚未实现差异化重算） |
| `acceptance[]` | 目标验收条目（人类可读） |

块 ID 用英文字母或数字开头，其余字符可含 `_`、`-`。省略时按类型与次序生成。`front-a` 与 `FRONT_A` 都产生前缀 `FRONT_A`，不能同时使用。`origin` 为两个有限数值，器件位置会吸附到 10 mil 网格。每层最多 1,000,000 个网格点，最多 30 个多焊盘网络。

网络名以 `@` 开头的是块内局部网络，编译器会加块前缀（如 `BREATH_TIMER`）。
位号由块顺序生成，并非跨版本稳定 ID。PCB 原点在板框左下，X 向右、Y 向上，布线网格 10 mil；原理图坐标单位为 10 mil，Y 向上。
`NC`/`DNC*`/`N/C` 视为悬空并在原理图引脚上标记 no-connect。

## 功能块

器件按 LCSC 编号解析。下列位号以 [555 案例](../examples/wish-555-breath/spec.json)为例，指示灯块除外。更新方式见[刷新几何](../examples/README.md#更新系统库几何)。

### `usb-c-power`：USB-C 5V 电源输入

| 参数 | v0.1 支持值 | 说明 |
|---|---|---|
| `bulkCap` | `10uF` | VBUS 储能电容 |
| `ccResistor` | `5.1k` | CC1/CC2 下拉（Sink 广播） |

器件：`J1 TYPE-C-31-M-12 (C165948)`、`R1/R2 RMC06035.1K5%N (C269696)`、
`C1 10uF_C15415 (C15415)`。

注意：`C165948` 封装除 16 个焊盘外还有 2 个非金属化孔（官方封装文档 layer 12 FILL
circle，±114.17, 47.465, r=11.811 mil）；几何缓存会记录为 `cutouts`，布线器在两层都避开。

### `li-ion-charger`：单节锂电池充电

| 参数 | v0.1 支持值 | 说明 |
|---|---|---|
| `chargeCurrentMa` | `500` | TP4056 PROG=2.4k（Ibat ≈ 1200/Rprog） |
| `batCap` | `10uF` | VBAT 电容 |

器件：`U1 TP4056 (C9900002169)`、`R3 R0603RXX242XJ10LTS (C267272)`、
`R4 RT0603CRD071KL (C705897)`、`D1 红色LED (C9900005314)`、
`C2 10uF_C15415 (C15415)`、`J2 HEAD2 (C9900010030)`。

### `ne555-astable-led`：NE555 呼吸灯

| 参数 | v0.1 支持值 |
|---|---|
| `r1` / `r2` | `100k` / `100k` |
| `cTiming` | `10uF` |
| `ledSeries` | `1k` |
| `smoothCap` | `100uF` |
| `ctrlCap` | `10nF` |
| `decoupling` | `100nF` |

器件：`U2 NE555 (C504549)`、`R5/R6 RT0603LRC07100KL (C6668830)`、
`C3 10uF_C15415 (C15415)`、`C4 0603B103K500 (C83057)`、
`C5 VJ0603Y104JXXCW1BC (C153795)`、`R7 RT0603CRD071KL (C705897)`、
`D2 红色LED (C9900005314)`、`C6 KNE2100UF16V149EC0054 (C2981461)`。

公式：`f ≈ 1.44 / ((R1 + 2·R2)·C)`，占空比 `≈ (R1+R2)/(R1+2R2)`；
LED 节点的 RC 平滑是设计意图，呼吸效果和 NE555 供电范围尚未验证。

### `usb-led-indicator`：USB-C 5V LED 指示灯

| 参数 | v0.1 支持值 |
|---|---|
| `ledSeries` | `1k` |

器件：`R ledR RT0603CRD071KL (C705897)`、`D led 红色LED (C9900005314)`。
公式：`I_LED ≈ (VBUS - Vf)/R ≈ 3.1 mA`。
