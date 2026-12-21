---
title : "Bigtreetech skr mini 開發板"
description : "沒有可用的插座"
---
此開發板來自 Bigtreetech，並經歷過多次硬體改版；所有版本都仍然配有 TFT 引腳排針，您可以從中取得所需的 TX 與 RX。下方的接線是以 1.2 版開發板為例，但其他改版也同樣適用；如果您需要您開發板版本的精確電路圖，可以查看 [Bigtreetech 的 github repository](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware)。

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)

TFT 連接器在開發板上已有標示；您可以使用杜邦接頭來完成接線，只要您的 ESP 已預焊排針，就不需要任何焊接技巧。
注意：TFT 連接器提供 5V 直流電，因此務必連接到正確的 ESP 引腳。

|    |   |
|-|-|
| 開發板引腳電壓 | 3.3v |
| 開發板韌體 | Marlin | 
| 開發板設定備註 | 在 Marlin 設定檔中啟用第二個序列埠 |
| ESP3D 設定備註 | Raw serial，無 SD |
