---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

Scripts du système de build pour la carte **PiBot CNC Pendant v1.0**. Ce module est l'endroit unique et faisant foi pour définir quelles configurations de firmware existent pour cette carte, comment elles sont compilées et comment tous les artefacts de sortie sont assemblés dans un répertoire prêt pour l'installateur. Il encapsule `idf.py` d'ESP-IDF avec une logique propre à la carte : résolution des options de variante, génération des ressources UI, injection des artefacts d'usine, création du kit utilisateur et génération de la carte de flashage.

---

## Table des matières

1. [Emplacement du module et carte des fichiers](#1-emplacement-du-module-et-carte-des-fichiers)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [Système de variantes](#3-système-de-variantes)
4. [Pipeline de build](#4-chaîne-de-construction)
5. [Gestion des artefacts d'usine](#5-gestion-des-artefacts-dusine)
6. [Structure de sortie de l'installateur](#6-structure-de-sortie-de-linstallateur)
7. [Référence de la disposition des partitions](#7-référence-de-la-disposition-des-partitions)
8. [Constantes de configuration de la carte](#8-constantes-de-configuration-de-la-carte)
9. [Intégration des outils](#9-intégration-des-outils)
10. [Référence d'utilisation](#10-référence-dutilisation)
11. [Relations entre les composants](#11-relations-entre-les-composants)

---

## 1. Emplacement du module et carte des fichiers

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. Aperçu de l'architecture

Le module de build est une couche Python pure qui se situe entre le développeur et ESP-IDF. Il ne compile jamais le code directement — il pilote plutôt `idf.py` avec les options correctes, coordonne les étapes de pré- et post-build et veille à ce que toute la sortie se retrouve dans le bon répertoire d'installateur.

```mermaid
graph TD
    Dev["Développeur / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["module pibot_pendant_v1_0_build"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["Outils du dépôt"]
        GR["generate_resources.py\npartition des ressources UI"]
        PKG["package_user_resources_kit.py\nkit autonome"]
        FM["flash_mgr.py\ncarte de flashage JSON"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\nfirmware"]
        FACT["bootloader_*.bin\npartitions_*.bin\nartefacts d'usine"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\ncarte de flashage"]
        LOG["installer_history.log"]
    end

    Dev -->|"nom de la variante\n--clean / --check"| BO
    BO -->|"dictionnaire de configuration"| COM
    VAR -->|"options cmake + chemins"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|"idf.py -B build_dir + options cmake"| IDF
    COM -->|"idf.py -B build_dir"| IDF_SIZE
    COM -->|"--variant --manifest"| PKG
    COM -->|"--variant-dir --generate"| FM
    IDF --> APP
    GR --> UIRES
    COM -->|"copier les artefacts d'usine"| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. Système de variantes

### 3.1 Structure d'une variante

Chaque variante est un dictionnaire Python comportant quatre clés :

| Clé | Type | Description |
|-----|------|-------------|
| `name` | `str` | Identifiant unique de la variante (également l'argument en ligne de commande) |
| `cmake` | `list[str]` | Liste plate d'arguments `-D flag=value` passés à `idf.py` |
| `cwd` | `str` | Répertoire de travail pour `idf.py` (`REPO_ROOT` pour les variantes classiques, `FACTORY_DIR` pour la variante d'usine) |
| `build_dir` | `str` | Chemin absolu vers le répertoire de compilation isolé |

### 3.2 Composition des drapeaux — `make_variant_args()`

`variants.py` définit `ROOT_CMAKE_OPTIONS` : une liste maîtresse de toutes les options CMake reconnues par le projet. `DEFAULT_OFF_CMAKE_ARGS` est générée à partir de cette liste avec chaque drapeau réglé sur `OFF`. `make_variant_args(*on_flags)` copie cette base et n'active que les drapeaux listés :

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

Ce modèle « tout refuser, n'autoriser que la sélection » empêche les options obsolètes d'un build précédent de contaminer la configuration d'une autre variante.

### 3.3 Matrice complète des variantes

```mermaid
graph LR
    subgraph MEM4["Flash 4 MB"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\nSérie uniquement"]
        F4BS["4mb_bt_serial_fluidnc\nBluetooth SPP"]
        F4BB["4mb_bt_ble_fluidnc\nBluetooth BLE"]
    end

    subgraph MEM8F["Flash 8 MB - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\nSérie uniquement"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["Flash 8 MB - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["Flash 8 MB - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["Usine"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### Drapeaux de fonctionnalité par catégorie de variante

| Drapeau | 4MB WiFi | 4MB série | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB série | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ Les variantes WiFi utilisent `SOCKET_CLIENT_SERVICE` (CNC sur TCP) + `MDNS_SERVICE`. Cela correspond au modèle WiFi comme transport CNC décrit dans [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).
> ² `BT_SERIAL_SERVICE` et `BT_BLE_SERVICE` sont mutuellement exclusifs — jamais les deux à `ON`.

### 3.4 Convention de nommage des variantes

Le nom du répertoire de sortie de l'installateur est dérivé par `build_config_name()` :

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| Composant | Valeurs |
|-----------|--------|
| `{MEMORY}` | `4MB`, `8MB` |
| `{radio}` | `_wifi`, `_serial`, `_bt_serial`, `_bt_ble`, `_bt` |
| `{firmware}` | `fluidnc`, `grblhal`, `grbl` |

Examples:

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

La **chaîne de variante de ressources** (utilisée par `generate_resources.py`) utilise une forme plus courte :

```
{N}mb_{transport}_{firmware}          p. ex.  8mb_wifi_fluidnc
```

Les variantes d'usine ne produisent aucune chaîne de variante de ressources — elles ne comportent aucune partition `ui_resources`.

---

## 4. Chaîne de construction

### 4.1 Séquence complète — `build_variant(config)`

```mermaid
flowchart TD
    START([build_variant called]) --> CLEAN{--clean flag?}
    CLEAN -->|Yes| WIPE["clean_build_dir\nclean installer_dir\nclean parent build if factory"]
    WIPE --> EXIT0([return 0])

    CLEAN -->|No| PREP["prepare_build_dir\n_ensure_clean_build_dir: clear if IDF_TARGET changed\nos.makedirs\nwrite .idf_target marker"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources if overrides exist"]

    RESGEN -->|fail| FAIL1([return non-zero])
    RESGEN -->|ok| BUILD["run_cmake_build\nidf.py -B build_dir\n  cmake flags\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|fail| FAIL2([return non-zero])
    BUILD -->|ok| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?\nregular variant?}

    FACTCHECK -->|No - factory variant| OK([return 0])

    FACTCHECK -->|Yes| COPYF["copy_factory_artifacts\nLocate ESP3D-FACTORY_4MB or _8MB\nAuto-build factory variant if missing\nCopy bootloader + partition bins\nAppend FACTORY lines to installer_history.log"]

    COPYF -->|fail| FAIL3([return 1])

    COPYF -->|ok| VERIFY["Verify bootloader_mem.bin present\nprint its size"]

    VERIFY --> UIRES["_copy_ui_resources_bin\nCopy ui_resources_*.bin\nbuild_dir to installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\nnon-fatal on failure"]

    KIT --> LOGF["_log_firmware_artifacts\nAppend FIRMWARE section\nto installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([return 0])
```

### 4.2 Chemin de vérification seule — `check_variant(config)`

Utilisé par `build_one.py --check` et `build_mgr.py --check_*`. N'exécute que l'étape de configuration CMake — aucune compilation — afin de valider rapidement la légalité des options et les règles de `sanity_check.cmake` :

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 Garde de la cible IDF — `prepare_build_dir()`

Chaque répertoire de build contient un fichier marqueur `.idf_target`. À chaque invocation, `_ensure_clean_build_dir()` lit ce fichier et vide le répertoire si la valeur stockée diffère de `EXPECTED_IDF_TARGET` (`"esp32"`). Cela évite la contamination entre cibles lorsque le même dépôt compile des cartes `esp32` et `esp32s3`.

### 4.4 Sélection de sdkconfig (côté CMake)

`board_config.cmake` sélectionne le bon fichier de valeurs par défaut sdkconfig lors de la configuration CMake. La sélection ne s'applique **qu'une seule fois**, lorsque `build/<variant>/sdkconfig` n'existe pas encore, ce qui préserve les modifications ultérieures apportées via `menuconfig` :

```mermaid
graph LR
    MEM{Mémoire ?} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{Radio ?} -->|BT_SERIAL uniquement| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|BT_BLE uniquement| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|les deux options BT| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|aucune| SR["sdkconfig.Nmb.serial"]
```

### 4.5 Compilations parallèles

La compilation parallèle est contrôlée via la variable d'environnement `CMAKE_BUILD_PARALLEL_LEVEL` (`idf.py` n'a pas d'option `-j` en ligne de commande). Passez `--jobs=N` via `build_mgr.py` :

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` extrait `--jobs=N` de `sys.argv` et injecte la valeur dans l'environnement du sous-processus.

---

## 5. Gestion des artefacts d'usine

Les variantes de firmware classiques dépendent des artefacts de l'application d'usine (binaire de bootloader personnalisé, binaires de table de partition) produits par le build d'usine. Ils sont gérés par `copy_factory_artifacts()`.

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\nle répertoire existe ET bootloader_*.bin présent ?
    alt Artefacts présents
        CAF->>INST: copier bootloader_*.bin, partitions_*.bin, otadata_*.bin
        CAF->>INST: ajouter les entrées FACTORY à installer_history.log
    else Répertoire manquant ou vide
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: produire les artefacts
        CAF->>INST: copier les artefacts
    end
```

**Vérification d'exhaustivité** : `_factory_artifacts_complete()` vérifie qu'au moins un `bootloader_*.bin` est présent dans le répertoire. `file(MAKE_DIRECTORY)` de CMake peut laisser un répertoire vide en cas d'échec d'une compilation factory — l'existence du répertoire ne suffit donc pas.

Le `size_report.txt` de l'installateur factory n'est **pas** copié afin d'éviter d'écraser le rapport de taille propre à la variante régulière.

> Pour plus de détails sur l'application factory elle-même, voir [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md).  
> Pour les hooks du bootloader personnalisé, voir [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 6. Structure de sortie de l'installateur

Après une compilation réussie de la variante régulière, le répertoire de l'installateur est autonome pour le flashage :

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` identifie chaque fichier comme `FACTORY` ou `FIRMWARE` à chaque exécution de compilation, ce qui crée une piste d'audit horodatée utile pour diagnostiquer les compilations partielles ou incohérentes.

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\nsortie d'idf.py"]
    GR["generate_resources.py\nbinaire ui_resources"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\ncarte de flashage JSON"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake postbuild"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. Référence de la disposition des partitions

Les deux dispositions utilisent un bootloader personnalisé qui nécessite `CONFIG_PARTITION_TABLE_OFFSET=0xC000` (bootloader de 44 KB, contre les 32 KB par défaut d'ESP-IDF). La partition `ui_resources` (sous-type personnalisé `0x42`) est le magasin de ressources de l'interface — voir [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

### Disposition 4 MB — un seul slot OTA

| Partition | Type | Offset | Taille | Remarques |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Réglages basés sur NVS (`ESP3DSettings`) |
| `otadata` | data/ota | `0x10000` | 8 KB | Sélecteur de slot OTA |
| `app0` | app/ota_0 | `0x20000` | 2,560 KB | Slot d'application unique — l'OTA écrase en place |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | Icônes de l'interface, polices, couleurs du thème, packs de langue, sons |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | Stockage des fichiers utilisateur en LittleFS |
| *(factory)* | app/factory | `0x3A0000` | 384 KB | Ligne commentée dans le CSV ; l'image d'usine y est flashée |

### Disposition 8 MB — double OTA (A/B)

| Partition | Type | Offset | Taille | Remarques |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Réglages basés sur NVS |
| `otadata` | data/ota | `0x10000` | 8 KB | Sélecteur de slot OTA |
| `app0` | app/ota_0 | `0x20000` | 3,072 KB | Slot OTA A |
| `app1` | app/ota_1 | `0x320000` | 3,072 KB | Slot OTA B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | Icônes de l'interface, polices, couleurs du thème, packs de langue, sons |
| `flashfs` | data/spiffs | `0x660000` | 1,152 KB | Stockage de fichiers utilisateur LittleFS |
| *(factory)* | app/factory | `0x780000` | 512 KB | Commentée dans le CSV ; l'image d'usine y est flashée |

> **4 MB vs 8 MB** : La disposition 4 MB comporte un seul slot d'application — l'OTA l'écrase sur place. La disposition 8 MB ajoute un slot `app1` complet pour un OTA A/B véritablement atomique. Les deux utilisent 256 KB pour `ui_resources` (disposition repensée le 2026-10-21 ; un `ui_resources` complet est attendu, puisque les slots de polices absorbent l'espace libre). La ligne de partition d'usine est commentée dans les deux CSV : l'application d'usine se trouve à la fin de la flash, hors du tableau.

## a14 Changements de build

- Le nom du répertoire d'installation provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et se rabat sur `build_config_name()` avant toute étape de configuration.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` comme `--build-name` (trailer de build, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)) ; `copy_factory_artifacts(cmake_args, build_dir)` utilise le nom d'installateur CMake.

---

## 8. Constantes de configuration de la carte

Définies dans `common.py` et `board_config.cmake` :

| Constante | Valeur | Où est-elle définie |
|----------|-------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` par défaut | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py` (remplacement via la variable d'environnement `IDF_PATH`) |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1` (rester en WiFi STA en cas d'échec) | `board_config.cmake` |
| Puce flash | `esp32`, `dio`, `80 MHz` | `flash_params.json` |

**Pourquoi `FIXED_UI=ON` ?** Les boutons physiques, l'encodeur, le sélecteur et le potentiomètre sont câblés à des positions fixes sur le boîtier du PCB. Contrairement aux cartes uniquement tactiles où la disposition de l'interface peut être tournée librement, les commandes virtuelles à l'écran doivent refléter les positions des commandes physiques, le changement d'orientation à l'exécution est donc désactivé.

**Pourquoi `SHOW_MENU_FACTORY=OFF` ?** Le mode usine est accessible via la commande `[ESP400]FACTORY` et en maintenant un bouton de démarrage physique. L'entrée de menu Paramètres à l'écran dont dépendent les autres cartes est redondante ici et est masquée.

**Pourquoi `ESP3D_FALLBACK_MODE=1` ?** Lorsqu'une connexion WiFi STA échoue, la carte reste en mode `wifi_sta` au lieu de basculer en mode AP. Cela permet à l'utilisateur de se reconnecter manuellement via l'écran d'état de la connexion — approprié pour un boîtier de commande qui est toujours à portée du réseau propre à la machine.

---

## 9. Intégration des outils

### 9.1 `generate_resources.py`

Invoqué **avant** `idf.py build` afin que le binaire de la partition `ui_resources` et l'en-tête `esp3d_ui_offsets.h` soient disponibles lorsque le firmware compile. Cela garantit que les constantes d'offset du firmware compilé correspondent toujours à la partition qui est flashée.

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

L'option `--board-resources` superpose des remplacements spécifiques à la carte (logo de démarrage aux couleurs PiBot, un par cible de firmware) aux valeurs par défaut partagées de `resources/`. Voir [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) pour le mécanisme de remplacement.

### 9.2 `package_user_resources_kit.py`

Assemble un kit autonome que les utilisateurs finaux peuvent utiliser sans cloner le dépôt complet pour personnaliser les icônes, les polices ou les couleurs du thème, puis reconstruire la partition `ui_resources` via la carte SD.

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

L'échec est **non fatal** — la compilation journalise un `WARN` et continue.

### 9.3 `flash_mgr.py`

Génère `<config_name>.json` décrivant la carte de flashage complète (adresses + chemins des fichiers binaires). Ce fichier est utilisé par l'installateur web et par `flash_mgr.py --flash`.

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

Le gestionnaire de compilation au niveau du dépôt (`tools/build_scripts/build_mgr.py`) détecte ce module automatiquement en analysant `boards/*/build_scripts/variants.py` et délègue les compilations de variante unique à `build_one.py`. Utilisez `build_mgr.py` pour les opérations par lots multi-variantes ou multi-cartes ; utilisez `build_one.py` pour un travail ciblé sur une seule variante.

---

## 10. Référence d'utilisation

### Compiler une variante unique

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compiler via `build_mgr.py`

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### Flashage

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### Compilation de développement (journalisation détaillée)

Ajoutez `--dev` pour ignorer l'option cmake `PROD_BUILD=ON`, en gardant la journalisation détaillée active dans le firmware :

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### Remplacer le chemin d'IDF

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. Relations entre les composants

Ce module de compilation se situe à l'intersection de plusieurs modules frères. Il consomme les artefacts des sous-modules factory et pilote la compilation du BSP et du firmware principal.

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build (ce module)"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["Support de carte"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\nencodeur / boutons / tactile / interrupteur / potentiomètre / init LVGL"]
    end

    subgraph FACTORY["Sous-modules factory"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nili9341 · tactile · boutons\nbuzzer · sdcard · gfx · encodeur"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\nsauvegarde OTA · tonalités du buzzer\ndétection du bouton physique"]
    end

    subgraph TOOLS["Outils au niveau du dépôt"]
        BMGR["tools/build_scripts/build_mgr.py\norchestration multi-cartes"]
        GENR["tools/build_scripts/generate_resources.py\nbinaire de la partition UI"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\nkit utilisateur autonome"]
        FMGR["tools/flash_scripts/flash_mgr.py\ncarte de flashage + flashage"]
    end

    subgraph MAIN["Firmware principal"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py compile"| BSP
    BS -->|"idf.py compile"| MAINF
    BS -->|"compile la variante factory_4/8mb"| FACT
    BS -->|"compile la variante factory_4/8mb"| BOOT
    BS -->|"lance la pré-compilation"| GENR
    BS -->|"lance la post-compilation"| PKGR
    BS -->|"lance la post-compilation"| FMGR
    BOOT -.->|"artefact bootloader_*.bin"| BS
    FACT -.->|"artefact de l'application factory"| BS
```

### Carte des références croisées

| Module lié | Documentation | Relation |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | Composant BSP (encodeur, boutons, interrupteur, potentiomètre, initialisation LVGL, tactile) compilé dans le firmware par ce module de build |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Application de test d'usine construite par les variantes `factory_4mb`/`factory_8mb` ; son artefact bootloader est automatiquement injecté dans les variantes ordinaires |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Points d'accroche bootloader personnalisés : `backup_and_erase_otadata`, tonalités de confirmation du buzzer, détection du bouton physique au démarrage |
| `build_system` | [build_system.md](tools_build_scripts.md) | Même schéma à trois fichiers (`build_one.py`, `common.py`, `variants.py`) partagé par toutes les cartes ; pibot ajoute des étapes propres (indicateurs d'entrées physiques, remplacements des ressources de la carte, garde de reconstruction automatique de l'usine) |
| `factory_tools` | [factory_tools.md](factory_tools.md) | `flash_all.py` et `flash_factory.py` dans `Factory/tools/` — scripts de flashage de bas niveau pour la programmation directe de la puce, en contournant `flash_mgr` |
| Ressources UI | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partition `ui_resources` générée avant la compilation ; remplacements spécifiques à la carte dans `boards/pibot_pendant_v1_0/resources/` (logo de démarrage PiBot par cible de firmware) |
| Matrice des fonctionnalités | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Documente WiFi utilisé comme transport CNC par opposition à WiFi utilisé comme télécommande ; les variantes WiFi de pibot utilisent `SOCKET_CLIENT_SERVICE=ON` (CNC sur TCP) |
| Contraintes mémoire | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 sans PSRAM ; impose la restriction 4 MB limitée à FluidNC |
