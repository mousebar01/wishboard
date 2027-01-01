# 如何判断工程检查是否通过

先确认本次 `build` 退出码为 0。打开本次输出目录中的 `build-report.json`，核对 `status: "passed"`、`verification.liveVerified: true` 和空的 `failedStages`。缺报告、命令中断或只完成离线编译都不能算现场通过。

## 实测限制

2026-12-29 的三个案例都能保存并重开。打开前的骨架格式检查通过，但**客户端保存后的文件没有通过格式检查**。`formatValidate.afterWrite` 与官方 DRC 是独立结果，不能互相抵消。

| 案例 | 保存后原理图格式错误 | 保存后 PCB 格式错误 | 原理图 DRC 警告 |
|---|---:|---:|---|
| USB-C 指示灯 | 110 | 4 | 无 |
| TP4056 充电板 | 121 | 4 | 无 |
| 555 呼吸灯 | 121 | 4 | C6 `ATTRMATCHCODE` |

已观察到 `ATTR` 和 `PRIMITIVE` 缺字段。报告单列这些错误，不把它们当作打开前的骨架错误。不能由此推断所有错误都无害。

未验证电池保护、热设计、插拔空间、实际呼吸效果或可制造性。使用 555 方案前还须核对单节电池的电压范围能否满足具体 NE555 的供电要求。`live-verified` 只描述本页所列检查，不代表硬件安全或可投产。

## 按失败阶段排查

| 阶段 | 先查什么 | 通过条件 |
|---|---|---|
| 编译和布线 | `route-report.json` 的 `failures` | 无路由失败。网格逃逸异常可能直接退出，没有报告 |
| 骨架 | `formatValidate.skeleton` | `.ecfg`、`.esch2`、`.epcb2` 的官方格式校验均通过 |
| 原理图与 PCB 写入 | `stages.schematic`、`stages.pcb` | 核对写入错误、原理图导入和板框创建。两次保存都必须明确返回布尔 `true` |
| 重开 | `stages.reload`、`reload.json` | 文档 ID 与新工程一致，回读无异常 |
| 设计差异 | `readback` 中失败项的 `mismatches` 或计数 | 下表五项均为 `pass:true` |
| 官方检查 | `checks.pcbDrc`、`checks.schDrc` | 详细结果可读，PCB 违规为 0，原理图错误为 0。原理图警告单列，不作为错误 |

只从重开的会话取验收结果。曾观察到同一工程在写入会话和新会话中的 Connection Error 数量不同。报告统计分组中的叶子违规，不把分组数当作错误数，也不把单个布尔值当作详细结果。

## 五项回读的范围

| `readback` 字段 | 实际比较 | 不能证明 |
|---|---|---|
| `components` | 位号、位置、旋转、焊盘网络，NC 预期为空 | 实物选型和封装完全正确 |
| `tracks` | 按网络和铜层比较总长度。容差取 1.5 mil 和预期长度 0.5% 中较大值，允许客户端合并重叠短段 | 逐段路径和线宽一致 |
| `vias` | 每个网络的过孔数量 | 孔径和位置一致 |
| `outline` | 第 11 层存在板框折线 | 板框尺寸正确且闭合 |
| `netlist` | 设计器件和引脚网络与 `netlist.enet` 的 `pinInfoMap` 双向一致；额外器件或额外引脚也算不匹配 | 电路工作点、性能或电池安全 |

## 复核批次证据

`source-only` 不能证明离线检查通过。`offline-verified` 不能证明现场通过。单独的 `compile` 不生成现场报告。

`reload.json` 保存第三阶段返回的对象，含走线与过孔汇总、详细 DRC 和网表文本。它不是所有图元的无损备份。

`manifest.json` 记录本次命令、Node 版本、TypeScript 源码、编译产物 `dist/`、构建配置、规格和部分产物的文件字节摘要。报告内的 `integrity.digest` 针对去掉 `integrity` 后的 `JSON.stringify` 内容，`reloadDigest` 针对回读对象的 `JSON.stringify` 内容。两者都不是数字签名。

批次目录默认不入库。对外分享前检查路径、工程标识和网表内容。不要把旧批次的结论用于新版本。
