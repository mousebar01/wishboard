# ADR-0018：用候选结果契约连接需求 Skill 与工程引擎

状态：已采纳 · 日期：2026-12-31 · 相关：[ADR-0014](0014-retire-planner.md)、[ADR-0017](0017-keep-current-skill.md)、[候选结果契约](../candidate-contract.md)

## 问题

需求 Skill 目前只输出自然语言草案，工程 CLI 只读取显式 WishSpec，两者之间没有可校验的交接格式。直接让模型写一份 WishSpec 会把结构错误、未知功能块和非法参数带进引擎；恢复已归档的完整需求事实系统又会增加本轮不需要的状态层。

## 决策

增加最小候选结果契约 `v0.1`，只包含三种互斥结果：

- `candidate`：候选 `WishSpec` 和与用户要求分开的 `defaults`。
- `clarify`：一个会改变当前方案的问题。
- `unsupported`：无法满足的具体要求。

本地入口 `wishboard candidate <result.json> [--out <spec.json>]` 负责严格校验。只有 `candidate` 的 `spec` 依次通过 `normalizeSpec` 和 `expandSpec` 后才有效；已有规格文件拒绝覆盖。`clarify` 和 `unsupported` 不得携带规格，也不能写出 `--out` 文件。

Skill 默认仍用自然语言；只有用户明确要求机器可读候选规格、提取结果或交给 CLI 校验时，才按[契约](../candidate-contract.md)输出单个 JSON 对象。候选结果不是执行授权，真实构建仍需展示默认值、未知项和限制后由用户确认。旧[归档提案](archive/0002-intent-recognition.md)不恢复。

## 代价与边界

`normalizeSpec` 和 `expandSpec` 能发现结构、功能块和参数错误，不能证明模型理解了用户意图，也不能证明模型没有遗漏禁令。候选仍需用户或评测核对；默认值和用户要求必须分开显示。当前只在显式请求时交接，不声称已完成自动触发或跨会话需求管理。

## 验证与复议

单元测试覆盖三种结果、额外字段、非法规格、未知功能块、拒绝覆盖和离线编译交接。真实 Pi + `deepseek-v4.1-flash` 冒烟中：

- “USB-C 5 V 红色电源指示灯，不要充电”输出 `candidate`，仅含 `usb-c-power` 和 `usb-led-indicator`，经 CLI 校验后离线编译为 6 个器件、24 段走线、8 个过孔。
- “单节锂电池充电 300 mA”输出 `unsupported`，说明 `li-ion-charger` 只支持 500 mA，没有静默替换参数。

本次没有执行真实 EDA 写入。新增功能或真实使用暴露遗漏或错误能力陈述时，先校准契约和验证，再决定是否扩展事实字段。
