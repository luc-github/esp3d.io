---
title : "Bigtreetech skr mini Board"
description : "Keine Buchse verfügbar"
---
Dieses Board stammt von Bigtreetech und hat mehrere Hardware-Revisionen durchlaufen; alle davon verfügen weiterhin über einen TFT-Pin-Header, an dem Sie das benötigte TX und RX abgreifen können. Die folgende Verdrahtung wurde mit einem 1.2 Board erstellt, gilt aber ebenso für die anderen Revisionen; falls Sie das genaue Schaltbild für Ihre Mainboard-Version benötigen, können Sie [das GitHub-Repository von Bigtreetech](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware) prüfen.

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)

Der TFT-Stecker ist auf dem Board beschriftet; für die Verdrahtung können Sie Dupont-Stecker verwenden, Sie benötigen keine Lötfähigkeiten, solange Ihr ESP mit vorgelöteten Headern ausgeliefert wird. 
Hinweis: Der TFT-Stecker stellt 5V DC bereit, stellen Sie also sicher, dass diese am richtigen ESP-Pin anliegen. 

|    |   |
|-|-|
| Spannung der Board-Pins | 3.3v |
| Board-Firmware | Marlin | 
| Hinweis zur Board-Konfiguration | Zweite serielle Schnittstelle in der Marlin-Konfigurationsdatei aktivieren |
| Hinweis zur ESP3D-Konfiguration | Rohe serielle Schnittstelle, keine SD |
