---
title : "MKS GEN v1.2 bis 1.4 Board"
description : "Keine Buchse verfügbar"
---


Ein ESP12E mit dem Standard-Schaltplan, wobei die beiden Widerstände, die mit dem RX-Pin verbunden sind, durch eine 1N4148-Diode ersetzt werden, so wie bei dem Adafruit Huzzah Board.  

![step1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

Der ESP12E ist mit AUX1 verbunden

ESP12E RX ist mit dem Pin NEAR GND der oberen Reihe verbunden (im Pinout als TXD markiert.)  
ESP12E TX ist mit dem angrenzenden Pin am Ende der oberen Reihe verbunden (im Pinout als RXD markiert.)

![step2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| Spannung der Board-Pins | 5v |
| Board-Firmware | Marlin | 
| Hinweis zur Board-Konfiguration | Keine, es wird dieselbe serielle Schnittstelle wie der USB-Port verwendet, daher beide nicht gleichzeitig verwenden |
| Hinweis zur ESP3D-Konfiguration | Rohe serielle Schnittstelle, keine SD |
