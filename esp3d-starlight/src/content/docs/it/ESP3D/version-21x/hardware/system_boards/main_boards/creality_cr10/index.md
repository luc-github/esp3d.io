---
title : "Scheda Creality CR10 Ender 3"
description : "Nessuna presa disponibile"
---
Per le stampanti CR-10 ed Ender basate su Sanguino dovrai saldare su uno qualsiasi dei via cerchiati (si può fare anche sul retro della scheda) oppure sui piedini dell'Arduino o del FTDI. Collega TX della scheda a RX del Wemos D1 mini e RX della scheda a TX del Wemos D1 mini. 5v e GND si trovano nell'header a sei pin accanto al connettore LCD.
  
![step1](/img/hardware/system_boards/main_boards/creality_cr10/board.jpg?width=300px)

Poiché saldare potrebbe essere difficile perché i punti di saldatura sono molto vicini tra loro, un'altra opzione è rimuovere l'isolante dalle piste sul retro e saldare lì. Fai molta attenzione a non graffiare il piano di massa circostante. Per questo servono appropriati utensili fini per graffiare. L'immagine qui sotto mostra un PCB di un Ender-2.

![step2](/img/hardware/system_boards/main_boards/creality_cr10/traces.jpg?width=300px)


|    |   |
|-|-|
| Tensione dei pin della scheda | 5v |
| Firmware della scheda | Marlin | 
| Nota sulla configurazione della scheda | Nessuna, usa la stessa seriale della porta USB, quindi non usarle entrambe insieme |
| Nota sulla configurazione di ESP3D | Seriale grezza, nessuna SD |
