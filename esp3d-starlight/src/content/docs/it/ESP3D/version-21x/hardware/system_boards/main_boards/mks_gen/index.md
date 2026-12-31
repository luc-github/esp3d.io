---
title : "Scheda MKS GEN v1.2 to 1.4"
description : "Nessuna presa disponibile"
---


Un ESP12E con gli schemi standard, i due resistori collegati al pin RX sono sostituiti da un diodo 1N4148, come nella scheda Adafruit Huzzah.  

![step1](/img/hardware/system_boards/main_boards/mks_gen/wires.png?width=300px)

ESP12E è collegato ad AUX1

Il RX di ESP12E è collegato al pin VICINO a GND della fila superiore (contrassegnato TXD nello schema dei pin.)  
Il TX di ESP12E è collegato al pin adiacente in fondo alla fila superiore (contrassegnato RXD nello schema dei pin.)

![step2](/img/hardware/system_boards/main_boards/mks_gen/board.png?width=300px)


|    |   |
|-|-|
| Tensione dei pin della scheda | 5v |
| Firmware della scheda | Marlin | 
| Nota sulla configurazione della scheda | Nessuna, usa la stessa seriale della porta USB, quindi non usarle entrambe insieme |
| Nota sulla configurazione di ESP3D | Seriale raw, nessuna SD |
