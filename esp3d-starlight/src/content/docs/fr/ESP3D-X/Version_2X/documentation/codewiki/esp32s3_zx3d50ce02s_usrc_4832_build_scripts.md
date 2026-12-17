---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Scripts de compilation"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Scripts de compilation

## Introduction

Le module `esp32s3_zx3d50ce02s_usrc_4832_build_scripts` fournit la couche d'automatisation de compilation basée sur Python pour la carte **ESP32-S3 ZX3D50CE02S USRC 4832** — un panneau d'affichage 480×320 piloté par le bus parallèle Intel 8080 (i80) avec un contrôleur ST7796. Situés sous `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/`, les trois scripts encapsulent `idf.py` d'ESP-IDF afin d'automatiser l'ensemble du pipeline de variantes de firmware en plusieurs étapes : configuration CMake, génération de la partition de ressources UI, injection des artefacts d'usine, conditionnement de l'installateur et création de la carte de flash.

La disposition à trois fichiers reproduit celle des scripts de compilation de toutes les autres cartes du dépôt (par ex. `esp32s3_hmi43v3`, `pibot_pendant_v1_0`, `esp32s3_8048s070c`). Les outils globaux partagés se trouvent dans [`tools_build_scripts`](tools_build_scripts.md). Les modules d'exécution associés à cette carte sont documentés dans [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) et [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md).

---

## Architecture du module

```mermaid
graph TD
    A["build_one.py\nPoint d'entrée / CLI"]
    B["common.py\nAides du pipeline de compilation"]
    C["variants.py\nCatalogue des variantes"]

    A -->|"importe VARIANTS,\nFACTORY_VARIANTS"| C
    A -->|"appelle build_variant(),\ncheck_variant()"| B
    C -->|"make_variant_args()\ngénère les listes d'options cmake"| C
    B -->|"lit cmake_args dans la config"| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nGénérateur de partition UI"]
    B --> F["package_user_resources_kit.py\nAssembleur de kit UI"]
    B --> G["flash_mgr.py\nGénérateur de carte de flash"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### File Responsibilities

| File | Role | Key symbols |
|---|---|---|
| `build_one.py` | CLI entry point — resolves a variant name, delegates to helpers | `main()` |
| `common.py` | Stateless helpers implementing the complete build pipeline | `build_variant()`, `check_variant()` |
| `variants.py` | Declarative catalog of all valid firmware configurations for this board | `VARIANTS`, `FACTORY_VARIANTS`, `make_variant_args()` |

---

## Component Reference

### `variants.py` — Variant Catalog

#### `make_variant_args(*on_flags)`

Generates a deterministic, reproducible list of CMake `-D` arguments for a single variant. The function starts from `DEFAULT_OFF_CMAKE_ARGS` — every recognized CMake option set to `OFF`, derived from the exhaustive `ROOT_CMAKE_OPTIONS` list — then appends `-D <flag>` for each explicitly requested entry in `on_flags`.

This **all-OFF-then-selective-ON** approach prevents stale cache values from bleeding between variants that share a build directory, and makes each variant's configuration fully self-describing.

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` couvre toutes les options connues du système de compilation du firmware : sélection de la carte, taille de la mémoire flash, taille de la PSRAM, cible du firmware, services de transport et drapeaux de fonctionnalités. Toute option qui n'est pas explicitement définie sur ON est forcée à OFF.

#### `VARIANTS` — Catalogue des firmwares de production

| Clé | Flash | Transport | Firmware | Options supplémentaires notables |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket Client) | FluidNC | `MDNS_SERVICE`, `LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | Série | FluidNC | _(ensemble de fonctionnalités minimal)_ |
| `8mb_serial_grbl` | 8 MB | Série | GRBL | _(ensemble de fonctionnalités minimal)_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket Client) | GrblHAL | `MDNS_SERVICE` |

Toutes les variantes de production activent `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` et `UPDATE_SERVICE`.

> **Les variantes WiFi** utilisent `SOCKET_CLIENT_SERVICE=ON` (socket TCP vers le contrôleur CNC) sans pile WebUI — ce qui est cohérent avec le modèle utilisant le WiFi comme transport CNC. Le fichier `cmake/sanity_check.cmake` impose l'exclusion mutuelle entre `SOCKET_CLIENT_SERVICE` et les services WebUI (`SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE`).

#### `FACTORY_VARIANTS` — Catalogue des firmwares d'usine

| Clé | Flash | Répertoire de travail |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

La variante d'usine utilise un répertoire de travail dédié (`Factory/`) et une base de compilation (`Factory/build/`). Sa sortie est collectée sous `Factory/installer/ESP3D-FACTORY_8MB/` puis injectée dans les répertoires d'installateur de production par `copy_factory_artifacts()` à chaque compilation de production.

---

### `build_one.py` — Point d'entrée CLI

#### `main()`

Fournit une interface en ligne de commande minimale pour déclencher la compilation d'une variante nommée. Il fusionne `FACTORY_VARIANTS` et `VARIANTS` dans un seul dictionnaire de recherche, résout le nom demandé, puis délègue entièrement le travail à `build_variant()` ou `check_variant()` de `common.py`.

**Utilisation :**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**Modes pris en charge :**

| Drapeau | Comportement |
|---|---|
| _(aucun)_ | Pipeline complet — configuration, génération des ressources, compilation, conditionnement |
| `--clean` | Supprime le répertoire de compilation et le répertoire d'installateur, puis quitte (pas de recompilation) |
| `--check` | `reconfigure` CMake uniquement — valide toutes les options sans compiler |

Le code de retour du processus est la valeur renvoyée par la fonction déléguée (0 = succès).

---

### `common.py` — Aides du pipeline de compilation

#### `check_variant(config)`

Exécute `idf.py reconfigure` (phase de configuration CMake uniquement) pour valider que les options CMake d'une variante sont cohérentes et que tous les contrôles de cohérence d'ESP-IDF passent — sans produire le moindre binaire. Renvoie 0 en cas de succès.

#### `build_variant(config)`

Orchestre le pipeline de compilation complet pour une seule variante. Renvoie 0 en cas de succès, une valeur non nulle en cas d'échec.

```mermaid
flowchart TD
    START([build_variant appelé])
    CLEAN{Drapeau --clean ?}
    CLEAN_OP["clean_build_dir()\nSupprime build_dir + installer_dir"]
    PREP["prepare_build_dir()\nÉcrit le marqueur .idf_target\nVide le répertoire si la cible est incorrecte"]
    GENRES["generate_resources()\nProduit ui_resources_*.bin\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"Variante de production ?\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + partitions\ndepuis Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\nCopie les *.bin dans installer/"]
    KIT["_package_user_resources_kit()\nAssemble ui_resources_kit/"]
    LOG["_log_firmware_artifacts()\nAjoute une entrée à installer_history.log"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([Renvoyer 0])
    FAIL([Renvoyer une valeur non nulle])

    START --> CLEAN
    CLEAN -->|oui| CLEAN_OP --> END
    CLEAN -->|non| PREP --> GENRES
    GENRES -->|échec| FAIL
    GENRES -->|ok| BUILD
    BUILD -->|échec| FAIL
    BUILD -->|ok| SIZE --> PROD
    PROD -->|variante d'usine| END
    PROD -->|variante de production| FACTORY_COPY
    FACTORY_COPY -->|échec| FAIL
    FACTORY_COPY -->|ok| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

---

#### Pipeline Step Details

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Writes an `.idf_target` marker file (`esp32s3`) into the build directory. On every call it checks the cached target against `EXPECTED_IDF_TARGET = "esp32s3"`; if the directory was previously used for a different target, it is automatically wiped before the marker is refreshed. This prevents subtle CMake cache corruption when the same `build/` path is shared across board targets in the monorepo.

##### `generate_resources(cmake_args, build_dir)`

Calls `tools/build_scripts/generate_resources.py` with:
- `--variant` set to the resource variant string (e.g. `8mb_wifi_fluidnc`) derived by `resource_variant_string()`
- `--resolution res_480_320` — fixed board constant matching `RESOLUTION_SCREEN` in the board's CMake configuration
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/` (added only when that directory exists)

This step runs **before** the firmware compile so that `esp3d_ui_offsets.h` is present for the C++ compiler. See [display_i80_drivers](display_i80_drivers.md) for the underlying display hardware and [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) for the SD-card resource update workflow.

##### `run_cmake_build(cmake_args, cwd, build_dir)`

Invokes:
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
avec `IDF_TARGET=esp32s3` injecté dans l'environnement. `PROD_BUILD=ON` est ajouté sauf si `--dev` est passé en ligne de commande. Le degré de parallélisme est contrôlé par `CMAKE_BUILD_PARALLEL_LEVEL` lorsque `--jobs=N` est transmis depuis `build_mgr.py` (idf.py n'a pas d'option `-j` native).

##### `copy_factory_artifacts(cmake_args)`

Pour les variantes de production 8 MB, copie les binaires compilés en usine (bootloader, table de partitions, application d'usine) depuis `Factory/installer/ESP3D-FACTORY_8MB/` vers le répertoire d'installateur de la variante.

**Vérification de complétude** : un répertoire d'installateur vide (que le `file(MAKE_DIRECTORY)` de CMake peut créer pendant sa phase de configuration) est traité comme un répertoire absent — seul un répertoire contenant au moins un `bootloader_*.bin` est considéré comme complet. Si les artefacts sont absents ou incomplets, `_build_missing_factory()` déclenche une recompilation automatique de la variante d'usine en cours de processus avant de continuer.

> `size_report.txt` est explicitement exclu de la copie : le rapport de taille de l'application d'usine ne doit pas écraser le rapport propre à la variante de production, que `build_mgr.py` écrit séparément.

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

Copie chaque `ui_resources_*.bin` produit par `generate_resources()` depuis le répertoire de compilation vers le répertoire d'installateur, afin qu'il soit disponible à côté du firmware pour le flashage.

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

Appelle `tools/build_scripts/package_user_resources_kit.py` pour assembler un répertoire `ui_resources_kit/` autonome à l'intérieur de l'installateur. Ce kit autonome permet aux utilisateurs finaux de personnaliser les icônes, les polices et les couleurs du thème sans disposer du dépôt complet.

##### `generate_flash_map(config)`

Appelle `tools/flash_scripts/flash_mgr.py --generate` pour le répertoire d'installateur, en fournissant éventuellement `flash_params.json` depuis la racine de la carte. Le JSON de disposition de flash obtenu est utilisé par les outils de flashage.

---

#### Aides auxiliaires

| Fonction | Rôle |
|---|---|
| `build_config_name(cmake_args)` | Déduit le nom du sous-répertoire d'installateur (par ex. `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`) à partir des options CMake |
| `resource_variant_string(cmake_args)` | Déduit la chaîne `--variant` destinée à `generate_resources.py` (par ex. `8mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | Renvoie le chemin absolu de sortie de l'installateur pour un dictionnaire de configuration |
| `parse_cmake_flags(cmake_args)` | Analyse les paires `-D KEY=VAL` d'une liste d'options cmake et les convertit en un dictionnaire `{KEY: VAL}` |
| `clean_build_dir(build_dir)` | Supprime récursivement un répertoire de compilation, en affichant ce qui a été supprimé |
| `ensure_idf_py()` | Interrompt l'exécution avec un message explicite si `idf.py` est introuvable dans `IDF_PATH` |
| `_show_size_report(build_dir, cwd)` | Exécute `idf.py size` pour afficher les tailles de sections ELF lisibles par un humain après une compilation réussie |
| `_log_firmware_artifacts(...)` | Ajoute une entrée horodatée `FACTORY` / `FIRMWARE` à `installer_history.log` |
| `_build_missing_factory(source_dir)` | Recompile automatiquement la variante d'usine dont la sortie alimente `source_dir` |
| `_factory_artifacts_complete(source_dir)` | Renvoie `True` uniquement si `source_dir` contient au moins un `bootloader_*.bin` |

---

## a14 Changements de compilation

- Le nom du répertoire d'installation vient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` comme `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (trailer de compilation, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `8mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Convention de nommage des variantes

Tous les identifiants — la clé de variante dans `VARIANTS`, le nom du sous-répertoire d'installation, la chaîne de variante de ressources et le nom du répertoire de compilation — suivent le même motif structuré :

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` et `resource_variant_string()` dérivent tous deux leur sortie des mêmes drapeaux CMake, ce qui maintient automatiquement les quatre identifiants synchronisés.

---

## Flux de données : drapeaux → artefacts d'installation

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(listes d'arguments cmake)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(sous-processus)"]
        IDF["idf.py build\n(sous-processus)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← depuis Factory"]
        PART["partitions_8MB.bin\n← depuis Factory"]
        FAC["factory_8MB.bin\n← depuis Factory"]
        FW["firmware.bin\n← depuis idf.py"]
        UI["ui_resources_*.bin\n← depuis generate_resources"]
        KIT["ui_resources_kit/\n← depuis package_user_kit"]
        MAP["flash_map.json\n← depuis flash_mgr"]
        LOG["installer_history.log\n← audit cumulatif"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|"noms"| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## Directory Layout

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## Usage Guide

### Prerequisites

- ESP-IDF v5.4.3 installed; `IDF_PATH` environment variable pointing to it (default `C:\Users\luc\esp\v5.4.3\esp-idf`).
- Python 3.x available as `python` or `python3`.
- The factory variant must have been built at least once before building any production variant, or `build_variant()` will trigger it automatically.

### Build a single variant

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compiler toutes les variantes via le gestionnaire global

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### Compilation parallèle

Passez `--jobs=N` (transmis par `build_mgr.py`) pour contrôler `CMAKE_BUILD_PARALLEL_LEVEL` :

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Compilations de développement (ignorer PROD_BUILD)

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## Relation avec les autres modules

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n(ce module)"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 flush · tactile"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\nFirmware Factory"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\npackage_user_resources_kit"]
    HIDI80["display_i80_drivers\nPilote i80 ST7796\ndisp_st7796_i80"]

    BS -->|"déclenche la compilation du firmware de"| BSP
    BS -->|"déclenche la compilation de la factory de"| FAC
    BS -->|"invoque les scripts de"| TBS
    BSP -->|"utilise la couche matérielle de"| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)** : Le Board Support Package compilé par les variantes de production. Il fournit `board_init()`, l'intégration LVGL, le callback de fin de flush i80 (`i80_flush_ready_cb`) et l'initialisation du contrôleur tactile (`init_touch_controller`).

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)** : Le firmware factory compilé par `FACTORY_VARIANTS`. Sa sortie d'installation (`ESP3D-FACTORY_8MB/`) est utilisée par `copy_factory_artifacts()` lors de chaque compilation de production.

- **[`tools_build_scripts`](tools_build_scripts.md)** *(module sibling)* : Il héberge `generate_resources.py`, `package_user_resources_kit.py`, `build_mgr.py` et les outils de flash que `common.py` invoque comme sous-processus. Les autres scripts de compilation de cartes (p. ex. [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md), [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)) suivent le même motif.

- **[`display_i80_drivers`](display_i80_drivers.md)** : Il fournit le pilote matériel `disp_st7796_i80` — le principal point de différenciation de cette carte par rapport aux panneaux sur bus SPI (p. ex. [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md), qui utilise un ST7796 en SPI) ou aux panneaux parallèles RGB (p. ex. [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md), qui utilise un ST7262).

---

## Décisions de conception clés

### Base de drapeaux tout à OFF

`make_variant_args()` force chaque option CMake connue à `OFF` avant d'activer le sous-ensemble demandé. Le dictionnaire de chaque variante est donc entièrement auto-descriptif : ajouter ou supprimer une option globale ne modifie jamais silencieusement le comportement d'une variante existante, et la liste `cmake_args` résultante est la source de vérité unique quant à ce qui est compilé dans le binaire.

### Reconstruction automatique de la factory

`copy_factory_artifacts()` vérifie l'exhaustivité des artefacts avant de les copier. Un répertoire d'installation vide (que `file(MAKE_DIRECTORY)` de CMake peut créer pendant sa phase de configuration) est traité comme absent — un répertoire sans `bootloader_*.bin` est considéré comme incomplet. Si la compilation de la factory est absente ou partielle, elle est recompilée en processus avant la poursuite de la compilation de production, ce qui rend les compilations après un checkout frais ou après un nettoyage entièrement auto-réparatrices, sans intervention manuelle.

### Isolation de `IDF_TARGET` via le marqueur `.idf_target`

Le fichier `.idf_target` présent dans chaque répertoire de compilation empêche de lancer une compilation pour un `IDF_TARGET` incorrect. Si la valeur en cache diffère de `esp32s3`, le répertoire est effacé automatiquement. C'est important dans un monorepo qui héberge des cartes ciblant `esp32`, `esp32s3` et `esp32c3` — une divergence produirait sinon un binaire silencieusement incorrect.

### Ressources UI générées avant la compilation du firmware

`generate_resources()` s'exécute avant `run_cmake_build()`. Cela garantit que `esp3d_ui_offsets.h` (contenant les décalages de partition flash pour les données de ressources UI) existe avant que le compilateur C++ ne traite un fichier source qui l'inclut, évitant ainsi les erreurs de fichier d'en-tête introuvable lors des compilations propres.

### Exclusion de `size_report.txt` pendant la copie des artefacts de la factory

Lorsque `copy_factory_artifacts()` copie depuis le répertoire d'installation de la factory, il ignore explicitement `size_report.txt`. Le rapport de taille de l'application factory ne doit pas écraser le rapport propre à la variante de production, que `build_mgr.py` écrit séparément une fois la compilation principale terminée.

### Répertoire de compilation isolé par variante

Chaque variante possède son propre répertoire de compilation (p. ex. `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`). Cela permet à toutes les variantes de coexister et d'être recompilées indépendamment sans conflit de cache CMake, au prix d'un espace disque supplémentaire par rapport à un répertoire de compilation partagé.
