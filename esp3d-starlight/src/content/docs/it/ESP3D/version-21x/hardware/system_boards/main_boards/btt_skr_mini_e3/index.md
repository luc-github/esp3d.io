---
title : "Scheda Bigtreetech skr mini"
description : "Nessuna presa disponibile"
---
Questa scheda è di Bigtreetech ed è passata attraverso varie revisioni hardware; tutte presentano ancora un connettore a pin TFT, da cui puoi prelevare TX e RX necessari. Il cablaggio qui sotto è realizzato con una scheda 1.2, ma vale lo stesso anche per le altre revisioni; se ti serve lo schema esatto della versione della tua scheda principale, puoi consultare la [repository github di Bigtreetech](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware).

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)

Il connettore TFT è etichettato sulla scheda; per il cablaggio puoi usare connettori dupont, senza bisogno di competenze di saldatura, purché il tuo ESP sia fornito con pin header pre-saldati. 
Nota: il connettore TFT fornisce 5V CC, quindi assicurati di collegarli al pin corretto dell'ESP. 

|    |   |
|-|-|
| Tensione dei pin della scheda | 3.3v |
| Firmware della scheda | Marlin | 
| Nota sulla configurazione della scheda | Abilita la seconda porta seriale nel file di configurazione di marlin |
| Nota sulla configurazione di ESP3D | Seriale raw, nessuna SD |
