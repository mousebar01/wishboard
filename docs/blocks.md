# WishSpec 与功能块库（v0.1）

从[指示灯规格](../examples/wish-usb-led/spec.json)开始。`plan` 只生成预设组合。`inspect` 展开器件与网络，`compile` 才检查几何并布线。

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

## 愿望规划（`wishboard plan`）

规则化规划器把受支持的愿望句子映射为块组合（不依赖 LLM；Agent 可直接产出 WishSpec）：

| 关键词特征 | 块组合 | 默认板框 (mil) |
|---|---|---|
| `555` 或 `呼吸` | `usb-c-power` + `li-ion-charger` + `ne555-astable-led` | 2800×1700 |
| `锂电`/`电池`/`充电`/`TP4056` | `usb-c-power` + `li-ion-charger` | 2200×1400 |
| `LED`/`指示灯` | `usb-c-power` + `usb-led-indicator` | 1600×1000 |
| 仅 `USB-C` | `usb-c-power` | 1200×800 |

关键词按表中先后顺序匹配。即使只写“555”，也会选入充电块。规划器不能判断电源是否合适，混合输入中的其他需求可能被忽略。

无法识别时返回 `WISH_UNSUPPORTED` 并以非零退出，不静默生成空工程。
