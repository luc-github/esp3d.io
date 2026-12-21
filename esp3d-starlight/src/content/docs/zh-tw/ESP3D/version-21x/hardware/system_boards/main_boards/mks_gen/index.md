---
title : "MKS GEN v1.2 至 1.4 開發板"
description : "沒有可用的插座"
---


使用標準電路圖的 ESP12E，連接到 RX 腳位的兩顆電阻會以 1N4148 二極體取代，就像 Adafruit Huzzah 開發板一樣。  

![步驟1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

ESP12E 連接到 AUX1

ESP12E RX 連接到上排靠近 GND 的腳位（腳位圖上標為 TXD。）  
ESP12E TX 連接到上排末端相鄰的腳位（腳位圖上標為 RXD。）

![步驟2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| 開發板腳位電壓 | 5v |
| 開發板韌體 | Marlin | 
| 開發板設定備註 | 無，它與 USB 連接埠使用相同的序列埠，因此不要同時使用兩者 |
| ESP3D 設定備註 | Raw serial，無 SD |
