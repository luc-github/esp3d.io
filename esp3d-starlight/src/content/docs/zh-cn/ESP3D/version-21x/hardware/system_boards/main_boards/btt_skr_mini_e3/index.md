---
title : "Bigtreetech skr mini 开发板"
description : "无可用插座"
---
这块开发板来自 Bigtreetech，并且经历过多次硬件版本修订；所有版本都仍然带有 TFT 排针，你可以从那里引出所需的 TX 和 RX。下面的接线是用 1.2 版板子制作的，但其他版本也同样适用；如果你需要你所用主板版本的准确原理图，可以查看 [Bigtreetech 的 github 仓库](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware)。

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)

TFT 接口在板子上有标注；接线时可以使用杜邦连接器，只要你的 ESP 带有预焊排针，就不需要任何焊接技巧。
注意：TFT 接口提供 5V 直流电，因此务必将其接到正确的 ESP 引脚上。

|    |   |
|-|-|
| 开发板引脚电压 | 3.3v |
| 开发板固件 | Marlin | 
| 开发板配置说明 | 在 marlin 配置文件中启用第二个串口 |
| ESP3D 配置说明 | 原始串口，无 SD |
