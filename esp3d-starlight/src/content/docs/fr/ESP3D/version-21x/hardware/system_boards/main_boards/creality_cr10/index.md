---
title : "Carte Creality CR10 Ender 3"
description : "Aucune prise disponible"
---
Pour les imprimantes CR-10 et Ender basées sur Sanguino, vous devrez souder sur l'un des via cerclés (cela peut aussi se faire au dos de la carte), ou sur les pattes de l'Arduino ou du ftdi. Connectez TX de la carte à RX du Wemos D1 mini et RX de la carte à TX du Wemos D1 mini. Le 5v et le GND se trouvent sur le connecteur à six broches situé à côté du connecteur LCD.
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

Comme la soudure peut être difficile car les points de soudure sont très proches les uns des autres, une autre option consiste à gratter l'isolant des pistes au dos de la carte et à souder à cet endroit. Faites très attention à ne pas gratter le plan de masse environnant. Il vous faut pour cela des outils de grattage fins adaptés. L'image ci-dessous montre un PCB d'Ender-2.

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| Tension des broches de la carte | 5v |
| Firmware de la carte | Marlin | 
| Note de configuration de la carte | Aucune, elle utilise la même série que le port USB, ne les utilisez donc pas ensemble |
| Note de configuration ESP3D | Série brute, pas de SD |
