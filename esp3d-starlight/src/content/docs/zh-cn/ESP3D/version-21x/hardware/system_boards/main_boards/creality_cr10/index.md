---
title : "Creality CR10 Ender 3 主板"
description : "无可用插座"
---
对于基于 Sanguino 的 CR-10 和 Ender 打印机，您需要焊接到圈出的任意一个过孔（也可以在板的背面焊接），或者焊接到 Arduino 或 ftdi 的引脚上。将主板上的 TX 连接到 Wemos D1 mini 的 RX，主板上的 RX 连接到 Wemos D1 mini 的 TX。5v 和 GND 位于 LCD 连接器旁边的六针排针上。
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

由于焊点彼此之间非常接近，焊接可能比较困难，另一种选择是刮掉背面走线上的绝缘层，然后在那里焊接。请格外小心，不要刮到周围的接地层。这需要合适的精细刮削工具。下图展示的是一块 Ender-2 PCB。

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| 主板引脚电压 | 5v |
| 主板固件 | Marlin | 
| 主板配置说明 | 无，它与 USB 端口使用同一串口，因此不要同时使用两者 |
| ESP3D 配置说明 | 原始串口，无 SD |
