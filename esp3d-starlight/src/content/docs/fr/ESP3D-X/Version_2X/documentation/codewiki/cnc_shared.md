---
title: "cnc_shared"
---

# cnc_shared

## Aperçu

Le module **cnc_shared** (`main/display/cnc/`) est la couche d'interface utilisateur CNC partagée du firmware du boîtier de commande. Il implémente tous les écrans et composants **communs aux trois cibles de firmware CNC prises en charge** — FluidNC, grblHAL et grbl — afin que les modules spécifiques au firmware ([fluidnc_module](fluidnc_module.md), [grbl_module](grbl_module.md), [grblhal_module](grblhal_module.md)) n'aient qu'à fournir leur comportement propre au protocole (analyse des états, dialectes de commandes, flux de travail fichiers/sondage).

Il contient :

- **Les écrans de l'application** (`screens/`) — l'interface destinée à l'opérateur : jogging, état en temps réel, macros, paramètres, informations et état du firmware
- **Le composant d'état du firmware** (`components/firmware_status.*`) — l'indicateur de connexion/d'état partagé, alimenté par le système de valeurs en temps réel
- **Les définitions partagées** — `esp3d_firmware_states.h` (l'énumération canonique des états machine, associée aux couleurs/libellés) et `esp3d_system_translations_defs.inc` (traductions des écrans)
- **Les ressources par résolution** (`res_320_240/`, `res_480_272/`, `res_480_320/`, `res_800_480/`) — polices, images et constantes de mise en page pour chaque taille d'écran prise en charge

> **Module parent :** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — cnc_shared s'appuie sur le framework d'écrans générique ([ui_core](ui_core.md), [ui_components](ui_components.md)) et sur les composants réutilisables qu'il fournit (boutons virtuels, menu circulaire, menus en liste, boîtes de messages).

---

## Aperçu de l'architecture

```mermaid
flowchart TD
    MAIN["main_screen\ncarrefour de navigation (menu circulaire)"]
    JOG["jog_screen\njogging multi-axes"]
    STATUS["status_screen\nétat machine en temps réel"]
    MACROS["macros_screen + macro_manager\nmacros G-code utilisateur"]
    SETTINGS["settings_screen + settings_list_screen\nparamètres du firmware"]
    INFO["information_screen\ninformations système"]
    FWSTAT["firmware_status component\nindicateur de connexion et d'état"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"retour d'état / de connexion"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["modules spécifiques au firmware"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"commandes / requêtes"| FW
    FW -->|"rapports d'état analysés"| FWSTAT
```

---

## Sous-modules

### [firmware_status](firmware_status.md) — Composant d'état du firmware

Le composant partagé (`components/firmware_status.*`) qui suit l'état du firmware CNC connecté — cycle de vie de la connexion, énumération des états machine (`esp3d_firmware_states.h`) et indicateur visuel d'état réutilisé sur tous les écrans. Il normalise ce que renvoie chaque cible de firmware afin que l'interface réagisse de façon identique, que la machine fonctionne sous FluidNC, grblHAL ou grbl.

### [status_screen](status_screen.md) — Écran d'état en temps réel

La vue en direct de la machine pour l'opérateur : positions des axes (coordonnées pièce/machine), overrides d'avance et de broche, état actif et progression du travail en cours. Il s'abonne au système de valeurs en temps réel et se met donc à jour en continu au fur et à mesure que les rapports d'état arrivent du firmware — aucune boucle d'interrogation dans l'interface elle-même.

### [jog_screen](jog_screen.md) — Écran de jogging

Interface de jogging multi-axes : sélection de l'axe, pas de distance de jogging, déplacements continus ou incrémentaux et commandes de vitesse. Conçue pour être pilotée à la fois par le toucher (boutons virtuels) et par l'encodeur rotatif/les boutons physiques des cartes qui en disposent, avec une émulation des saisies à l'écran sur les cartes uniquement tactiles.

### [macro_system](macro_system.md) — Système de macros

Macros G-code définies par l'utilisateur : `macro_manager.*` gère le stockage et l'exécution des séquences de macros nommées, et `macros_screen.*` fournit l'interface en menu de liste pour les parcourir, les lancer et les gérer. Les macros sont envoyées au firmware par le même pipeline de commandes que les saisies manuelles.

### [settings](settings.md) — Écrans de paramètres

Gestion des paramètres du firmware : `settings_screen.*` pour l'édition individuelle d'un paramètre (avec validation) et `settings_list_screen.*` pour parcourir l'ensemble de la table des paramètres exposée par le firmware (par exemple via la commande `ESP400` sur les cibles de type ESP3D). Les valeurs sont lues à l'entrée dans l'écran, puis réécrites via le transport actif.

### [navigation_screens](navigation_screens.md) — Écrans de navigation et d'information

Le socle de navigation : `main_screen.*` — le centre affiché après le démarrage, depuis lequel tous les écrans fonctionnels sont atteints (menu circulaire) — et `information_screen.*`, qui affiche les informations système et firmware (versions, adresses IP, options de compilation).

---

## Relation avec les modules spécifiques au firmware

cnc_shared ne contient volontairement **aucune logique de protocole**. La mise en forme des commandes, l'analyse des rapports d'état, le transfert de fichiers, le sondage et les flux de travail de changement d'outil se trouvent dans les modules propres à chaque cible :

- [fluidnc_module](fluidnc_module.md) — cible FluidNC (`main/display/cnc/fluidnc/`)
- [grbl_module](grbl_module.md) — cible grbl (`main/display/cnc/grbl/`)
- [grblhal_module](grblhal_module.md) — cible grblHAL (`main/display/cnc/grblhal/`)

Les écrans partagés émettent des commandes et consomment les états par l'intermédiaire des couches communes de traitement G-code et de transport client (voir [gcode_host](gcode_host.md) et [Communication_Transports](Communication_Transports.md)), ce qui permet à une seule implémentation d'écran de servir les trois dialectes de firmware.


## Documents de conception (dépôt)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
