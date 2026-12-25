---
title : "Anet 主板最高至 v1.5 和 1.7"
description :  "无可用插槽"
---

#### Anet 主板最高至 v1.5

* 步骤 1

您必须拆焊电阻 R52 和 R53——它们是零欧姆电阻，除了将 atmega 芯片直接连接到板载 USB 转 UART 转换器（CH340 芯片）之外没有其他用途。请务必非常小心——您肯定不希望损坏开发板。如果您没有把握——就不要动手。

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* 步骤 2

准备打印机的主板。它需要进行一项简单改动，且不会影响其之后的运行——只需在 J8 上焊接一个 3 针 × 2 排的排针，并按图所示添加 2 个跳线帽（或跳线）：

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* 步骤 3

按照引脚定义将 ESP 连接到 J3

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### 引脚定义

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Anet 主板 v1.7

与旧款主板不同，该主板不需要您拆除任何电阻。  
您必须从 9 号和 10 号引脚焊接两根导线，建议将它们连接到 J3 连接器的 1 号和 2 号引脚。  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| 主板引脚电压 | 5V |
| 主板固件 | Marlin | 
| 主板配置说明 | 无，它与 USB 端口使用同一串口，因此不要同时使用两者|
| ESP3D 配置说明 | 原始串口，无 SD |
