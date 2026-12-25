---
title : "Anycubic i3 mega - Trigorilla 8bit 开发板"
description : "没有可用的插座"
---
将 ESP12e 连接到 UART0。（致谢：[197-murdock](https://www.lesimprimantes3d.fr/forum/profile/197-murdock/)）。  
（绿色 = RX，蓝色 = TX）  
GND 可以从 AUX3 裸露接口取得。  

![step1](/img/hardware/system_boards/main_boards/anycubic_trigorilla/board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/anycubic_trigorilla/nodemcu.jpg?width=300px)

|    |   |
|-|-|
| 开发板引脚电压 | 5V |
| 开发板固件 | Marlin | 
| 开发板配置说明 | 无，它与 USB 端口共用同一路串口，因此不要同时使用两者 |
| ESP3D 配置说明 | 原始串口，无 SD |
