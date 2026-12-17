---
title: "Scripts de build esp32s3_8048s070c"
---

# Scripts de build esp32s3_8048s070c

Automatisation de la compilation pour la carte **ESP32S3-8048S070C** — un module ESP32-S3 équipé d'un écran RGB parallèle 800 × 480 avec tactile capacitif. Les trois scripts de `boards/esp32s3_8048s070c/build_scripts/` forment un mini système de build autonome qui orchestre la compilation ESP-IDF, la génération de la partition des ressources UI, la mise en place des artefacts d'usine et l'emballage de l'installateur pour chaque variante de firmware livrée avec cette carte.

---

## Structure du module

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## Architecture

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>point d'entrée CLI</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "Outils partagés (tools/build_scripts/)"
        GR["generate_resources.py<br/><i>binaire de partition UI + en-têtes</i>"]
        PK["package_user_resources_kit.py<br/><i>Kit de mise à jour carte SD autonome</i>"]
        FM["flash_mgr.py<br/><i>JSON de la carte flash</i>"]
        BM["build_mgr.py<br/><i>Exécuteur par lots multi-cartes</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "Sorties (installer/<variant>/)"
        OUT1["Artefacts de firmware *.bin"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>(depuis la compilation Factory)"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|importe| VR
    B1 -->|appelle| CM
    BM -->|délègue à| B1
    CM -->|lit| VR
    CM -->|invoque| GR
    CM -->|invoque| IDF
    CM -->|copie| OUT2
    CM -->|invoque| PK
    CM -->|invoque| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## Responsabilités des composants

### `build_one.py` — point d'entrée CLI

Point d'entrée pour une seule variante, utilisé directement par les développeurs ainsi que par [`build_mgr.py`](tools_build_scripts.md) lorsqu'il cible cette carte précise.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Comportement |
|---|---|
| *(aucun)* | Compile la variante nommée de bout en bout |
| `--clean` | Supprime le répertoire de build + le répertoire d'installateur; ne **recompile pas** |
| `--check` | Exécute uniquement le `reconfigure` CMake — aucune compilation |

Le script fusionne `FACTORY_VARIANTS` et `VARIANTS` de `variants.py` en une seule table de recherche, afin que les variantes d'usine et les variantes de firmware partagent la même interface CLI.

**Codes de sortie :** `0` = succès, `1` = erreur — adapté aux pipelines CI et à l'agrégation des erreurs de `build_mgr.py`.

---

### `variants.py` — registre des variantes

Définit toutes les configurations de build de la carte. Deux dictionnaires sont exportés :

| Dictionnaire | Rôle |
|---|---|
| `VARIANTS` | Images de firmware publiciables |
| `FACTORY_VARIANTS` | Images de récupération/réinitialisation d'usine (`cwd` différent) |

#### `make_variant_args(*on_flags)` — discipline des flags

Toutes les options CMake connues du système de build sont répertoriées dans `ROOT_CMAKE_OPTIONS` et **forcées à `OFF`** dans un premier temps. Seuls les flags explicitement passés à `make_variant_args` sont passés à `ON`. Cela empêche une valeur obsolète d'un CMakeCache précédent de contaminer le répertoire de build d'une autre variante.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### Variantes définies

| Clé de variante | Mémoire | Transport | Firmware | Services supplémentaires |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + série | FluidNC | mDNS, Socket Client, Update, Lua |
| `16mb_serial_fluidnc` | 16 MB | série uniquement | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | série uniquement | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + série | GrblHAL | mDNS, Socket Client, Update, Lua |
| `factory_16mb` *(usine)* | 16 MB | — | Application d'usine | — |

> **Contrainte WiFi + Socket Client :** `SOCKET_CLIENT_SERVICE=ON` est le transport WiFi CNC correct pour cette carte.  
> Le système de build (`cmake/sanity_check.cmake`) interdit `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` et `WS_CLIENT_SERVICE` lorsque `SOCKET_CLIENT_SERVICE` est à ON.  
> Voir [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) et la matrice des ressources par fonctionnalité pour plus de détails.

#### Arborescence des répertoires

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

La fonction utilitaire `build_config_name(cmake_args)` détermine le nom du répertoire d'installateur de façon déterministe à partir des flags CMake, afin qu'il reste toujours cohérent d'une compilation à l'autre.

---

### `common.py` — orchestrateur de build

Toute la logique de build qui n'est pas spécifique à une variante se trouve ici. Les deux fonctions publiques appelées par `build_one.py` sont :

#### `build_variant(config)` — pipeline de build complet

```mermaid
flowchart TD
    A([build_variant appelé]) --> B{drapeau --clean ?}
    B -- Oui --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([retourne 0])
    B -- Non --> D[prepare_build_dir<br/>création + tag pour esp32s3]
    D --> E[generate_resources<br/>binaire ui_resources + en-têtes]
    E --> F{ressources OK ?}
    F -- Non --> FAIL1([ÉCHEC : ui_resources])
    F -- Oui --> G["idf.py build<br/>-B build_dir -D drapeaux"]
    G --> H{build OK ?}
    H -- Non --> FAIL2([ÉCHEC : cmake/ninja])
    H -- Oui --> I[idf.py size - rapport]
    I --> J{cwd == REPO_ROOT ?<br/>soit la variante firmware}
    J -- Non --> OK([OK : build factory terminé])
    J -- Oui --> K[copy_factory_artifacts<br/>bootloader + partitions depuis Factory/installer/]
    K --> L{artifacts complets ?}
    L -- Non --> FAIL3([ÉCHEC : artifacts factory])
    L -- Oui --> M[_copy_ui_resources_bin<br/>ui_resources_*.bin vers installer/]
    M --> N[_package_user_resources_kit<br/>manifeste vers installer/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([OK : build firmware terminé])
```

#### `check_variant(config)` — validation CMake uniquement

Exécute `idf.py reconfigure` (l'étape de configuration CMake, sans compilation). Utilisé par les commandes `build_mgr.py --check_*` et `build_one.py --check` pour détecter les erreurs CMake en CI sans compilation complète.

---

## Fonctions utilitaires principales

| Fonction | Fichier | Rôle |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | Construit la liste de flags CMake avec une base sûre tout à OFF |
| `build_config_name(cmake_args)` | common.py | Détermine le nom du répertoire d'installateur de façon déterministe à partir des flags |
| `resource_variant_string(cmake_args)` | common.py | Convertit les flags CMake en chaîne `generate_resources.py --variant` (par ex. `16mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | common.py | Calcule le chemin de sortie de l'installateur pour n'importe quelle variante |
| `generate_resources(cmake_args, build_dir)` | common.py | Appelle `generate_resources.py` pour le binaire de partition UI |
| `copy_factory_artifacts(cmake_args)` | common.py | Met en place le bootloader/les partitions depuis `Factory/installer/` dans le répertoire d'installateur du firmware ; déclenche une recompilation automatique de la variante d'usine si les artefacts sont absents ou incomplets |
| `prepare_build_dir(build_dir)` | common.py | Crée le répertoire de build et écrit le marqueur `.idf_target` ; efface le répertoire si le marqueur indique une autre cible (empêche la corruption du CMakeCache entre cibles) |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | Exécute `idf.py build` ; respecte `--jobs=N` via `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | Exécute uniquement `idf.py reconfigure` (pas de build) |
| `_package_user_resources_kit(...)` | common.py | Assemble un kit autonome de ressources UI pour carte SD sous `installer/<variant>/ui_resources_kit/` |
| `generate_flash_map(config)` | common.py | Appelle `flash_mgr.py --generate` pour écrire `flash_map.json` |
| `_log_firmware_artifacts(...)` | common.py | Ajoute un enregistrement horodaté à `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | common.py | Vérifie que `Factory/installer/` contient au moins un `bootloader_*.bin` (répertoire vide = incomplet) |

---

## Pipeline de build — flux de données

```mermaid
flowchart LR
    subgraph Entrées
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "pipeline common.py"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["copie des artefacts"]
        PKT["paquetage du kit"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## Modifications du build a14

- Le nom du répertoire d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `16mb_serial_marlin` (préparation pour Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Catégories de flags CMake

`ROOT_CMAKE_OPTIONS` réinitialise tous les flags connus avant que chaque variante n'applique ses propres sélections. Les flags sont regroupés par thème :

```mermaid
mindmap
  root((Options CMake))
    Sélection de la carte
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... toutes les cartes listées"
    Mémoire
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    Cible de firmware
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    Transports
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    Interface / Périphériques
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    Services réseau
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    Fonctionnalités optionnelles
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## Relation avec la variante d'usine

La variante d'usine (`factory_16mb`) utilise un **`CMakeLists.txt` séparé** dont la racine est `boards/esp32s3_8048s070c/Factory/` et non la racine du dépôt. Sa compilation produit l'application de récupération (voir [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)) et place ses binaires dans `Factory/installer/ESP3D-FACTORY_16MB/`.

Les variantes de firmware dépendent de ces artefacts d'usine :

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as Compilation Factory
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build (micrologiciel)
    CM->>CM: copy_factory_artifacts()
    CM->>CM: vérifier Factory/installer/ESP3D-FACTORY_16MB/
    alt Artefacts manquants ou incomplets
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ rempli
    end
    CM->>INS: copier bootloader_16MB.bin
    CM->>INS: copier partitions_16MB.bin
    CM->>INS: copier ota_data_initial.bin
    CM->>INS: copier ui_resources_16MB_*.bin
    CM->>INS: écrire installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **Vérification d'exhaustivité :** `_factory_artifacts_complete` vérifie que le répertoire de l'installateur d'usine contient au moins un fichier `bootloader_*.bin`. Un répertoire qui existe mais qui est vide (créé par `file(MAKE_DIRECTORY)` de CMake lors de la configuration, mais jamais compilé avec succès) est traité comme un répertoire manquant et déclenche une reconstruction automatique de la variante d'usine.

> **Profondeur de `--clean` :** Lorsque `--clean` est appliqué à la variante d'usine, `build_variant` supprime également tout ancien `CMakeCache.txt` présent dans le *répertoire parent* de `build_dir` (par ex. `Factory/build/`), ce qui couvre les anciennes compilations qui ont exécuté `idf.py` sans l'option `-B <subdir>` et ont laissé des artefacts au mauvais endroit.

---

## Isolation de la cible IDF

`prepare_build_dir` écrit un fichier marqueur `.idf_target` dans chaque répertoire de compilation afin d'y consigner qu'il a été configuré pour `esp32s3`. Si une compilation ultérieure détecte une incompatibilité — par exemple parce que le répertoire a été utilisé auparavant pour une autre puce — elle vide entièrement le répertoire avant de continuer, ce qui évite toute contamination croisée du CMakeCache.

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← contents: "esp32s3"
```

---

## Contexte spécifique à la carte

| Propriété | Valeur |
|---|---|
| MCU | ESP32-S3 |
| Affichage | 800 × 480, RGB parallèle |
| Toucher | Capacitif (suffixe `c` dans le nom de la carte) |
| Flash | 16 MB (toutes les variantes) |
| Cible IDF | `esp32s3` (imposée via le marqueur `.idf_target`) |
| Table de partitions | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| Chaîne de résolution de l'interface | `res_800_480` (doit correspondre à `RESOLUTION_SCREEN` dans `board_config.cmake`) |
| Surchets sdkconfig | `sdkconfig.16mb.wifi`, `sdkconfig.16mb.serial` |
| Composant BSP | `boards/esp32s3_8048s070c/components/bsp/` |

La constante `RESOLUTION` (`res_800_480`) est utilisée par `generate_resources.py` pour sélectionner les bonnes ressources d'images et de polices dans l'arborescence partagée `resources/`.

---

## Intégration avec `build_mgr.py`

[`build_mgr.py`](tools_build_scripts.md) détecte les variantes de cette carte en parcourant tous les fichiers `boards/*/build_scripts/variants.py` du dépôt. Il délègue l'exécution de chaque variante à `build_one.py` par l'intermédiaire d'un sous-processus, en transmettant les options `--clean`, `--check`, `--dev` et `--jobs=N`.

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

Vous pouvez aussi appeler `build_one.py` directement pour un flux de travail plus rapide sur une seule variante :

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## Intégration des ressources UI

Chaque variante de firmware nécessite un binaire de partition flash `ui_resources` correspondant. `common.py` le génère automatiquement *avant* de compiler le firmware, en appelant `generate_resources.py` avec des paramètres propres à la variante, dérivés des options CMake :

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**Sorties injectées dans la compilation:**

| Fichier | Destination | Rôle |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | Binaire de partition flashé en même temps que le firmware |
| `esp3d_ui_offsets.h` | `main/display/` | ID d'images et de polices compilés dans le firmware |
| `esp3d_theme_palettes.h` | `main/display/` | Couleurs de repli des thèmes compilées dans le firmware |
| `esp3d_lang_packs.h` | `main/display/` | ID des emplacements de langue compilés dans le firmware |
| `ui_resources_manifest_*.json` | `build/<variant>/` | Entrée de `package_user_resources_kit.py` |

Pour le format du binaire de partition d'interface, voir [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).  
Pour personnaliser les icônes et les polices avec le kit par carte SD, voir [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md).

---

## Cartes sœurs équivalentes

Ce module suit le même schéma à trois fichiers que les autres cartes ESP32-S3. Les différences entre les cartes se situent dans le BSP, et non dans les scripts de compilation :

| Module de scripts de compilation de la carte | Résolution | Interface d'affichage |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | RGB parallèle (ST7262) |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | RGB parallèle (ST7262) |
| **`esp32s3_8048s070c_build_scripts`** (ce document) | **800 × 480** | **RGB parallèle** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | RGB parallèle |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | RGB parallèle |

---

## Documentation associée

| Document | Sujet |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | BSP : initialisation de l'affichage, toucher, intégration LVGL pour cette carte |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Application de récupération d'usine construite par `factory_16mb` |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format de la partition `ui_resources`, disposition binaire, mécanismes de mise à jour par carte SD |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Comment ajouter/remplacer des icônes et des polices ; flux de travail du kit par carte SD |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Conventions de compilation communes aux cartes et intégration d'une nouvelle carte |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture du pilote RGB parallèle, calculs de rotation/orientation |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilité des fonctionnalités ; politique de transport WiFi + Socket Client |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Recommandations sur la fragmentation du tas pour les configurations série + WiFi |
