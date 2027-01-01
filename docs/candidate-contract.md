# 候选结果契约（v0.1）

默认回答使用自然语言。只有用户明确要求机器可读候选规格、提取结果或交给 CLI 校验时，才返回一个 JSON 对象。不要使用 Markdown 代码围栏、解释文字或多个候选。

顶层必须有 `schemaVersion: "0.1"` 和 `kind`，并严格匹配下面三种形状之一。

## `candidate`

```json
{
  "schemaVersion": "0.1",
  "kind": "candidate",
  "spec": { "name": "...", "wish": "...", "blocks": [] },
  "defaults": ["说明哪些默认值或建议不是用户要求"]
}
```

- `spec` 是完整的 WishSpec，具体字段见[功能块参考](blocks.md)。只能使用其中已核实的功能块类型和参数。
- `defaults` 是字符串数组，列出模型或功能块采用的可撤销默认值与建议，不能写成用户明确要求；可以为空数组。
- 不填写 EDA 脚本、执行命令、布局坐标或工程路径；模型候选中的 `origin` 会被校验器拒绝。`candidate` 只表示可交给本地程序校验，不代表授权写入工程。
- `spec` 和块对象拒绝未知字段，参数必须放在 `params` 中；不支持的参数类型或值不会被转换为默认值。
- 需要向用户展示标题、需求摘要、默认值和未核实项；实际 `spec` 必须能通过 TypeScript 校验、功能块组合检查和功能块展开。

## `clarify`

```json
{
  "schemaVersion": "0.1",
  "kind": "clarify",
  "question": "一个会改变当前方案的关键问题"
}
```

只包含一个关键问题。不能同时携带规格、默认值或其他字段。

## `unsupported`

```json
{
  "schemaVersion": "0.1",
  "kind": "unsupported",
  "reasons": ["具体说明哪项要求无法满足"]
}
```

`reasons` 必须非空。保留用户原始要求和限制，不擅自换成临近支持参数，也不生成规格。

## 校验边界

本地入口 `wishboard candidate <result.json> [--out <spec.json>]` 会检查字段、`normalizeSpec`、功能块组合和 `expandSpec`；模型候选不能携带 `origin`。校验通过仍不代表模型理解了全部用户意图，也不表示功能块已完成审核。真实构建必须在展示候选内容、默认值和限制后另行确认。需要单独查看接口警告、参数错误或执行严格的 `--require-reviewed` 检查时使用 `wishboard validate`。
