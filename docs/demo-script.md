# 演示视频录制提纲（尚未发布）

发布时在话题或简介完整保留 `#嘉立创EDA AI生态热身赛`。用未登录浏览器检查视频和公开仓库都能访问。展示当前版本与 `lceda-pro doctor`，不要展示凭据。

0. **准备**：先运行 `npm ci && npm run build`，再执行 `lceda-pro doctor`。
1. **用户与问题**：小型双层板开发者如何确认设计中的网络实际写入了 EDA，而不是仅看到 API 返回成功？说明 CLI 只支持有限的块和关键词。
2. **真实输入（T1）**：在仓库根目录运行下面命令。使用本次新建的目录，后续直接使用生成的规格，不切换到预制工程。

```bash
run=$(mktemp -d)
node dist/cli.js plan "一个 USB-C 供电的红色 LED 指示灯板" --out "$run/spec.json"
node dist/cli.js inspect "$run/spec.json"
node dist/cli.js compile "$run/spec.json" --out "$run/offline"
node dist/cli.js build "$run/spec.json" --out "$run/live"
```

3. **可核验结果（T2–T4）**：打开生成的 `.eprj3`，展示原理图和 PCB。对照 `design.json`、`netlist.enet`、`reload.json` 和 `build-report.json` 检查同一器件引脚。展示保存、重开、DRC、警告以及 `afterWrite` 格式错误，按实际结果说明。
4. **异常（T5）**：重新执行最后一条命令，展示非空目录拒绝写入，原工程仍在。再演示 README 中的不支持愿望，展示退出码。不要把重新构建称为增量改版。
5. **收尾**：按[目标验收表](../README.md#目标验收表)和最终立项目标逐项说明完成度、未验证项、复现命令。列出公开仓库版本与视频链接。未实际接入模型前，不演示或宣称模型能力。
