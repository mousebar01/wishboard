# 为什么把设计计算与工程写入分开

同一份规格和几何缓存可以离线重算。客户端写入则会产生新的文档 ID，还可能拆分走线。WishBoard 在调用编辑器前确定布局和布线，把重开后的结果与设计对照，不依赖截图或 API 调用次数。

设计依据：[Skill 设计调研：如何澄清硬件需求、定位失败和验证改进](skill-design-research.md)。

## 架构决策记录（ADR）

- [ADR-0001：复用官方 CLI，WishBoard 负责设计计算与验收](adr/0001-eda-execution.md)（已采纳）
- [ADR-0002：新板需求可自动触发，手动调用不授予写权限](adr/0002-skill-trigger.md)（提议中）
- [ADR-0003：优先采用 Skill，按需加载硬件设计知识](adr/0003-skill-first.md)（已采纳）
- [ADR-0004：分离开发与评测，先用 Pi 和 DeepSeek V4.1 Flash](adr/0004-evaluation-host.md)（已采纳，首轮评测范围）
- [ADR-0005：区分技能加载、执行异常与需求理解](adr/0005-skill-regression.md)（已采纳）
- [ADR-0006：按失败模式改进，不按单条话术打补丁](adr/0006-failure-patterns.md)（已采纳）
- [ADR-0007：先给可用草案，只追问阻塞当前目标的决策](adr/0007-clarification-stop.md)（已采纳）
- [ADR-0008：Skill 改动前留快照，关键行为重复运行](adr/0008-eval-repeats.md)（已采纳）
- [ADR-0009：用同一批场景比较有无 Skill 的回答](adr/0009-paired-scenarios.md)（已采纳；语义复核见 [ADR-0015](adr/0015-review-dimensions.md)）
- [ADR-0010：外部场景集按需接入，不复制进项目](adr/0010-external-mini.md)（已采纳）
- [ADR-0011：已有工程先核对指代，能力判断不猜测文件](adr/0011-existing-design-and-stop.md)（已采纳）
- [ADR-0012：按最小充分原则维护 Skill](adr/0012-minimal-sufficient-skill.md)（已采纳）
- [ADR-0013：Skill 定义协作方式，工程引擎负责执行与校验](adr/0013-skill-responsibilities.md)（已采纳）
- [ADR-0014：退役关键词规划器，工程入口只接收规格](adr/0014-retire-planner.md)（已采纳）
- [ADR-0015：分别评审硬性正确性、工程合理性和交互偏好](adr/0015-review-dimensions.md)（已采纳）
- [ADR-0016：按证据选择评分方式](adr/0016-grading-evidence.md)（已采纳，评分分工）
- [ADR-0017：保留当前需求 Skill，暂不采用精简实验版](adr/0017-keep-current-skill.md)（已采纳，版本选择）
- [ADR-0018：用候选结果契约连接需求 Skill 与工程引擎](adr/0018-candidate-contract.md)（已采纳）
- [ADR-0019：电路拓扑复用成熟参考设计，模型只做功能块组合与参数适配](adr/0019-reference-circuit-policy.md)（已采纳）
- 归档提案：[旧 ADR-0002：先提取用户要求，再生成候选 WishSpec](adr/archive/0002-intent-recognition.md)（未采纳）
- [ADR 编号整理与旧编号映射](adr/README.md)

## 三种数据

| 数据 | 来源 | 用途 |
|---|---|---|
| WishSpec | 人工编写、随附示例或 Skill 候选规格 | 描述功能块、参数、板框和布局提示 |
| `geometry-cache.json` | 官方系统库 API 和封装源码的结构化摘录 | 提供器件名、局部引脚、焊盘与圆形开孔，不是实时库查询 |
| `design.json` | 本地编译器和布线器 | 固定本次要写入的器件、网络、位置和铜线。它不能证明工程已保存 |

## 从输入到回读

1. [CLI](../src/cli.ts) 由 `npm run build` 编译为 `dist/cli.js`。设计命令直接读取 [WishSpec](blocks.md)。[需求 Skill](../.agents/skills/wishboard/SKILL.md) 默认整理对话草案；用户明确请求机器可读结果时按[候选契约](candidate-contract.md)输出 JSON，经 `candidate` 校验后交给 `inspect`/`compile`。真实构建仍需另行确认。
2. [编译器](../src/compiler.ts) 根据[功能块](../src/blocks.ts)分配位号和局部网络。它用[库缓存](../src/library.ts)核对器件名，再将封装局部坐标旋转、平移至板上。[布线器](../src/router.ts) 在两层网格上用 A* 寻路。
3. [构建器](../src/build.ts) 调用[官方 CLI 适配器](../src/eprj3.ts)生成新工程骨架并检查格式。[编辑器脚本](../src/client-scripts.ts) 在第一个会话写原理图，第二个会话执行 `importChanges` 并写 PCB。每个阶段保存后关闭会话。
4. 第三个会话重新打开工程，读取 PCB、运行官方检查，再激活原理图页检查并导出网表。Node 侧执行[回读对账](verification.md)。

## 构建与产物

`src/*.ts` 是源码，`npm run build` 按 `tsconfig.json` 输出到 `dist/`（不入库）。`package.json` 的 `bin` 指向编译产物 `dist/cli.js`。CLI 只依赖 Node 内置模块；`typescript` 与 `@types/node` 是开发依赖。官方库的几何数据由 `lib refresh` 校验后写入 `src/geometry-cache.json`。

## 为什么先检查器件名

早期的 10 µF 电容按 `10UF` 放置，实际选到的符号引脚朝左右。缓存中 `10uF_C15415` 的引脚朝上下。导线写入成功，焊盘网络却为空。因此编译器在写入前比对名称，重开后再查每个焊盘的网络。名称一致仍不能证明库版本和实物一致。
