---
title : "ESP01 1M Generic"
description : "ESP01 1M Generic Black"
---

## Spezifikationen
* ESP8266 im ESP01-Format (8 Pins) mit 1MB Flash-Speicher, keramische Antenne 

![image](/img/hardware/esp_boards/esp8266/esp01-1m-generic/front.png?width=400px)

<aside class="warning-panel">
  <p><strong>Warnung:</strong></p>
  Da der Flash-Speicher nur 1MB beträgt, sind OTA/Web-Update nicht möglich
</aside>


<aside class="warning-panel">
  <p><strong>Warnung:</strong></p>
  Dieses ESP01 kann so nicht auf Bigtreetech-Boards verwendet werden; eine kleine Nacharbeit ist necessary, um den VCC-Pin mit dem CH_PD-Pin zu überbrücken
  ![bridge](/img/hardware/esp_boards/esp8266/esp01-1m-generic/bridge.png?width=400px)
</aside>



### Pinbelegung

| 1 | 2 | 3 | 4 |
|:-:|:-:|:-:|:-:|
|GND|IO02|IO0|RXD|
|TXD|CH_PD|RESET|VCC|
