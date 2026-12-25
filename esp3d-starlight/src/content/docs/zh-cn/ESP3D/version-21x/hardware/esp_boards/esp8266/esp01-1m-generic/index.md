---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## 规格
* ESP01 封装（8 引脚）的 ESP8266，配备 1MB 闪存和陶瓷天线

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>警告：</strong></p>
  由于闪存只有 1MB，无法进行 OTA/Web 更新
</aside>


<aside class="warning-panel">
  <p><strong>警告：</strong></p>
  这款 ESP01 无法直接用于 Bigtreetech 开发板，需要进行少量改动，将 VCC 引脚与 CH_PD 引脚短接
  ![bridge](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### 引脚定义

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
