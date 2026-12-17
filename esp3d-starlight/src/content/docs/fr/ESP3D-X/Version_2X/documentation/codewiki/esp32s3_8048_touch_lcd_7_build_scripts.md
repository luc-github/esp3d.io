---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

Scripts d'automatisation de build pour la carte **ESP32-S3 8048 Touch LCD 7**. Ce module est le seul point d'entrée pour produire les artefacts firmware flashables de cette carte : il configure les drapeaux de fonctionnalités CMake, génère la partition des ressources UI, appelle ESP-IDF, copie les artefacts du bootloader d'usine et assemble le répertoire d'installation final — le tout à partir d'une seule commande Python.

---

## Aperçu du module

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

Ce module est l'un des nombreux modules de scripts de build de carte suivant le même schéma dans le dépôt. Ses modules frères (`esp32s3_8048s043c_build_scripts`, `esp32s3_8048s050c_build_scripts`, etc.) suivent exactement la même organisation en trois fichiers. Le module de premier niveau [`tools_build_scripts`](Build_and_Development_Tools.md) (`tools/build_scripts/build_mgr.py`) orchestre toutes les cartes ensemble lors de la construction de toute la matrice de firmware.

---

## Architecture

### Diagramme des composants

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ utilitaires]
        BO[build_one.py\nmain]
    end

    BO -->|importe| V
    BO -->|importe| C
    C  -->|importe| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|sous-processus : build_one.py| BO
    C    -->|sous-processus| GR
    C    -->|sous-processus| PK
    C    -->|sous-processus| FM
    C    -->|sous-processus| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - facultatif]
    end

    V -->|chemins| BCMAKE
    C -->|lit| FINSTALLER
    C -->|lit| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### Chaîne de build (`build_variant`)

```mermaid
flowchart TD
    START([build_variant appelé]) --> CLEAN{drapeau --clean ?}
    CLEAN -->|oui| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([retourne 0])

    CLEAN -->|non| PREP[prepare_build_dir\ncréation + écriture du marqueur .idf_target]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|échec| FAILRES([ÉCHEC])
    GENRES -->|succès| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|échec| FAILBUILD([ÉCHEC])
    BUILD -->|succès| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{cwd == REPO_ROOT ?\nvariante firmware ?}
    FACTCHECK -->|non - build usine| DONE([OK])

    FACTCHECK -->|oui - build firmware| COPYF[copy_factory_artifacts\nbootloader + partitions\ndepuis Factory/installer/]
    COPYF -->|manquant - reconstruction auto| AUTOBUILD[_build_missing_factory\ncompiler factory_8mb d'abord]
    AUTOBUILD --> COPYF
    COPYF -->|échec| FAILFACT([ÉCHEC])
    COPYF -->|succès| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin vers installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\nassembler le kit SD-update autonome]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json via flash_mgr.py]
    FMAP --> DONE2([OK])
```

---

## Fichiers

### `variants.py` — Définitions des variantes

Déclare toutes les configurations compilables pour cette carte. Deux dictionnaires sont exportés :

- **`VARIANTS`** — variantes firmware régulières (flashées dans la partition principale de l'application)
- **`FACTORY_VARIANTS`** — variantes firmware de test d'usine (projet ESP-IDF séparé sous `Factory/`)

#### `make_variant_args(*on_flags)`

L'utilitaire central qui construit une liste d'arguments CMake. Il commence par passer **toutes** les options CMake connues à `OFF` (en utilisant `ROOT_CMAKE_OPTIONS`), puis n'active que les drapeaux passés en arguments. Ce schéma « tout refuser, liste d'autorisation » garantit que des valeurs de cache CMake obsolètes provenant d'un build précédent ne peuvent pas se propager dans la nouvelle configuration.

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### Constantes de chemin

| Constante | Valeur résolue |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | Racine du dépôt |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### Variantes définies

##### Variantes firmware (`VARIANTS`)

| Clé | Flash | Transport CNC | Cible firmware | Fonctionnalités supplémentaires |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (client de socket TCP) | FluidNC | MDNS, interpréteur Lua |
| `8mb_serial_fluidnc` | 8 MB | UART série | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART série | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi (client de socket TCP) | grblHAL | MDNS |

Toutes les variantes firmware incluent : `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`.

> **Contrainte WiFi + client de socket :** Lorsque `SOCKET_CLIENT_SERVICE=ON`, `cmake/sanity_check.cmake` interdit d'activer simultanément `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` et `WS_CLIENT_SERVICE`. Voir [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice de compatibilité complète.

##### Variantes d'usine (`FACTORY_VARIANTS`)

| Clé | Flash | Objectif |
|---|---|---|
| `factory_8mb` | 8 MB | Test d'usine + firmware de restauration OTA |

La variante d'usine utilise `FACTORY_DIR` comme répertoire de travail (un projet ESP-IDF séparé). Ses sorties se trouvent dans `Factory/installer/ESP3D-FACTORY_8MB/` et sont automatiquement copiées dans chaque répertoire d'installation de firmware régulier pendant `build_variant`. Voir [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) pour plus de détails sur l'application d'usine elle-même.

#### Catégories d'options CMake (`ROOT_CMAKE_OPTIONS`)

Toutes les options listées ici sont forcées à `OFF` sauf si elles sont explicitement activées dans une définition de variante :

| Catégorie | Options |
|---|---|
| Sélection de la carte | `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1`, et les 14 autres cibles de carte |
| Mémoire flash | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Cible firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_MARLIN`, `TARGET_FW_NONE` |
| Transports | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| UI / matériel | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `CAMERA_SERVICE` |
| Services réseau | `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| Divers | `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION`, `LUA_INTERPRETER_SERVICE`, `TIME_SERVICE`, `NOTIFICATIONS_SERVICE`, `UPDATE_SERVICE`, `USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — Orchestration du build

Contient toute la logique de build réutilisable. Les deux fonctions publiques principales sont `build_variant` et `check_variant` ; tout le reste est un utilitaire interne.

#### `build_variant(config)`

Chaîne de build complète pour un dictionnaire de configuration de variante unique.

**Structure du dictionnaire de configuration :**

| Clé | Type | Description |
|---|---|---|
| `name` | `str` | Nom de variante lisible par l'humain, utilisé dans la sortie des journaux |
| `cmake` | `list[str]` | Arguments CMake produits par `make_variant_args()` |
| `cwd` | `str` | Répertoire de travail pour `idf.py` : `REPO_ROOT` pour le firmware, `FACTORY_DIR` pour l'usine |
| `build_dir` | `str` | Répertoire de sortie dédié aux artefacts compilés |

**Étapes exécutées dans l'ordre :**

1. **Mode `--clean`** — Supprime `build_dir`, les artefacts cmake obsolètes du répertoire parent (`CMakeCache.txt`) et `installer_dir`. Retourne immédiatement avec le code de sortie 0.

2. **`prepare_build_dir`** — Crée `build_dir` et écrit un fichier marqueur `.idf_target` (`esp32s3`). Si le répertoire contenait précédemment un build destiné à une cible IDF différente, l'ensemble du répertoire est d'abord vidé pour éviter toute contamination entre cibles.

3. **`generate_resources`** — Appelle `tools/build_scripts/generate_resources.py` pour produire le binaire de partition `ui_resources_*.bin`, `esp3d_ui_offsets.h`, `esp3d_theme_palettes.h` et `esp3d_lang_packs.h`. La chaîne de variante (par ex. `8mb_wifi_fluidnc`) et le CSV de partition (`partitions_8mb.csv`) sont dérivés automatiquement des drapeaux cmake. Les remplacements UI spécifiques à la carte provenant de `boards/esp32s3_8048_touch_lcd_7/resources/` sont transmis lorsque ce répertoire existe.

4. **`run_cmake_build`** — Exécute `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build` avec `IDF_TARGET=esp32s3`. En mode production (sans le drapeau `--dev`), tous les outils de développement sont désactivés via `PROD_BUILD=ON`. Définit facultativement `CMAKE_BUILD_PARALLEL_LEVEL` à partir d'un argument `--jobs=N` transmis par `build_mgr.py`.

5. **`_show_size_report`** — Exécute `idf.py size` pour obtenir une répartition mémoire lisible par l'humain après une compilation réussie.

6. **Artefacts d'usine** (variantes firmware uniquement, lorsque `cwd == REPO_ROOT`) :
   - `copy_factory_artifacts` copie `bootloader_8MB.bin`, la table de partition et les binaires de l'application d'usine depuis `Factory/installer/ESP3D-FACTORY_8MB/` vers le répertoire d'installation.
   - `_factory_artifacts_complete` vérifie que le répertoire source existe **et** contient un fichier `bootloader_*.bin` — un répertoire vide (créé lors de la configuration cmake par `file(MAKE_DIRECTORY)`) est considéré comme incomplet.
   - Si les artefacts sont absents, `_build_missing_factory` compile automatiquement la variante `factory_8mb` avant de réessayer la copie.

7. **`_copy_ui_resources_bin`** — Copie le `ui_resources_*.bin` généré à l'étape 3 depuis `build_dir` vers le répertoire d'installation.

8. **`_package_user_resources_kit`** — Appelle `tools/build_scripts/package_user_resources_kit.py` pour assembler un kit autonome sous `installer/<config>/ui_resources_kit/`. Ce kit autonome permet aux utilisateurs finaux de personnaliser les images, les polices et les couleurs des thèmes via une carte SD, sans cloner l'intégralité du dépôt. Voir [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

9. **`_log_firmware_artifacts`** — Ajoute un enregistrement horodaté à `installer_history.log`, en étiquetant chaque fichier comme `FACTORY` (provenant du build d'usine) ou `FIRMWARE` (provenant de ce build).

10. **`generate_flash_map`** — Appelle `tools/flash_scripts/flash_mgr.py --generate` pour produire `flash_map.json` à partir de `flash_params.json`, fournissant à l'outil de flashage une carte d'adresses complète pour le répertoire d'installation.

#### `check_variant(config)`

Valide une configuration sans compiler. N'exécute que `idf.py reconfigure` (phase de configuration cmake + `cmake/sanity_check.cmake`). Utilisé par les commandes `build_mgr.py --check_*` pour valider rapidement toute la matrice de variantes sans attendre une compilation.

#### Utilitaires internes principaux

| Fonction | Objectif |
|---|---|
| `parse_cmake_flags(cmake_args)` | Analyse `["-D", "KEY=VAL", ...]` en dictionnaire `{KEY: VAL}` pour une inspection programmatique |
| `build_config_name(cmake_args)` | Dérive le nom du sous-dossier de l'installateur à partir des drapeaux, par ex. `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Dérive la chaîne `generate_resources.py --variant`, par ex. `8mb_wifi_fluidnc` ; renvoie `None` pour les combinaisons non reconnues |
| `installer_dir_for(config)` | Renvoie le chemin absolu `installer/<subdir>` (la formule diffère entre variantes factory et firmware) |
| `_factory_artifacts_complete(source_dir)` | Renvoie `True` uniquement si `source_dir` existe et contient un fichier `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Associe `source_dir` à une variante factory par chemin d'installateur, puis appelle `build_variant` dessus |
| `prepare_build_dir(build_dir)` | Crée le dossier + écrit le marqueur `.idf_target` ; vide le dossier si la cible ne correspond pas |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Exécute `idf.py build` avec `IDF_TARGET=esp32s3` et `CMAKE_BUILD_PARALLEL_LEVEL` facultatif |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Exécute `idf.py reconfigure` avec `IDF_TARGET=esp32s3` |
| `generate_resources(cmake_args, build_dir)` | Construit et exécute le sous-processus `generate_resources.py` |
| `_package_user_resources_kit(...)` | Construit et exécute le sous-processus `package_user_resources_kit.py` |
| `generate_flash_map(config)` | Construit et exécute le sous-processus `flash_mgr.py --generate` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` avec un message de log |
| `_show_size_report(build_dir, cwd)` | Exécute `idf.py size` |
| `_log_firmware_artifacts(...)` | Ajoute la liste de fichiers taguée `FACTORY`/`FIRMWARE` à `installer_history.log` |
| `_copy_ui_resources_bin(...)` | Copie `ui_resources_*.bin` du dossier de build vers le dossier de l'installateur |
| `_get_jobs_env_value()` | Analyse `--jobs=N` depuis `sys.argv` pour `CMAKE_BUILD_PARALLEL_LEVEL` |

**Constantes spécifiques à la carte :**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — Point d'entrée CLI

Un wrapper CLI minimal destiné à un usage direct par les développeurs, important depuis `variants.py` et `common.py`.

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` fusionne `FACTORY_VARIANTS` et `VARIANTS` dans un seul espace de noms, afin que n'importe quelle clé de variante puisse être adressée par son nom quel que soit son type.

---

## a14 Modifications du build

- Le nom du dossier d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est transmis à `generate_resources.py` comme `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (trailer de build, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `8mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Flux de données

### Résolution de la configuration de variante

```mermaid
flowchart LR
    A["liste des options cmake\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\ndict : CLÉ à valeur]
    B --> C1[build_config_name\nnom du répertoire d'installation]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### Contenu du dossier d'installateur

Après un build firmware réussi, le dossier d'installateur contient :

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY: custom bootloader binary
├── partitions_8MB.bin                   ← FACTORY: partition table
├── factory_8MB.bin                      ← FACTORY: factory test/restore firmware
├── firmware.bin                         ← FIRMWARE: main application image
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE: UI partition (images + fonts + palettes + lang)
├── flash_map.json                       ← FIRMWARE: flash address map for flash_mgr.py
├── installer_history.log                ← audit log with FACTORY/FIRMWARE tags per file
└── ui_resources_kit/                    ← FIRMWARE: standalone SD-card customization kit
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← default PNG, font .c, theme .ini source files
    └── README.md
```

### Dépendance des artefacts factory

```mermaid
sequenceDiagram
    participant BV as build_variant (firmware)
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant (factory_8mb)
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)?
    alt bootloader_*.bin présent
        FA-->>CA: True
        CA->>BV: copier les fichiers vers installer/
    else dossier absent ou vide
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb config)
        FAC->>FDIR: produit bootloader_8MB.bin etc.
        FB-->>CA: code de retour 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: copier les fichiers vers installer/
    end
```

---

## Utilisation

### Compiler une seule variante (direct)

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### Compiler via `build_mgr.py` (recommandé pour CI / matrice complète)

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### Prérequis

| Exigence | Détails |
|---|---|
| Python 3.9+ | Requis pour tous les scripts |
| ESP-IDF v5.4.3 | Doit être installé; la variable d'environnement `IDF_PATH` doit pointer vers celui-ci |
| `idf.py` accessible | `ensure_idf_py()` s'arrête tôt avec une erreur explicite si `idf.py` est introuvable à `$IDF_PATH/tools/idf.py` |

---

## Ajout ou modification de variantes

Pour ajouter une nouvelle variante firmware :

1. **Ouvrez `variants.py`** et ajoutez une nouvelle entrée au dictionnaire `VARIANTS` :

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **Vérifiez les règles de cohérence** — vérifiez que la combinaison de drapeaux ne viole pas `cmake/sanity_check.cmake` (par ex. `SOCKET_CLIENT_SERVICE` et `WEBUI_SERVER` ne peuvent pas coexister).

3. **Validez avant de compiler** pour détecter rapidement les erreurs cmake :

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **Remarque :** `build_config_name()` et `resource_variant_string()` dérivent les noms automatiquement à partir des drapeaux cmake. Aucune modification de `common.py` n'est nécessaire, sauf si une toute nouvelle taille de mémoire ou catégorie de transport est introduite et que la logique d'analyse existante ne la traite pas.

---

## Relation avec les autres modules

| Module | Relation |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | Composant BSP compilé par ces scripts; il fournit `board_init`, `init_lvgl`, `lvgl_flush_cb`, `disp_on_vsync_event`, ainsi que `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | Firmware factory compilé par la variante `factory_8mb`; son bootloader et ses artefacts de partition sont automatiquement copiés dans chaque dossier d'installateur de firmware régulier |
| [`Chaîne d'outils de build, ressources et développement`](Build_and_Development_Tools.md) | `build_mgr.py` orchestre cette carte avec toutes les autres; `generate_resources.py` et `package_user_resources_kit.py` sont appelés comme sous-processus pendant `build_variant` |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | Carte sœur avec une structure de scripts à trois fichiers identique; même architecture d'affichage RGB parallèle et même schéma `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | Carte sœur; même schéma de build, écran 5 pouces |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | Carte sœur; même schéma de build, écran 7 pouces |
