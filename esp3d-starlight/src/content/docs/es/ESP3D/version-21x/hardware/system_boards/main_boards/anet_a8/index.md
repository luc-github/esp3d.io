---
title : "Placas Anet hasta v1.5 y 1.7"
description :  "No hay ningún socket disponible"
---

#### Placas Anet hasta v1.5

* Paso 1

Deberá desoldar las resistencias R52 y R53: son resistencias de cero ohmios y no sirven para otro fin que conectar el chip atmega directamente al conversor USB a UART de la placa (el chip CH340). Hágalo con MUCHO cuidado: no querrá dañar su placa. Si no se siente seguro, no lo haga.

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* Paso 2

Prepare la placa base de la impresora. Requiere una modificación sencilla que no interfiere con su funcionamiento posterior: simplemente suelde un cabezal de pines macho de 3 pines x 2 filas en J8 y añada 2 jumpers (o cables jumper) como se muestra en la imagen:

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* Paso 3

Conecte el ESP a J3 respetando la asignación de pines

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### Asignación de pines

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Placas Anet v1.7

A diferencia de las placas más antiguas, esta placa no requiere retirar ninguna resistencia.  
Deberá soldar dos cables desde el número 9 y el número 10; se recomienda conectarlos a los pines 1 y 2 del conector J3.  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| Tensión de los pines de la placa | 5V |
| Firmware de la placa | Marlin | 
| Nota de configuración de la placa | Ninguna, utiliza el mismo puerto serie que el puerto USB, así que no los utilice a la vez|
| Nota de configuración de ESP3D | Serie cruda, sin SD |
