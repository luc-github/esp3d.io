---
title : "MKS GEN v1.2 至 1.4 开发板"
description : "无可用插座"
---


采用标准原理图的 ESP12E，连接到 RX 引脚的两个电阻由一个 1N4148 二极管替代，与 Adafruit Huzzah 开发板的做法相同。  

![step1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

ESP12E 连接到 AUX1

ESP12E RX 连接到上排靠近 GND 的引脚（在引脚图上标记为 TXD。）  
ESP12E TX 连接到上排末端相邻的引脚（在引脚图上标记为 RXD。）

![step2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| 开发板引脚电压 | 5v |
| 开发板固件 | Marlin | 
| 开发板配置说明 | 无，它与 USB 端口共用同一串口，因此不要同时使用两者 |
| ESP3D 配置说明 | 原始串口，无 SD |
