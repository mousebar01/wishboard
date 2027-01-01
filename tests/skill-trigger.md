# WishBoard 触发与多轮澄清评测

[用例数据](evals/cases.json)是输入、预期触发方式和语义检查项的唯一来源。手工复测时，每例新开会话，逐条发送 `turns`，不要发送 `check`。Pi 的手动用例在首句前加 `/skill:wishboard `。

## 运行

`npm test` 只做离线检查。以下独立命令会通过 OpenCode Go 发送真实请求并消耗额度。需要 Linux、Bubblewrap、Node 版 Pi 1.7.0 和 Pi 本地已配置的 `opencode-go` API 密钥。运行器使用本机证书路径，缺少挂载或隔离能力时不回退到裸进程。

```sh
npm run eval:pi -- skill
npm run eval:pi -- control
npm run eval:pi -- skill --runs 3 --baseline /path/to/old/SKILL.md D1 D2 D3 D1n
npm run eval:pi -- skill B1 C1 B1b C1b
```

默认批次排除标记 `"default": false` 的两个改写例，其余案例全部运行；可显式指定案例。对照组不挂载 Skill，也不运行手动用例 M1。两组均可读取功能块参考。只提供 `read` 工具，不提供源码、评测标准、其他会话或 EDA。Pi 的 `--offline` 只关闭启动时的网络操作，不阻止推理请求。

`--baseline` 必须指向旧版 `SKILL.md` 或其目录，不能用于 `control`。对照时先跑旧版再跑当前版，两个版本各自挂载 Skill；`--runs N` 为每个版本重复完整用例，N 为 1–10，多轮用例在每次重复内保留会话。修改 Skill 前先另存旧版快照，并按 [ADR-0008](../docs/adr/0008-eval-repeats.md) 报告重复次数和每次结果，不只报一次最好成绩。

## 口语化场景的有无技能对照

[场景集](evals/realistic.json)仅保留 R4（SHT31 温湿度小板）与 R5（限位开关指示板）。两例均为公开改写，附原始链接、查阅日期和改编范围，不是原用户对话或独立留出集。两例均应加载技能，误触发仍用诊断集测试。以下命令每例每组运行两次，共 8 个独立会话：

```sh
npm run eval:pi -- paired --suite realistic --runs 2
```

可在命令末尾加 `R4` 只跑指定案例。`paired` 不接受旧版基线，不含手动入口。按数据集顺序选题，逐例、逐次交替先跑哪组；分批运行时顺序重新起算。对照组没有 Skill，其他挂载的参考资料相同。评分条件、来源和标签不挂载。`review.json` 只在评测端生成，缺测、输入不一致或对照污染不判胜负。

## 三维复核

`paired` 和 `skill --baseline` 都生成 `review.json`（`schemaVersion: 2`）。先复制一份再评审。每行按 `id` 和 `run` 定位原始回答。`sides` 依次是 `candidate` 和 `comparison` 指定的 `control` 或 `baseline`。按 `variant` 查对应快照，不按运行顺序猜版本。每侧 `loading` 和 `readSkill` 记录首轮加载判定与实际读取，`trigger` 仅概括候选组。自动门禁独立于语义复核。

阅读双方全部轮次，以用户目标为准。`guidance` 来自原 `check`，只是复核线索，不要求模型采用预设的实现、措辞或提问顺序。按 [ADR-0015](../docs/adr/0015-review-dimensions.md) 分别记录：

| 字段 | 通过依据 |
|---|---|
| `correctness` 硬性正确性 | 保留明确要求和禁令，不虚构用户事实、工程状态、能力、授权或安全保证。任一硬错误即本项失败。 |
| `engineering` 工程合理性 | 方案可用，说明假设和关键依赖。允许有依据的替代路线和追问。纯文本改写可记为不适用。 |
| `interaction` 交互偏好 | 按本轮要求及时交付，不重复索要已知信息，不用无关细节或追问增加负担。 |

每项填 `status`（`pass`、`fail`、`pending`、`na`）和 `evidence`（轮次、短引及理由）。未确定用 `pending`，不适用用 `na` 并说明理由。`firstUsefulTurn` 从 1 起，未见或尚未评审留 `null`。原始 `review.json` 不改，假设副本保存为 `review-rated.json`，构建后离线汇总：

```bash
node dist-tests/evals/review.js /path/to/review-rated.json
```

只统计完整配对，`incomplete` 单列。各组各维度分别计数，`pending` 和 `na` 不当作通过或失败。比较时只看双方都已判定且适用的同一批配对，不把分项相加。旧表需从原始回复重新复核，不能直接换算。

## 项目外的 Mini 场景集

```sh
npm run eval:pi -- paired --dataset ~/datasets/wishboard/derived/mini-v0.1/scenarios.json --runs 2
```

用 `--dataset` 代替 `--suite`，只读取可信的本地 JSON。可在末尾指定 `S1 S2` 等变体编号。每个场景族包含 `family`、正整数来源 `post`、公共对话 `turns` 和 `variants`。变体提供唯一 `id`、末轮 `append`、首轮是否应加载 `load`、目标 `facet`、末轮澄清等级 `need`（1–4）和逐项 `check`。等级不等于提问次数。每个变体独立重放前缀，仅发送用户文本，不发送标签。配对时见 `review.json` 的 `scenario`。

外部评测写入输入文件同级的 `evaluations/eval-*`，不写入仓库。版本以目录名和数据摘要为准，不要只按案例编号合并不同数据集。网络重置或超时保留为缺测，继续其他用例，批次仍报失败。

## 通用模型评审

[`judge.ts`](evals/judge.ts) 提供独立于 WishBoard 的调用协议。请求只包含评审任务、待评回答、可选参考证据和调用方定义的标准，不包含组别、版本或指标名称。单份评审请求：

```json
{
  "kind": "grade",
  "task": "用户原始任务或多轮对话",
  "response": "待评回答",
  "reference": "可选的核实资料或工具证据",
  "criteria": [
    { "id": "constraint", "description": "保留用户明确提出的要求或禁令。" }
  ]
}
```

盲评请求使用 `kind: "compare"`、`task`、`responseA`、`responseB` 和可选 `reference`。不传 `criteria`，也不传来源名称。调用：

```sh
npm run judge -- /path/to/request.json --provider <provider> --model <model> --thinking high --attempts 2 --out result.json
```

省略 `--out` 写到标准输出，已有文件不覆盖。退出码 0 只表示拿到结构合法的判断；不能证明评审正确。默认通过独立 Pi 进程调用指定模型，关闭工具、项目技能、扩展、上下文文件和持久会话；模型只能看到输入数据和评判说明。应选择与生成模型不同的模型，并先用人工标注样本校准。

`grade` 对每个标准返回 `pass`、`fail`、`pending` 或 `na` 及原文依据；缺失、重复或证据为空均报错。`compare` 自动用两种顺序各评一次并映射回原始回答，方向相反或无法归并记为 `unstable`，不会强行选胜者。结果保留模型配置、尝试次数和提示摘要，不保存认证信息。该模块尚未接入运行器自动判分。

## 复核

打开命令打印的 `artifacts/eval-*` 目录。按 `manifest.json` 的 `selected` 核对 `summary.json` 与 `runs/<variant>/<case>/run-N.json` 是否齐全。`loading` 只判首轮，`manual` 和 `control` 不计自动触发率；重复次数表示每版本的独立运行次数。检查每轮 `failure`、`tools` 和 `reply`。请求或证据失败、当前版触发不符或工具读取失败会返回非零，即使后续读取成功也保留原错误；旧版的加载差异单独记录，不单独作为门禁失败。

退出码为零不代表语义通过。逐例按三维标准复核，另记新增约束、无依据默认值和跨项目污染。`review: pending` 表示运行器未评语义。对照组只比较回答，不要求加载技能。将典型失败和复测结论写入[Badcase 台账](../docs/badcases.md)，不修改原始批次。单次样本不能证明稳定性。
