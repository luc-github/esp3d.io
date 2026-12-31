---
title : "Schede Anet fino alla v1.5 e alla 1.7"
description :  "Nessuna presa disponibile"
---

#### Schede Anet fino alla v1.5

* Passo 1

Dovrai dissaldare le resistenze R52 e R53 – sono resistenze da zero ohm e non servono ad altro che collegare il chip atmega direttamente al convertitore USB-UART presente sulla scheda (il chip CH340). Fallo CON MOLTA attenzione – non vuoi danneggiare la scheda. Se non te la senti – non farlo.

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* Passo 2

Prepara la scheda madre della stampante. Richiede una semplice modifica che non interferisce con il suo funzionamento successivo – basta saldere un header maschio a 3 pin x 2 righe su J8 e aggiungere 2 jumper (o cavetti jumper) come mostrato nell'immagine:

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* Passo 3

Collega l'ESP a J3 rispettando il pinout

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### Pinout

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Schede Anet v1.7

A differenza delle schede più vecchie, questa scheda non richiede di rimuovere alcuna resistenza.  
Dovrai saldere due fili dal numero 9 e dal numero 10; è consigliabile collegarli al pin 1 e al pin 2 del connettore J3.  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| Tensione dei pin della scheda | 5V |
| Firmware della scheda | Marlin | 
| Nota sulla configurazione della scheda | Nessuna, usa la stessa seriale della porta USB, quindi non usarle entrambe insieme|
| Nota sulla configurazione di ESP3D | Raw serial, nessuna SD |
