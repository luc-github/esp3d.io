---
title : "Placa Creality CR10 Ender 3"
description : "No hay enchufe disponible"
---
Para las impresoras CR-10 y Ender basadas en Sanguino deberá soldar en cualquiera de las vías marcadas con un círculo (también se puede hacer en la parte trasera de la placa) o en las patas del Arduino o ftdi. Conecte el TX de la placa al RX del Wemos D1 mini y el RX de la placa al TX del Wemos D1 mini. Los 5v y GND se encuentran en el conector de seis pines situado junto al conector de la LCD.
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

Dado que soldar puede resultar difícil porque los puntos de soldadura están muy juntos, otra opción es raspar el aislamiento de las pistas de la parte trasera y soldar allí. Tenga mucho cuidado de no raspar el plano de tierra circundante. Para ello necesita herramientas de raspado finas adecuadas. La imagen siguiente muestra una PCB de una Ender-2.

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| Tensión de los pines de la placa | 5v |
| Firmware de la placa | Marlin | 
| Nota de configuración de la placa | Ninguna, usa la misma serie que el puerto USB, así que no los utilice a la vez |
| Nota de configuración de ESP3D | Serie sin procesar, sin SD |
