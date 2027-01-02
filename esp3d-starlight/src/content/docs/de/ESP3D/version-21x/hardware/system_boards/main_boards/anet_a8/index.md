---
title : "Anet-Boards bis v1.5 und 1.7"
description :  "Keine Buchse verfügbar"
---

#### Anet-Boards bis v1.5

* Schritt 1

Sie müssen die Widerstände R52 und R53 auslöten – es handelt sich um Nullohm-Widerstände, die keinen anderen Zweck haben, als den atmega-Chip direkt mit dem onboard USB-zu-UART-Wandler (dem CH340-Chip) zu verbinden. Gehen Sie SEHR vorsichtig vor – Sie wollen Ihr Board nicht beschädigen. Wenn Sie sich nicht sicher fühlen – machen Sie es nicht.

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* Schritt 2

Bereiten Sie die Hauptplatine des Druckers vor. Sie erfordert eine einfache Änderung, die seinen Betrieb danach nicht beeinträchtigt – löten Sie einfach eine Pinleiste mit 3 Pins x 2 Reihen auf J8 auf und setzen Sie 2 Jumper (oder Jumper-Kabel) auf, wie auf dem Bild zu sehen:

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* Schritt 3

Verbinden Sie den ESP mit J3 entsprechend der Pinbelegung

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### Pinbelegung

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Anet-Boards v1.7

Anders als bei älteren Boards müssen Sie bei diesem Board keine Widerstände entfernen.  
Sie müssen zwei Drähte von Nummer 9 und Nummer 10 anlöten; empfohlen wird, diese mit Pin 1 und 2 des J3-Connectors zu verbinden.  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| Spannung der Board-Pins | 5V |
| Board-Firmware | Marlin | 
| Hinweis zur Board-Konfiguration | Keiner, es wird dieselbe serielle Schnittstelle wie der USB-Port verwendet, verwenden Sie beide also nicht gleichzeitig|
| Hinweis zur ESP3D-Konfiguration | Rohe serielle Schnittstelle, keine SD |
