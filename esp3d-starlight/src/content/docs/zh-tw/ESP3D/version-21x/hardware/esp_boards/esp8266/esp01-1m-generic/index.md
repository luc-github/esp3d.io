---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## 規格
* ESP01 格式（8 接腳）的 ESP8266，具備 1MB 燒錄記憶體與陶瓷天線

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>警告：</strong></p>
  由於燒錄記憶體僅有 1MB，因此無法使用 OTA／網頁更新
</aside>


<aside class="warning-panel">
  <p><strong>警告：</strong></p>
  此 ESP01 無法直接用於 Bigtreetech 開發板，需要進行小幅修改，將 VCC 接腳與 CH_PD 接腳跨接
  ![bridge](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### 接腳定義

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
