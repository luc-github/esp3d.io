---
title : "Placa Bigtreetech skr mini"
description : "No hay socket disponible"
---
Esta placa es de Bigtreetech y ha pasado por varias revisiones de hardware; todas ellas siguen incluyendo un pin header TFT en el que se pueden tomar el TX y el RX necesarios. El cableado siguiente se ha realizado con una placa 1.2, pero lo mismo se aplica al resto de revisiones; si necesita el esquema exacto de su versión de placa base, puede consultar [el repositorio de github de Bigtreetech](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware).

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)
El conector TFT está etiquetado en la placa; puede usar conectores dupont para el cableado, no se necesitan conocimientos de soldadura siempre que su ESP venga con los pin headers ya soldados. 
Nota: el conector TFT proporciona 5V CC, así que asegúrese de suministrarlos en el pin correcto del ESP. 

|    |   |
|-|-|
| Tensión de los pines de la placa | 3.3v |
| Firmware de la placa | Marlin | 
| Nota de configuración de la placa | Habilitar el segundo puerto serie en el archivo de configuración de marlin |
| Nota de configuración de ESP3D | Raw serial, sin SD |
