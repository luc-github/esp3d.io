---
title : "Carte Bigtreetech skr mini"
description : "Aucune prise disponible"
---
Cette carte provient de Bigtreetech et a connu plusieurs révisions matérielles; toutes disposent toujours d'un connecteur de broches TFT, qui est l'endroit où vous pouvez prélever les TX et RX nécessaires. Le câblage ci-dessous a été réalisé avec une carte en version 1.2, mais cela s'applique également aux autres révisions; si vous avez besoin du schéma exact de votre version de carte principale, vous pouvez consulter le [dépôt github de Bigtreetech](https://github.com/bigtreetech/BIGTREETECH-SKR-mini-E3/tree/master/hardware).

![step1](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/mini_12_board.jpg?width=300px)

![step2](/img/hardware/system_boards/main_boards/btt_skr_mini_e3/skr_mini_12_schematic.png?width=300px)

Le connecteur TFT est identifié sur la carte; vous pouvez utiliser des connecteurs dupont pour le câblage, aucune compétence en soudure n'est nécessaire tant que votre ESP est livré avec des connecteurs pré-soudés. 
Remarque : le connecteur TFT fournit du 5V en courant continu, veillez donc à appliquer cette tension sur la broche correcte de l'ESP. 

|    |   |
|-|-|
| Tension des broches de la carte | 3.3v |
| Firmware de la carte | Marlin | 
| Note de configuration de la carte | Activez le second port série dans le fichier de configuration marlin |
| Note de configuration ESP3D | Série brute, pas de SD |
