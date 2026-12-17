---
title: "Système de build et drapeaux de fonctionnalités"
---

# Système de build et drapeaux de fonctionnalités
Fichiers sources pertinents

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## Objet et périmètre

Ce document décrit le système de build basé sur CMake et les drapeaux de fonctionnalités de compilation utilisés dans le firmware du boîtier de commande PiBot CNC Pendant. Il couvre la stratégie de configuration multi-niveaux (carte, mémoire, radio et firmware cible), le modèle de dépendance entre les composants et la manière dont les drapeaux de préprocesseur sont utilisés pour optimiser le binaire en fonction des capacités matérielles et des contraintes de mémoire spécifiques.

---

## Architecture du système de build

Le firmware utilise une structure CMake sophistiquée construite au-dessus du système de build ESP-IDF. Il automatise la sélection des configurations de carte, des tailles de mémoire et des firmwares CNC cibles.

### Hiérarchie de configuration

Le processus de build suit un ordre de résolution précis défini dans le `CMakeLists.txt` racine :

1. Sélection du matériel : définit la carte physique (par exemple `ESP32_PIBOT_CNC_PENDANT_V1`). [CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Taille de la flash et de la PSRAM : configure les tables de partition et le dimensionnement des tampons au niveau de l'application. [CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. Firmware cible : définit le dialecte G-code et la disposition de l'interface (FluidNC, grblHAL, Marlin, etc.). [CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. Services de communication : active/désactive la série, l'USB, le WiFi ou le Bluetooth. [CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### Configuration spécifique à la carte

Chaque carte possède un répertoire dédié (par exemple `boards/pibot_pendant_v1_0/`) contenant un fichier `board_config.cmake`. Ce fichier impose les valeurs par défaut propres au matériel :

- Sélection de la configuration SDK : choisit dynamiquement la variante de `sdkconfig` en fonction de la taille de la mémoire et de la pile radio. Pour la carte PiBot, le WiFi et le BT sont mutuellement exclusifs en raison de l'absence de PSRAM. [boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- Valeurs par défaut matérielles : impose `TFT_UI_SERVICE`, `SD_CARD_SERVICE` et les drapeaux d'entrée matériel (`HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) à `ON`. [boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- Résolution et disposition : définit `RESOLUTION_SCREEN` (par exemple `res_320_240`) et désactive la rotation dynamique pour optimiser les performances de LVGL. [boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

Sources : [CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## Drapeaux de fonctionnalités et macros de préprocesseur

Les drapeaux de fonctionnalités sont mappés des variables CMake `OPTION` vers les macros de préprocesseur C++ dans `cmake/features.cmake`. Ces drapeaux permettent au compilateur de retirer le code inutilisé, ce qui réduit l'empreinte en flash et en RAM.

### Logique de mappage (espace des entités de code)

| Option CMake | Macro de préprocesseur | Fonctionnalité impactée |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | Active LVGL, UIManager et la pile Screen. [cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | Active les pilotes du contrôleur tactile. [cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Active le support de l'encodeur rotatif basé sur PCNT. [cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | Active la pile réseau et les clients basés sur le WiFi. [cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | Active Bluetooth Classic (SPP) et le BLE. [cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Active le client TCP pour le CNC-over-IP. [cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | Désactive tous les journaux de développement et les instantanés. [cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### Spécialisation du firmware cible

Le fichier `cmake/features.cmake` gère l'injection de chemins d'inclusion en fonction des drapeaux `TARGET_FW_*`. Cela garantit que seuls les analyseurs G-code et les composants d'interface pertinents pour le contrôleur CNC choisi (par exemple FluidNC) sont visibles par le compilateur. [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

Sources : [cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Dépendance entre les composants et gestion des sources

Le fichier `main/CMakeLists.txt` agit comme un manifeste dynamique : il ajoute les répertoires de sources à la liste `SOURCES` uniquement si les drapeaux de fonctionnalités correspondants sont activés.

### Diagramme d'inclusion dynamique des sources

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["Sources principales (core, core/commands, modules/gcode_host, modules/values)"]
    subgraph subGraph0 ["Modules conditionnels"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd or telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

Sources : [main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## Vérifications de cohérence du build

Pour empêcher les combinaisons matériel/logicielles invalides, `cmake/sanity_check.cmake` effectue des validations lors de la phase de génération.

### Règles d'incompatibilité

- WiFi contre Bluetooth : mutuellement exclusifs sur les cartes sans PSRAM (comme le PiBot Pendant), car l'ESP32 ne peut pas contenir les deux piles en RAM simultanément. [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Serveur de socket contre client : un seul appareil ne peut pas être à la fois le serveur TCP (entrant) et le client TCP (sortant vers le CNC) sur la même plage de ports. [cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- Verrou de ressources du CNC over IP : si `SOCKET_CLIENT_SERVICE` est activé, des fonctionnalités comme `SSDP_SERVICE` et `WEBUI_SERVER` sont interdites afin de garantir que le poste WiFi est dédié au lien CNC. [cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- Arrières-plans de journalisation : l'arrière-plan 1 (SD) nécessite `SD_CARD_SERVICE=ON`, et l'arrière-plan 3 (Telnet) nécessite `SOCKET_SERVER_SERVICE=ON`. [cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

Sources : [cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## Post-build et génération de l'installateur

Le système de build inclut une étape de post-build dans `cmake/postbuild.cmake` qui regroupe les binaires obtenus dans une structure de répertoires normalisée.

### Chaîne de traitement des artefacts de build

1. Détection : détecte le nom de la configuration en fonction de la mémoire, de la radio et du firmware (par exemple `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`). [cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. Regroupement : crée un répertoire `installer/`. [cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. Nommage des binaires : copie et renomme le binaire du firmware pour y inclure les détails de configuration. [cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA et partitions : génère `ota_data_initial.bin` et copie `partition-table.bin` pour le flashage. [cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. Gestionnaire de flash : génère un plan de flash JSON pour la variante et inclut `flash_mgr.py` pour faciliter la distribution. [cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

Sources : [cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## Automatisation des variantes de build

Le firmware prend en charge la compilation automatisée de plusieurs variantes à l'aide de scripts Python qui transmettent des arguments CMake spécifiques. Les variantes sont découvertes dans le fichier `build_scripts/variants.py` de chaque carte. [tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### Diagramme de correspondance des variantes

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["Arguments CMake"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### Génération des ressources

Le script `common.py` de chaque carte gère la génération du binaire de la partition `ui_resources`. Cela garantit que le logo de démarrage, les icônes et les polices correspondent à la résolution et au firmware cible de la variante considérée. [boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

Sources :[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
