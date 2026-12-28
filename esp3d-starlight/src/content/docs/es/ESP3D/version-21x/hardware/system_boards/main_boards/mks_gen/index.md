---
title : "Placa MKS GEN v1.2 a 1.4"
description : "Sin socket disponible"
---


Un ESP12E con los esquemas estándar, las dos resistencias conectadas al pin RX se sustituyen por un un diodo 1N4148, como en la placa Adafruit Huzzah.  

![step1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

El ESP12E se conecta a AUX1

El RX del ESP12E se conecta al pin NEAR GND de la fila superior (marcado TXD en el pinout.)  
El TX del ESP12E se conecta al pin adyacente del extremo de la fila superior (marcado RXD en el pinout.)

![step2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| Tensión de los pines de la placa | 5v |
| Firmware de la placa | Marlin | 
| Nota de configuración de la placa | Ninguna, usa el mismo puerto serie que el puerto USB, así que no los use a la vez |
| Nota de configuración de ESP3D | Serie sin procesar, sin SD |
