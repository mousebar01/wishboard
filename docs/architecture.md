# 为什么把设计计算与工程写入分开

同一份规格和几何缓存可以离线重算。客户端写入则会产生新的文档 ID，还可能拆分走线。WishBoard 在调用编辑器前确定布局和布线，把重开后的结果与设计对照，不依赖截图或 API 调用次数。

## 三种数据

| 数据 | 来源 | 用途 |
|---|---|---|
| WishSpec | 人工编写或规则规划器输出 | 描述功能块、参数、板框和布局提示 |
| `geometry-cache.json` | 官方系统库 API 和封装源码的结构化摘录 | 提供器件名、局部引脚、焊盘与圆形开孔，不是实时库查询 |
| `design.json` | 本地编译器和布线器 | 固定本次要写入的器件、网络、位置和铜线。它不能证明工程已保存 |

## 从输入到回读

1. [CLI](../src/cli.ts) 是薄启动入口，加载 `dist/` 中由 `npm run build` 编译出的 JavaScript。命令交给[规划器](../src/wish.ts)或直接读取 [WishSpec](blocks.md)。当前没有模型服务或常驻进程。
2. [编译器](../src/compiler.ts) 根据[功能块](../src/blocks.ts)分配位号和局部网络。它用[库缓存](../src/library.ts)核对器件名，再将封装局部坐标旋转、平移至板上。[布线器](../src/router.ts) 在两层网格上用 A* 寻路。
3. [构建器](../src/build.ts) 调用[官方 CLI 适配器](../src/eprj3.ts)生成新工程骨架并检查格式。[编辑器脚本](../src/client-scripts.ts) 在第一个会话写原理图，第二个会话执行 `importChanges` 并写 PCB。每个阶段保存后关闭会话。
4. 第三个会话重新打开工程，读取 PCB、运行官方检查，再激活原理图页检查并导出网表。Node 侧执行[回读对账](verification.md)。

## 构建与产物

`src/*.ts` 是源码，`npm run build` 按 `tsconfig.json` 输出到 `dist/`（不入库）。`package.json` 的 `bin` 指向编译产物 `dist/cli.js`。CLI 只依赖 Node 内置模块；`typescript` 与 `@types/node` 是开发依赖。官方库的几何数据由 `lib refresh` 校验后写入 `src/geometry-cache.json`。

## 为什么先检查器件名

早期的 10 µF 电容按 `10UF` 放置，实际选到的符号引脚朝左右。缓存中 `10uF_C15415` 的引脚朝上下。导线写入成功，焊盘网络却为空。因此编译器在写入前比对名称，重开后再查每个焊盘的网络。名称一致仍不能证明库版本和实物一致。
