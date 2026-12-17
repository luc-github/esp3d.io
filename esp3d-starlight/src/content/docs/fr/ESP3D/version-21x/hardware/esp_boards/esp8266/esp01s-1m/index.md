---
title : "ESP01S 1M"
description : "ESP01S 1M"
---

## Spécifications
* ESP8266 au format ESP01 (8 broches, VCC/CH_DP reliées en interne) avec 1MB de mémoire flash, antenne céramique  

![image](/img/hardware/esp_boards/esp8266/esp01s-1m/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>Attention :</strong></p>
  Comme la flash ne fait que 1MB, l'OTA/Web Update ne sont pas possibles
</aside>


### Brochage

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
