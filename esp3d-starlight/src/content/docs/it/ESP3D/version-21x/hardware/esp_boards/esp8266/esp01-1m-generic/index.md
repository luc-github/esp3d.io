---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## Specifiche
* ESP8266 in formato ESP01 (8 pin) con 1MB di memoria flash, antenna ceramica 

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>Attenzione:</strong></p>
  Poiché la memoria flash è di soli 1MB, OTA/Web Update non sono possibili
</aside>


<aside class="warning-panel">
  <p><strong>Attenzione:</strong></p>
  Questo ESP01 non può essere usato così com'è sulle schede Bigtreetech: è necessario un piccolo intervento per ponticellare il pin VCC con il pin CH_PD
  ![ponte](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### Pinout

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
