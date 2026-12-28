---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## Especificaciones
* ESP8266 en formato ESP01 (8 pines) con 1MB de memoria flash, antena cerámica 

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>Advertencia:</strong></p>
  Como la memoria flash es de solo 1MB, OTA/Web Update no son posibles
</aside>


<aside class="warning-panel">
  <p><strong>Advertencia:</strong></p>
  Este ESP01 no se puede usar en placas Bigtreetech tal cual; se necesita una pequeña modificación para puentear el pin VCC con el pin CH_PD
  ![bridge](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### Pinout

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
