---
title : "Anet 開發板 v1.5 及 1.7 以前版本"
description :  "沒有可用的插座"
---

#### Anet 開發板 v1.5 以前版本

* 步驟 1

您必須拆焊電阻 R52 與 R53——它們是零歐姆電阻，除了將 atmega 晶片直接連接到板上的 USB 轉 UART 轉換器（CH340 晶片）之外，沒有其他用途。請非常小心地進行——您不會想損壞您的開發板。如果您沒有把握——就不要做。

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* 步驟 2

準備印表機的開發板。它只需要一個簡單的修改，之後不會影響其運作——只需在 J8 上焊上一個 3 針 x 2 排的公針座，並如圖片所示加上 2 個跳線帽（或跳線）：

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* 步驟 3

依照接腳定義將 ESP 連接到 J3

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### 接腳定義

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Anet 開發板 v1.7

與較舊的開發板不同，此開發板不需要您拆除任何電阻。  
您必須從第 9 與第 10 腳焊出兩條線，建議將它們連接到 J3 連接器的第 1 與第 2 腳。  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| 開發板接腳電壓 | 5V |
| 開發板韌體 | Marlin | 
| 開發板設定備註 | 無，它與 USB 連接埠使用相同的序列埠，因此不要同時使用兩者|
| ESP3D 設定備註 | 原始序列埠，無 SD |
