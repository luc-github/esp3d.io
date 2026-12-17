---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## Introduction

Le module `esp32s3_bzm_tft35_gt911_build_scripts` contient l'automatisation de build Python spécifique à la carte pour la cible matérielle **ESP32-S3 BZM TFT35 GT911** — une carte ESP32-S3 avec un écran SPI ST7796 480×320 et un contrôleur tactile capacitif GT911.

Ces scripts se trouvent dans `boards/esp32s3_bzm_tft35_gt911/build_scripts/` et constituent le point d'entrée unique et faisant autorité pour compiler, empaqueter et installer toute variante de firmware de cette carte. Ils orchestrent l'ensemble du pipeline : génération des ressources UI, builds cmake ESP-IDF via `idf.py`, gestion des artefacts factory, packaging de l'installateur et génération de la flash-map.

Le module est une instance d'un schéma de build spécifique à la carte répété dans toute la couche BSP ; ses homologues suivent une structure identique à trois fichiers. Lorsque ces cartes diffèrent sur le plan matériel (pilote d'écran, contrôleur tactile, résolution, mémoire), les différences sont entièrement isolées dans `variants.py` et les fichiers `CMakeLists.txt` / `sdkconfig` de la carte — la logique du pipeline dans `common.py` est partagée par convention.

---

## Architecture

### Structure du module

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### Relations entre les composants

```mermaid
graph TD
    A[build_one.py\n::main] -->|recherche la configuration de variante| B[variants.py\n::make_variant_args]
    A -->|délègue à| C[common.py\n::build_variant]
    A -->|délègue à| D[common.py\n::check_variant]

    B --> E[VARIANTS dict\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[FACTORY_VARIANTS dict\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[Artefacts d'usine\nbootloader + partitions]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### Position dans le système global

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\nappli usine + bootloader]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[firmware .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|appelle| GR
    BS -->|appelle idf.py| BSP
    BS -->|copie depuis| FAC
    BS -->|appelle| PK
    BS -->|appelle| FM
    BS -->|produit| Output
```

> Voir [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) pour la couche BSP à l'exécution que ce build cible.  
> Voir [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) pour l'application factory dont les artefacts sont consommés ici.  
> Voir [tools_build_scripts.md](tools_build_scripts.md) pour la chaîne d'outils partagée de génération des ressources appelée par ces scripts.

---

## Référence des composants

### `variants.py` — Matrice des variantes

#### `make_variant_args(*on_flags)`

Le fondement du système de variantes. Il produit une liste complète d'arguments cmake `-D` en :

1. Partant de `DEFAULT_OFF_CMAKE_ARGS` — toutes les options cmake connues (sélecteurs de carte, mémoire, PSRAM, transports, cibles de firmware, fonctionnalités) explicitement réglées sur `OFF`.
2. En complétant cette liste avec chaque argument `on_flags` formaté sous la forme `-D <flag>` (contenant déjà `=ON`).

**Pourquoi tout à OFF d'abord ?**  
Le cmake d'ESP-IDF met les valeurs en cache entre les builds. Sans remettre explicitement à zéro chaque option, un cache obsolète provenant d'une variante précédente pourrait activer silencieusement des fonctionnalités dans un nouveau build. La base tout-à-OFF empêche la contamination entre variantes.

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### Registre des variantes

Toutes les variantes sont définies comme des dicts Python dans `VARIANTS` et `FACTORY_VARIANTS`. Chaque entrée contient :

| Clé | Description |
|-----|-------------|
| `name` | Chaîne d'identifiant canonique |
| `cmake` | Liste des arguments `-D` produits par `make_variant_args` |
| `cwd` | Répertoire de travail pour `idf.py` (`REPO_ROOT` pour le firmware, `FACTORY_DIR` pour la factory) |
| `build_dir` | Chemin absolu du répertoire de build cmake |

**Variantes de firmware (`VARIANTS`)**

| Nom de la variante | Mémoire | Transport | Firmware | Fonctionnalités notables |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (client socket) | FluidNC | mDNS, LUA, UI TFT, tactile |
| `8mb_serial_fluidnc` | 8 MB | série UART | FluidNC | UI TFT, tactile |
| `8mb_serial_grbl` | 8 MB | série UART | GRBL | UI TFT, tactile |
| `8mb_wifi_grblhal` | 8 MB | WiFi (client socket) | grblHAL | mDNS, UI TFT, tactile |

**Variante factory (`FACTORY_VARIANTS`)**

| Nom de la variante | Mémoire | Rôle |
|---|---|---|
| `factory_8mb` | 8 MB | Flash initiale : bootloader personnalisé + table de partitions + application factory |

> **Note** : Les variantes factory définissent `cwd = FACTORY_DIR` (le sous-répertoire `Factory/`) et sont compilées séparément du firmware principal. Elles produisent le bootloader et les binaires de partitions dont dépendent toutes les variantes ordinaires.

#### Constantes spécifiques à la carte

| Constante | Valeur | Rôle |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | Transmise à `generate_resources.py` pour sélectionner les bonnes tailles d'icônes/polices pour l'écran ST7796 480×320 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Imposée à l'environnement de build pour empêcher une divergence de cible IDF due aux réglages de VSCode ou du shell |

---

### `common.py` — Moteur du pipeline de build

#### `build_variant(config)`

La fonction de build principale. Exécute le pipeline complet pour un dict de configuration de variante donné.

```mermaid
flowchart TD
    Start([build_variant appelé]) --> Clean{--clean ?}
    Clean -->|Oui| Wipe[effacer build_dir\neffacer installer_dir\nretourner 0]
    Clean -->|Non| Prep[prepare_build_dir\nétiqueter le dossier avec .idf_target]

    Prep --> GenRes[generate_resources\npartition ui_resources .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{échec ?}
    ResFail -->|Oui| Fail([ÉCHEC])
    ResFail -->|Non| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{échec ?}
    CMakeFail -->|Oui| Fail
    CMakeFail -->|Non| Size[_show_size_report\nidf.py size]

    Size --> IsMain{cwd == REPO_ROOT ?\nvariante de firmware}
    IsMain -->|Non - variante d'usine| Done([OK])
    IsMain -->|Oui| CopyFac[copy_factory_artifacts\nbootloader + partitions]
    CopyFac --> FacFail{échec ?}
    FacFail -->|Oui| Fail
    FacFail -->|Non| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**Comportements clés** :

- `--clean` saute le build entier et ne supprime que les artefacts — il retourne `0` immédiatement après le nettoyage.
- Pour les variantes factory (`cwd != REPO_ROOT`), seules les étapes jusqu'à `_show_size_report` sont exécutées. Les étapes de packaging des artefacts sont sautées.
- Si `copy_factory_artifacts` détecte des binaires factory manquants, il **déclenche automatiquement un build factory** avant de continuer. Cela garantit que le bootloader et la table de partitions sont toujours disponibles.

#### `check_variant(config)`

Un mode de vérification léger qui exécute `idf.py reconfigure` (configuration cmake uniquement) sans compiler. Utilisé avec l'option `--check` dans `build_one.py`. Utile pour valider les flags cmake et le sdkconfig sans le coût complet du build.

#### Utilitaires de génération des ressources

| Fonction | Rôle |
|---|---|
| `resource_variant_string(cmake_args)` | Convertit les flags cmake en chaîne de variante pour `generate_resources.py` (par ex. `8mb_wifi_fluidnc`). Retourne `None` pour les variantes factory, qui n'ont pas de partition de ressources UI. |
| `generate_resources(cmake_args, build_dir)` | Appelle `tools/build_scripts/generate_resources.py` avec les arguments `--variant`, `--resolution`, `--partition-csv` et `--out` corrects. Passe éventuellement `--board-resources` si un répertoire `resources/` existe sous la racine de la carte. |

#### Gestion du répertoire de build

| Fonction | Rôle |
|---|---|
| `prepare_build_dir(build_dir)` | S'assure que `build_dir` existe et écrit un fichier marqueur `.idf_target`. Appelle d'abord `_ensure_clean_build_dir` pour effacer le répertoire si la cible en cache ne correspond pas à `esp32s3`. |
| `_ensure_clean_build_dir(build_dir)` | Lit `.idf_target` dans un répertoire de build existant. Si la valeur ne correspond pas à `EXPECTED_IDF_TARGET`, le répertoire est supprimé avec `shutil.rmtree` afin d'éviter toute corruption entre cibles. |

#### Gestion des artefacts factory

| Fonction | Rôle |
|---|---|
| `copy_factory_artifacts(cmake_args)` | Copie les binaires du bootloader et des partitions depuis `Factory/installer/ESP3D-FACTORY_8MB/` vers `installer/<variant>/`. Ignore `size_report.txt` pour éviter d'écraser le rapport propre à la variante de firmware. |
| `_factory_artifacts_complete(source_dir)` | Retourne `True` uniquement si `source_dir` existe et contient au moins un fichier `bootloader_*.bin`. Un répertoire vide (cmake configuré mais jamais buildé) est traité comme un répertoire manquant. |
| `_build_missing_factory(source_dir)` | Repère la variante factory dont la sortie d'installateur correspond à `source_dir` et appelle `build_variant` dessus. Utilisé pour les rebuilds factory automatiques. |

#### Packaging de l'installateur

| Fonction | Rôle |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copie tous les fichiers `ui_resources_*.bin` depuis le répertoire de build vers le répertoire de l'installateur. |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Appelle `tools/build_scripts/package_user_resources_kit.py` pour assembler le répertoire autonome `ui_resources_kit/` — un bundle indépendant que les utilisateurs finaux peuvent utiliser pour personnaliser les icônes, les polices et les couleurs du thème sans un checkout complet du dépôt. Nécessite un manifeste JSON produit par `generate_resources.py`. |
| `generate_flash_map(config)` | Appelle `tools/flash_scripts/flash_mgr.py --generate` pour produire le JSON de flash-map de la variante, que l'installateur web et les outils de flash utilisent pour savoir exactement quoi flasher à quelle adresse. |
| `_log_firmware_artifacts(...)` | Ajoute une section horodatée à `installer_history.log` classant chaque fichier comme `FACTORY` ou `FIRMWARE` à des fins d'audit. |

#### Utilitaires de nommage cmake

| Fonction | Rôle |
|---|---|
| `build_config_name(cmake_args)` | Déduit le nom lisible par un humain du répertoire de sortie de la variante (par ex. `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`) à partir des flags cmake. Utilisé à la fois pour `installer/<subdir>` et pour les entrées de log. |
| `installer_dir_for(config)` | Retourne le chemin absolu de sortie de l'installateur pour n'importe quelle configuration de variante. Les variantes ordinaires correspondent à `REPO_ROOT/installer/<build_config_name>`. Les variantes factory correspondent à `Factory/installer/ESP3D-FACTORY_8MB`. |
| `parse_cmake_flags(cmake_args)` | Analyse une liste d'arguments cmake `-D` en un dict `{name: value}`. Gère les deux formes `-D NAME=VALUE` (deux jetons) et `-DNAME=VALUE` (un seul jeton). |

#### Gestion de l'environnement et de l'IDF

| Fonction | Rôle |
|---|---|
| `ensure_idf_py()` | Vérifie que `idf.py` existe dans `IDF_PATH/tools/idf.py`. Affiche une erreur explicite et quitte s'il n'est pas trouvé. `IDF_PATH` est lu depuis l'environnement (par défaut `C:\Users\luc\esp\v5.4.3\esp-idf`). |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Assemble et exécute `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`. Force `IDF_TARGET=esp32s3` dans l'environnement du sous-processus. Transmet `CMAKE_BUILD_PARALLEL_LEVEL` si `--jobs=N` a été fourni. |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Identique à `run_cmake_build` mais exécute `reconfigure` au lieu de `build`. |
| `_get_jobs_env_value()` | Parcourt `sys.argv` pour y trouver un argument `--jobs=N` transmis par `build_mgr.py`. La valeur est transmise via `CMAKE_BUILD_PARALLEL_LEVEL` car `idf.py` n'accepte pas d'option `-j` en ligne de commande. |

---

### `build_one.py` — point d'entrée CLI

#### `main()`

L'interface en ligne de commande autonome permettant de cibler une seule variante nommée.

**Utilisation** :
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**Comportement** :
1. Analyse `sys.argv` pour extraire le nom de la variante et les drapeaux d'options.
2. Fusionne `FACTORY_VARIANTS` et `VARIANTS` en un seul dictionnaire de recherche.
3. Si aucun nom n'est fourni, affiche la liste des variantes disponibles et quitte avec le code 1.
4. Si le nom est inconnu, affiche une erreur et quitte avec le code 1.
5. `--check` : appelle `check_variant()` (reconfigure cmake uniquement).
6. Par défaut : appelle `build_variant()` (chaîne de compilation complète).

**Exemples** :
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` est généralement appelé par `build_mgr.py` (voir [tools_build_scripts.md](tools_build_scripts.md)) lors de la compilation de toute la matrice de variantes, mais peut aussi être lancé manuellement pour des cycles de développement portant sur une seule variante.

---

## Flux de données

### Chaîne de compilation complète du firmware

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Système de fichiers

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\nécrire le marqueur .idf_target

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\nenv: IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin, firmware.elf, map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: rapport de taille (stdout)

    CM->>FS: copy_factory_artifacts()\nFactory/installer/ESP3D-FACTORY_8MB/ vers installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\nbuild_dir/*.bin vers installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### Dépendance de compilation automatique de la factory

```mermaid
flowchart TD
    FW[Construire la variante de firmware\nc. a. d. 8mb_wifi_fluidnc] --> Check{Artefacts d'usine\nprésents dans\nFactory/installer/ESP3D-FACTORY_8MB/ ?}
    Check -->|Oui - bootloader_8MB.bin trouvé| Copy[Copier vers installer/<variant>/]
    Check -->|Non ou dossier vide| AutoBuild[_build_missing_factory\nConstruit d'abord factory_8mb]
    AutoBuild --> Check2{Construction réussie ?}
    Check2 -->|Oui| Copy
    Check2 -->|Non| Fail[ÉCHEC : artefacts d'usine indisponibles]
    Copy --> Continue[Poursuivre le pipeline firmware]
```

### Mapping de la chaîne de variante de ressources

```mermaid
flowchart LR
    CMake["options cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["options cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["Variante usine\naucune option WIFI/BT/FW"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() ignoré\naucune partition UI pour l'usine"]
```

---

## Modifications de la compilation a14

- Le nom du répertoire d'installation provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` comme `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `8mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Structure de sortie de l'installateur

Après une compilation réussie de `8mb_wifi_fluidnc`, le répertoire `installer/` contient :

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

L'application factory est compilée séparément et stockée dans :

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## Matrice des fonctionnalités des variantes

| Variante | Flash | Transport CNC | Firmware | WiFi | mDNS | LUA | Mise à jour |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Client de socket (TCP) | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | UART série | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | UART série | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Client de socket (TCP) | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

Toutes les variantes de firmware incluent : `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` et `SERIAL_SERVICE` (même les variantes WiFi conservent la liaison série pour le débogage/repli).

> ⚠️ WiFi et Bluetooth sont mutuellement exclusifs sur cette carte (pas de PSRAM). Le BZM TFT35 GT911 n'a aucune variante BT définie — uniquement WiFi ou série. Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) et `cmake/sanity_check.cmake` pour les contraintes sous-jacentes.

---

## Guide du développeur

### Prérequis

- ESP-IDF v5.4.3 installé et `IDF_PATH` défini dans l'environnement (ou le chemin Windows par défaut `C:\Users\luc\esp\v5.4.3\esp-idf` doit être valide).
- Python 3.x avec uniquement la bibliothèque standard (aucune dépendance tierce dans ces scripts).
- Le sdkconfig et le CMakeLists.txt spécifiques à la carte présents dans `boards/esp32s3_bzm_tft35_gt911/`.

### Compiler une seule variante

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### Compiler via build_mgr

Le script partagé `tools/build_scripts/build_mgr.py` peut piloter toutes les variantes de la carte. Il appelle `build_one.py` pour chaque variante et transmet `--jobs=N` pour un cmake parallèle :

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

Voir [tools_build_scripts.md](tools_build_scripts.md) pour la documentation complète de `build_mgr.py`.

### Ajouter une nouvelle variante

1. Ouvrez `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`.
2. Ajoutez une nouvelle entrée à `VARIANTS` en utilisant `make_variant_args()` :

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. Vérifiez que la variante correspond à une chaîne de ressources reconnue en consultant `resource_variant_string()` — le transport doit être l'un de `wifi`, `bt`, `bt_serial`, `bt_ble` ou `serial`.
4. Confirmez les contraintes : BT et WiFi ne peuvent pas être combinés sur cette carte (pas de PSRAM). Voir `cmake/sanity_check.cmake`.

### Nombre de tâches parallèles

Passez `--jobs=N` comme argument de ligne de commande ; `common.py` l'intercepte et définit `CMAKE_BUILD_PARALLEL_LEVEL` :

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Compilations de développement vs production

Par défaut, `PROD_BUILD=ON` est passé à cmake (suppression des symboles de débogage, etc.). Passez `--dev` pour le désactiver :

```bash
python build_one.py 8mb_serial_grbl --dev
```

### Surchamps d'interface web spécifiques à la carte

Placez des PNG d'icônes personnalisés, des polices ou des fichiers de couleurs de thème dans `boards/esp32s3_bzm_tft35_gt911/resources/`. Les scripts de compilation détectent automatiquement ce répertoire et passent `--board-resources` à `generate_resources.py`, ce qui remplace les valeurs par défaut partagées uniquement pour cette carte.

Voir [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) (ui_resources) et [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) pour le flux de travail complet.

---

## Relation avec les cartes sœurs

Toutes les cartes de la couche BSP partagent le même schéma de scripts de compilation à trois fichiers. Les scripts d'`esp32s3_bzm_tft35_gt911` sont structurellement identiques à ceux des cartes sœurs — les différences spécifiques à la carte sont :

| Aspect | esp32s3_bzm_tft35_gt911 | Exemple : esp32s3_8048s070c |
|---|---|---|
| Constante `RESOLUTION` | `res_480_320` | `res_800_480` |
| Drapeau cmake de la carte | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| Pilote d'affichage | ST7796 SPI | ST7262 RGB parallèle |
| Contrôleur tactile | GT911 (capacitif I2C) | GT911 (capacitif I2C) |
| Variantes définies | 4 firmware + 1 factory | ensemble de variantes différent |

Pour la documentation des cartes sœurs, voir leurs fichiers `*_build_scripts.md` respectifs (par ex. [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)).
