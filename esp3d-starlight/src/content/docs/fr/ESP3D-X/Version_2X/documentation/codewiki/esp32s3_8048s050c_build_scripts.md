---
title: "ESP32S3-8048S050C Scripts de build"
---

# ESP32S3-8048S050C Scripts de build

## Introduction

Le module `esp32s3_8048s050c_build_scripts` fournit l'automatisation de build basée sur Python pour la carte **ESP32S3-8048S050C** — un panneau d'affichage capacitif tactile de 5 pouces 800×480 piloté par une interface parallèle RGB (contrôleur ST7262). C'est l'une des cartes à l'écran le plus grand de la famille des boîtiers de commande, et elle utilise le même schéma à trois scripts partagé par toutes les cartes dans `boards/` :

| Fichier | Objectif |
|---|---|
| `variants.py` | Déclare toutes les configurations compilables sous forme de dictionnaires nommés |
| `common.py` | Implémente le pipeline de build complet que chaque variante traverse |
| `build_one.py` | Point d'entrée CLI : sélectionne une seule variante et transmet l'exécution à `common.py` |

Ce module travaille à la **racine du dépôt** (pour le firmware de production) et dans `boards/esp32s3_8048s050c/Factory/` (pour l'image de récupération d'usine). Il produit des répertoires d'installation autonomes utilisés par la chaîne d'outils de flashage.

---

## Architecture du module

```mermaid
graph TD
    CLI["build_one.py\n(point d'entrée CLI)"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"importe"| VAR
    CLI -->|"importe"| COM
    COM -->|"lit le dictionnaire de config"| VAR

    subgraph "internes de common.py"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## Structure des répertoires

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## Référence des composants

### `variants.py` — Définitions des variantes de build

#### `make_variant_args(*on_flags) → list[str]`

La fabrique de listes d'arguments CMake. Elle commence par passer **toutes** les options CMake connues à `OFF` (via `DEFAULT_OFF_CMAKE_ARGS`, construit à partir de `ROOT_CMAKE_OPTIONS`), puis réactive de manière sélective uniquement les drapeaux passés en arguments.

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Cette approche par « liste blanche » garantit que des valeurs en cache obsolètes provenant d'un build précédent d'une autre carte ou d'une autre configuration ne peuvent jamais se propager dans le build actuel.

#### `ROOT_CMAKE_OPTIONS`

La liste exhaustive des options booléennes CMake mutuellement exclusives et additives que `make_variant_args` réinitialise. Elles correspondent directement aux déclarations `OPTION()` du `CMakeLists.txt` de premier niveau du projet.

| Catégorie | Options |
|---|---|
| **Sélection de la carte** | `ESP32S3_8048S050C`, `ESP32S3_8048S043C`, `ESP32S3_8048S070C`, `ESP32S3_4827S043C`, `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (toutes les cartes) |
| **Mémoire flash** | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| **Firmware cible** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_NONE` |
| **Transport** | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| **Services** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `UPDATE_SERVICE`, `NOTIFICATIONS_SERVICE`, `CAMERA_SERVICE` |
| **Web / Auth** | `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBUI_SERVER`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — Firmware de production

| Clé | Carte | Mémoire | Radio | Firmware CNC | Notes |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Client socket, mDNS, Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | Serial | FluidNC | Minimal, sans réseau |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | Serial | GRBL | Minimal, sans réseau |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Client socket, mDNS, Lua |

Toutes les variantes de production partagent :
- `cwd` = `REPO_ROOT` (CMakeLists.txt du firmware principal)
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — Firmware de récupération

| Clé | Mémoire | `cwd` | Répertoire de build |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

Les drapeaux CMake de la variante d'usine sont minimaux — seule la taille de la mémoire est définie, sans drapeau de sélection de carte ni de service. Le `CMakeLists.txt` de l'application d'usine s'occupe du reste. Voir [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md).

---

### `common.py` — Pipeline de build

#### Constantes de la carte

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` est figée à `"res_800_480"` (800 × 480 pixels) et est transmise à `generate_resources.py` pour sélectionner les tailles d'icônes et de polices correctes pour cet écran. Si `board_config.cmake` modifiait un jour `RESOLUTION_SCREEN`, cette constante devrait être mise à jour en conséquence.

#### `build_variant(config) → int`

Le point d'entrée principal du build. Retourne `0` en cas de succès, une valeur non nulle en cas d'échec.

```mermaid
flowchart TD
    A([build_variant appelé]) --> B{option --clean ?}
    B -->|Oui| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([retourne 0])
    B -->|Non| D[prepare_build_dir\nécrit le marqueur .idf_target]
    D --> E[generate_resources\nui_resources .bin + en-tête des décalages]
    E --> F{ressources OK ?}
    F -->|Non| FAIL1([retourne un code non nul])
    F -->|Oui| G[run_cmake_build\nidf.py build]
    G --> H{build OK ?}
    H -->|Non| FAIL2([retourne un code non nul])
    H -->|Oui| I[_show_size_report]
    I --> J{cwd == REPO_ROOT ?}
    J -->|Pas d'étape factory| OK([retourne 0])
    J -->|Oui| K[copy_factory_artifacts\nbootloader + partitions + factory.bin]
    K --> L{artefacts OK ?}
    L -->|Non| FAIL3([retourne 1])
    L -->|Oui| M[vérifier le bootloader dans l'installateur]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([retourne 0])
```

#### `check_variant(config) → int`

Exécute `idf.py reconfigure` sans compiler. Sert à valider rapidement la configuration CMake (conflits de drapeaux, dépendances manquantes). Le drapeau `--check` dans `build_one.py` transmet l'exécution à cette fonction.

#### `build_config_name(cmake_args) → str`

Dérive le nom du sous-répertoire d'installation à partir des drapeaux CMake. Format :

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

Exemples :
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

Dérive la chaîne `--variant` destinée à `generate_resources.py`. Format :

```
<mem>mb_<transport>_<fw>
```

Exemples : `16mb_wifi_fluidnc`, `16mb_serial_grbl`. Retourne `None` pour les combinaisons non reconnues, ce qui ignore silencieusement la génération des ressources et l'emballage du kit.

#### `generate_resources(cmake_args, build_dir) → int`

Appelle `tools/build_scripts/generate_resources.py` (voir [tools_build_scripts.md](tools_build_scripts.md)) pour produire :
- `ui_resources_<variant>.bin` — l'image de partition
- `esp3d_ui_offsets.h` — l'en-tête des offsets de symboles inclus par le firmware

Si un répertoire `boards/esp32s3_8048s050c/resources/` existe, il est passé via `--board-resources` afin d'injecter des remplacements d'icônes et de polices spécifiques à la carte avant les valeurs par défaut partagées. Voir le [guide de développement des ui_resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

#### `copy_factory_artifacts(cmake_args) → int`

Copie les trois artefacts d'usine depuis `Factory/installer/ESP3D-FACTORY_16MB/` vers le répertoire de sortie de l'installation :

| Fichier | Description |
|---|---|
| `bootloader_16MB.bin` | Bootloader personnalisé (peut inclure des hooks d'usine) |
| `partitions_16MB.bin` | Binaire de la table de partition |
| `factory_16MB.bin` | Application de test d'usine + récupération OTA |

Si les artefacts d'usine sont absents ou incomplets (répertoire vide provenant d'un build précédent en échec), `_build_missing_factory()` est appelé pour déclencher automatiquement un build d'usine avant de continuer.

`_factory_artifacts_complete()` protège contre le cas limite où le `file(MAKE_DIRECTORY)` de cmake, lors de la configuration, crée un répertoire vide, qui semblerait sinon présent mais produirait une image de flashage invalide.

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Écrit un fichier marqueur `.idf_target` contenant `"esp32s3"` dans le répertoire de build. Lors des appels suivants, le marqueur est relu et comparé ; si la cible a changé (par exemple, le même chemin `build/` a été réutilisé pour un build ESP32-C3), le répertoire est effacé automatiquement avant de continuer.

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Invoque `tools/build_scripts/package_user_resources_kit.py` (voir [tools_build_scripts.md](tools_build_scripts.md)) pour assembler un dossier `ui_resources_kit/` autonome à l'intérieur du répertoire d'installation. Les utilisateurs finaux peuvent utiliser ce kit pour personnaliser les icônes et les polices sans cloner le dépôt.

#### `_get_jobs_env_value() → str | None`

Analyse un argument optionnel `--jobs=N` transmis par `build_mgr.py`. Comme `idf.py` ne possède pas de drapeau CLI `-j`, la valeur est injectée via la variable d'environnement `CMAKE_BUILD_PARALLEL_LEVEL`, que l'étape `cmake --build` sous-jacente respecte quel que soit le générateur CMake.

---

### `build_one.py` — Point d'entrée CLI

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` fusionne `FACTORY_VARIANTS` et `VARIANTS` en un seul dictionnaire de recherche, afin que les deux catégories soient accessibles depuis la même commande.

---

## Pipeline de build — Flux de données

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Système de fichiers

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - écrit le marqueur .idf_target
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: écrit ui_resources_16mb_wifi_fluidnc.bin
    GR-->>FS: écrit esp3d_ui_offsets.h
    CM->>IDF: idf.py -B build_dir [cmake flags] build
    IDF-->>FS: écrit le firmware .bin, .elf, .map
    CM->>IDF: idf.py size  (rapport de taille)
    CM->>FS: copie Factory/installer/ESP3D-FACTORY_16MB/ → installer/
    CM->>FS: copie ui_resources_*.bin → installer/
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: écrit installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: ajoute à installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>FS: écrit installer/flash_map.json
    CM-->>BO: retourne 0
    BO-->>Dev: sort avec le code 0
```

---

## a14 Modifications de la compilation

- Le nom du répertoire de l'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est transmis à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `16mb_serial_marlin` (préparation pour Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Détails de la configuration des variantes

### Variantes WiFi (`16mb_wifi_fluidnc`, `16mb_wifi_grblhal`)

```mermaid
graph LR
    subgraph "Options activées"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\nor GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

Les variantes WiFi utilisent `SOCKET_CLIENT_SERVICE` (socket TCP vers le contrôleur CNC) plutôt que `WEBUI_SERVER`. Il s'agit du modèle produit « WiFi CNC » décrit dans l'architecture du projet — le WiFi est réservé au lien de transport CNC. `SSDP_SERVICE` et `WEBUI_SERVER` ne sont **pas** activés (ils entrent en conflit avec `SOCKET_CLIENT_SERVICE` selon `cmake/sanity_check.cmake`). Voir [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Variantes série (`16mb_serial_fluidnc`, `16mb_serial_grbl`)

Empreinte minimale : seuls `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` et `UPDATE_SERVICE` sont activés. Aucune pile réseau n'est initialisée, ce qui maximise la DRAM disponible pour l'interface et l'hôte GCode. Pas non plus de moteur Lua.

---

## Exigences d'environnement

| Exigence | Notes |
|---|---|
| **Python ≥ 3.8** | `subprocess`, f-strings, `os.path` |
| **ESP-IDF v5.4.3** | Chemin issu de la variable d'environnement `IDF_PATH` ; la valeur de repli par défaut est un chemin Windows |
| **`IDF_TARGET`** | Défini automatiquement à `esp32s3` par les scripts ; ne pas le remplacer |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | Facultatif ; transmis depuis `--jobs=N` |

---

## Répertoire de sortie de l'installateur

Après une compilation réussie d'une variante de production, le répertoire de l'installateur contient tout le nécessaire pour flasher un appareil depuis zéro :

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### Format de `installer_history.log`

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## Relation avec les autres scripts de compilation de cartes

Tous les modules de scripts de compilation de cartes suivent le même modèle à trois fichiers. Les scripts de l'ESP32S3-8048S050C sont les plus proches de ceux des cartes sœurs à panneau RGB :

| Module | Écran | Résolution | Différence clé |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | Écran plus petit, chaîne de compilation identique par ailleurs |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | Écran plus grand, chaîne de compilation identique |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | Fournisseur alternatif de panneau 7" |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | Écran SPI, ILI9341, outils Factory supplémentaires |

Tous ces modules appellent le même outillage partagé dans [tools_build_scripts.md](tools_build_scripts.md) (`generate_resources.py`, `package_user_resources_kit.py`) et le même `flash_mgr.py`.

---

## Utilisation

### Compiler une seule variante

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### Compiler toutes les variantes (via le gestionnaire de compilation)

Le script `tools/build_scripts/build_mgr.py` (voir [tools_build_scripts.md](tools_build_scripts.md)) orchestre les compilations multi-cartes et multi-variantes et appelle `build_one.py` pour chaque entrée. Il transmet `--jobs=N` pour la compilation parallèle.

### Remplacer le chemin d'IDF

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## Ajouter une nouvelle variante

1. Ouvrez `variants.py`.
2. Appelez `make_variant_args(...)` avec les drapeaux requis et ajoutez une entrée à `VARIANTS` :

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. Vérifiez que la nouvelle clé de variante est reconnue par `resource_variant_string()` dans `common.py` — ajoutez-y un mappage de transport si nécessaire.
4. Vérifiez la compatibilité des contraintes de compilation avec `cmake/sanity_check.cmake` avant d'activer des combinaisons de services (par ex. BT et WiFi ne peuvent pas coexister ; `SOCKET_CLIENT_SERVICE` exclut `WEBUI_SERVER`). Voir [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Documentation associée

- **Couche BSP** : [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) — `board_init()`, flush LVGL, pilote tactile, vsync, garde d'accès SD
- **Application Factory** : [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) — hooks du bootloader, récupération OTA, menu de mise à jour SD
- **Outillage partagé** : [tools_build_scripts.md](tools_build_scripts.md) — `generate_resources.py`, `build_mgr.py`, `package_user_resources_kit.py`
- **Ressources UI** : [ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — format de partition, remplacements spécifiques à la carte, mise à jour par carte SD
- **Matrice des fonctionnalités** : [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modèle d'utilisation WiFi/CNC, exclusions de services
- **Contraintes mémoire** : [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — budgets de tas par configuration de transport
- **Architecture d'affichage** : [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — panneau parallèle RGB, spécificités ST7262
