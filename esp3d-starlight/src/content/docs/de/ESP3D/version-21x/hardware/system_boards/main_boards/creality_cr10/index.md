---
title : "Board des Creality CR10 Ender 3"
description : "Keine Buchse verfügbar"
---
Für die auf Sanguino basierenden CR-10- und Ender-Drucker müssen Sie an einen der eingekreisten Vias löten (auch auf der Rückseite des Boards möglich) oder an die Beine des Arduino oder des ftdi. Verbinden Sie TX des Boards mit RX des Wemos D1 mini und RX des Boards mit TX des Wemos D1 mini. 5v und GND befinden sich am Sechsstift-Header neben dem LCD-Anschluss.
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

Da das Löten schwierig sein kann, weil die Lötstellen so eng beieinander liegen, ist eine andere Möglichkeit, die Isolierung der Leitbahnen auf der Rückseite abzuschaben und dort zu löten. Achten Sie besonders darauf, die umliegende Massefläche nicht abzuschaben. Dafür benötigen Sie geeignete feine Abschabwerkzeuge. Das Bild unten zeigt eine Ender-2-Leiterplatte.

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| Spannung der Board-Pins | 5v |
| Board-Firmware | Marlin | 
| Hinweis zur Board-Konfiguration | Keiner, es verwendet dieselbe serielle Schnittstelle wie der USB-Port, daher beide nicht gleichzeitig verwenden |
| Hinweis zur ESP3D-Konfiguration | Raw serial, keine SD |
