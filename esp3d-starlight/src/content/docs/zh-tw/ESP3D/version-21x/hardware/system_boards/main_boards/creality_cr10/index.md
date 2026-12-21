---
title : "Creality CR10 Ender 3 開發板"
description : "沒有可用的插座"
---
對於採用 Sanguino 的 CR-10 與 Ender 印表機，您需要焊接到任何一個被圈起來的過孔（也可以在開發板背面焊接），或是焊接到 Arduino 或 ftdi 的接腳。將開發板的 TX 連接到 Wemos D1 mini 的 RX，並將開發板的 RX 連接到 Wemos D1 mini 的 TX。5v 與 GND 位於 LCD 連接器旁的六針排針上。
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

由於焊點彼此非常接近，焊接可能相當困難，另一個做法是刮除背面線路上的絕緣層，然後在該處焊接。要格外小心，不要刮到周圍的地平面。您需要合適的精細刮除工具。下圖顯示的是 Ender-2 的 PCB。

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| 開發板接腳電壓 | 5v |
| 開發板韌體 | Marlin | 
| 開發板設定備註 | 無，它與 USB 連接埠使用相同的序列埠，因此不要同時使用兩者 |
| ESP3D 設定備註 | 原始序列埠，無 SD |
