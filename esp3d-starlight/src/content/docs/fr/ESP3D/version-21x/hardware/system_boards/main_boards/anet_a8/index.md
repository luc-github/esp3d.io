---
title : "Cartes Anet jusqu'à la v1.5 et la 1.7"
description :  "Aucune prise disponible"
---

#### Cartes Anet jusqu'à la v1.5

* Étape 1

Vous devrez désouder les résistances R52 et R53 – ce sont des résistances de zéro ohm, qui ne servent à rien d'autre que de relier la puce atmega directement au convertisseur USB vers UART intégré à la carte (la puce CH340). Faites-le TRÈS délicatement – vous ne voulez pas endommager votre carte. Si vous ne vous sentez pas capable – ne le faites pas.

![step1](/img/hardware/system_boards/main_boards/anet_a8/image08-300x300.jpg)

* Étape 2

Préparez la carte mère de l'imprimante. Elle nécessite une simple modification, qui ne gêne pas son fonctionnement par la suite – il suffit de souder un connecteur mâle 3 broches x 2 rangées sur J8, et d'ajouter 2 jumpers (ou des fils de jumpers) comme indiqué sur la photo :

![step1](/img/hardware/system_boards/main_boards/anet_a8/image05-300x300.jpg)

* Étape 3

Connectez l'ESP à J3 en respectant le pinout

![step3](/img/hardware/system_boards/main_boards/anet_a8/image00-232x300.jpg?width=300px)


##### Pinout

|ESP|J3|
|:---:|:---:|
|Tx|Rx|
|Rx|Tx|
|GND|GND|
|VCC|3.3V|
|CH_PD|3.3V|


####  Cartes Anet v1.7

Contrairement aux anciennes cartes, cette carte ne nécessite le retrait d'aucune résistance.  
Vous devrez souder deux fils depuis le numéro 9 et le numéro 10 ; il est recommandé de les connecter aux broches 1 et 2 du connecteur J3.  

![step1](/img/hardware/system_boards/main_boards/anet_a8/board.jpg)

|    |   |
|-|-|
| Tension des broches de la carte | 5V |
| Firmware de la carte | Marlin | 
| Note de configuration de la carte | Aucune, elle utilise la même liaison série que le port USB, donc ne les utilisez pas ensemble|
| Note de configuration d'ESP3D | Série brute, pas de SD |
