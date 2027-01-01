# usb-c-power 来源卡

状态：部分核实（连接器机械图已核实；USB-IF 条款、外壳接地与 ESD 策略待确认）

## 已记录来源

| 来源 | 核实内容 | 链接与日期 |
|---|---|---|
| LCSC 产品页 C165948 | 厂商 Korean Hroparts Elec，型号 `TYPE-C-31-M-12`，16 个触点，SMD 直角连接器，页面标称 20 V、5 A、-30~+80°C | <https://www.lcsc.com/product-detail/C165948.html>（2026-12-31 查阅） |
| USB-IF 文档页 | 页面标题为“USB Type-C Cable and Connector Specification Release 2.5”，提供规范 ZIP 下载 | <https://www.usb.org/document-library/usb-type-cr-cable-and-connector-specification-revision-21>（2026-12-31 查阅） |
| 本地官方 EDA 几何缓存 | `C165948` 的官方库名称、封装焊盘和圆形机械孔；1–4 号焊盘为椭圆焊盘，当前功能块将其标为 NC | [geometry-cache.json](../../src/geometry-cache.json) |
| 连接器数据手册 | 经 LCSC 页面取得机械图 PDF（1 页，PDF 元数据 ModDate 2022-05-25，AutoCAD 2014）：16 触点引脚表包含 A1/B12 GND、A4/B9 VBUS、A5 CC1、B5 CC2 等；图中另有 4 个与信号触点分开的椭圆固定/外壳焊盘，但机械图未给出这 4 个焊盘的电气定义 | <https://datasheet.lcsc.com/datasheet/pdf/9e56b777c022540fcce7c7f67825f55e.pdf?productCode=C165948>（2026-12-31 查阅） |


## 当前受控决定

截至 2027-01-01：

- J1 的 1–4 号椭圆焊盘继续设为 `NC`。连接器数据手册没有给出它们的电气定义，项目也没有选定成熟的 USB-C 外壳接地/ESD 参考方案；不能凭常见做法直接改成 GND。
- 当前 `usb-c-power` 块不冒充带 ESD/TVS 保护的设计。若增加保护器件，应先找到官方应用笔记/参考设计，核实器件和封装后作为独立功能块变更。
- 当前指示灯工程的真实 DRC/回读结果不能证明外壳、ESD 或长期可靠性；这一限制保留在来源卡中。

## ESD 候选器件（尚未采用）

查到 ST 的 USBLC6-2SC6（LCSC 编号 `C7519`，数据手册 DS4260 Rev 7，2021-12）：

- 资料描述：保护两条 I/O 线和 VBUS，SOT23-6L，VBUS 工作电压 5.25 V，I/O-GND 电容 3.5 pF max，IEC 61000-4-2 level 4；
- 引脚图：I/O1 = pin 1/6，GND = pin 2，I/O2 = pin 3/4，VBUS = pin 5；
- 原厂典型应用图针对 USB 2.0 的 D+/D− 和 VBUS，并不是专门针对 USB-C CC1/CC2 的参考接法。

Pi 提取草稿（已通过 `wishboard reference` 校验，`status: extracted`，未人工复核）：[usblc6-2-esd.json](usblc6-2-esd.json)。草稿记录还保留了数据手册第 1 页和第 2 页接触放电数值不一致的问题。

因此当前只把它记录为候选器件，不直接加入 `usb-c-power` 功能块：需要先确认用 I/O1/I/O2 保护 CC1/CC2 的接法、LCSC/嘉立创 EDA 官方库封装是否可用，以及外壳焊盘是否另作接地处理。未完成这些核实前不修改 BOM。

## 当前功能块接法

```text
A4B9, B4A9 -> VBUS
A1B12, B1A12 -> GND
A5 (CC1) -> 5.1k -> GND
B5 (CC2) -> 5.1k -> GND
VBUS -> 10uF -> GND
数据脚及其余触点为 NC
1–4 号焊盘为 NC
```

当前实现见 [src/blocks.ts](../../src/blocks.ts) 的 `usb-c-power`。

## 审查结论

- CC1/CC2 独立 5.1 kΩ 下拉的结构符合常见 USB-C 5 V 受电端做法；仍需取得 USB-IF 正式规范并定位具体条款后才能关闭来源审核。
- 官方 EDA 封装中的 J1 1–4 号椭圆焊盘对应机械图中的 4 个固定/外壳焊盘，不属于 16 个信号触点表。机械图没有规定它们是否接地；当前功能块继续设为 NC，等待 ESD/外壳参考方案决定，不能据此断言安全或正确。
- 当前块没有 TVS/ESD 或过流保护器件；对仅作演示的小型指示板可作为限制记录，不能称为完整接口保护设计。
- `10uF_C15415` 的额定电压、介质和 5 V 直流偏置尚未核实；当前只能确认它是官方库中有符号和封装的电容，不能确认其适用性。
- 本轮真实 EDA 构建通过 DRC/回读，但保存后仍有已知格式错误，且这些检查不验证外壳、ESD 或连接器极性。

## 待办

1. 已取得 `TYPE-C-31-M-12` 机械图 PDF；后续需要结合结构/ESD 参考设计决定 1–4 号外壳焊盘接地或保留 NC。
2. 下载并记录 USB-IF Release 2.5 中 sink CC/Rd 和 VBUS 相关条款。
3. 为 5 V 小电流输入选择成熟 ESD/外壳参考做法，或明确记录“不支持保护评估”。
4. 补全 `C15415` 和 `C165948` 的器件数据手册引用后，重新更新本卡状态。
