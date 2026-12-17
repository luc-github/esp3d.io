---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## Spécifications
* ESP8266 au format ESP01 (8 broches) avec 1MB de mémoire flash, antenne céramique 

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>Avertissement :</strong></p>
  Comme la flash ne fait que 1MB, l'OTA et la mise à jour web ne sont pas possibles
</aside>


<aside class="warning-panel">
  <p><strong>Avertissement :</strong></p>
  Cet ESP01 ne peut pas être utilisé tel quel sur les cartes Bigtreetech, une petite modification est nécessaire pour relier la broche VCC à la broche CH_PD
  ![bridge](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### Brochage

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
