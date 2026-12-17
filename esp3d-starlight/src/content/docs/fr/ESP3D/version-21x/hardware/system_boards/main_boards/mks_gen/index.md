---
title : "Carte MKS GEN v1.2 à 1.4"
description : "Aucune prise disponible"
---


Un ESP12E avec les schémas standard, les deux résistances connectées à la broche RX sont remplacées par une diode 1N4148, comme sur la carte Adafruit Huzzah.  

![step1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

L'ESP12E est connecté à l'AUX1

Le RX de l'ESP12E est connecté à la broche NEAR GND de la rangée supérieure (marquée TXD sur le pinout.)  
Le TX de l'ESP12E est connecté à la broche adjacente en bout de rangée supérieure (marquée RXD sur le pinout.)

![step2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| Tension des broches de la carte | 5v |
| Firmware de la carte | Marlin | 
| Note de configuration de la carte | Aucune, elle utilise la même série que le port USB, ne les utilisez donc pas ensemble |
| Note de configuration ESP3D | Série brute, pas de SD |
