---
title: "Scripts de build ESP32S3_8048S043C"
---

# Scripts de build ESP32S3_8048S043C

Le module `esp32s3_8048s043c_build_scripts` est la couche d'automatisation de build propre à la carte pour la cible matérielle **ESP32S3-8048S043C** — une carte ESP32-S3 avec un écran parallèle RGB 800×480 et 16 MB de flash. Ses trois scripts Python encapsulent `idf.py` d'ESP-IDF pour produire des paquets d'installation de firmware entièrement cohérents entre eux : partition des ressources UI, binaire du firmware, bootloader d'usine et table de partition, JSON de flash map, et un kit de personnalisation utilisateur autonome, le tout dans un seul pipeline reproductible.

---

## Table des matières

1. [Aperçu du module](#1-aperçu-du-module)
2. [Architecture](#2-architecture)
3. [Structure des fichiers](#3-structure-des-fichiers)
4. [Concepts clés](#4-concepts-clés)
5. [Référence des composants](#5-référence-des-composants)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [Catalogue de variantes](#6-catalogue-de-variantes)
7. [Flux du processus de build](#7-flux-du-processus-de-build)
8. [Flux de données : assemblage des artefacts](#8-flux-de-données--assemblage-des-artefacts)
9. [Dépendances entre modules](#9-dépendances-inter-modules)
10. [Utilisation](#10-utilisation)
11. [Constantes de la carte et environnement](#11-constantes-de-la-carte-et-environnement)

---

## 1. Aperçu du module

| Propriété | Valeur |
|---|---|
| **Emplacement** | `boards/esp32s3_8048s043c/build_scripts/` |
| **Langage** | Python 3 |
| **Version d'ESP-IDF** | 5.4.3 |
| **Cible IDF** | `esp32s3` |
| **Résolution de la carte** | 800 × 480 (`res_800_480`) |
| **Tailles de flash prises en charge** | 16 MB uniquement |
| **Modules voisins** | Voir [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md), [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

Ce module suit le schéma identique à trois fichiers utilisé par toutes les autres cartes sous `boards/` :

| Fichier | Rôle |
|---|---|
| `variants.py` | Déclare chaque variante constructible sous forme de simple dict Python |
| `build_one.py` | Point d'entrée CLI — nomme une variante et transmet l'appel à `common.py` |
| `common.py` | Moteur de build — orchestre ESP-IDF, la génération des ressources et l'emballage des artefacts |

Pour les outils de build partagés et indépendants de la carte (générateur de ressources, packageur de kit, rapporteur de taille, gestionnaire de build), voir [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

## 2. Architecture

### 2.1 Relations de haut niveau entre les composants

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n(point d’entrée CLI)"]
        CM["common.py\n(moteur de build)"]
        VA["variants.py\n(registre des variantes)"]
    end

    subgraph "Outils partagés (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph "Modules de cartes voisins"
        FAC["esp32s3_8048s043c_factory\n(build de la variante factory)"]
    end

    subgraph "Sortie (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|"recherche du dict de variante"| VA
    BO -->|"build_variant / check_variant"| CM
    CM -->|"idf.py build / reconfigure"| IDF
    CM -->|"generate_resources.py --variant"| GR
    CM -->|"package_user_resources_kit.py"| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|"build auto si des artefacts manquent"| FAC
    IDF -->|"binaire du firmware"| INS
    GR -->|"ui_resources_*.bin"| INS
    FAC -->|"bootloader + table de partitions"| INS
    FM -->|"carte flash *.json"| INS
    PK -->|"ui_resources_kit/"| INS
```

### 2.2 Dépendances au niveau des scripts

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n(reconstruction auto de la factory)"| VA
```

---

## 3. Structure des fichiers

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

Tous les chemins dans `common.py` et `variants.py` sont ancrés sur :

| Ancre | Valeur | Dérivé de |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | racine du dépôt | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | installation d'ESP-IDF | variable d'environnement `$IDF_PATH` (par défaut : `C:\Users\luc\esp\v5.4.3\esp-idf`) |

---

## 4. Concepts clés

### 4.1 Dictionnaire de variantes

Chaque configuration constructible est représentée par un simple dict Python comportant quatre clés :

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

Deux registres existent :
- **`VARIANTS`** — variantes de firmware régulières ; `cwd` vaut `REPO_ROOT`.
- **`FACTORY_VARIANTS`** — variantes d'application d'usine ; `cwd` vaut `boards/esp32s3_8048s043c/Factory/`.

`build_one.py` fusionne les deux avec `{**FACTORY_VARIANTS, **VARIANTS}` afin que chaque nom soit accessible depuis un seul appel CLI.

### 4.2 Valeurs par défaut déterministes (base tout à OFF)

`variants.py` définit `ROOT_CMAKE_OPTIONS` — une liste exhaustive de toutes les options CMake activables du projet (sélection de la carte, taille de mémoire, PSRAM, cible de firmware, transports, fonctionnalités). `make_variant_args()` pré-génère `DEFAULT_OFF_CMAKE_ARGS` qui place toutes les options à `OFF`, puis ne remplace sélectivement que les flags appartenant à la variante demandée :

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

Cela garantit que des valeurs de cache CMake obsolètes provenant d'un build précédent d'une autre variante ne peuvent pas se propager dans la variante courante.

### 4.3 Garde IDF_TARGET

`prepare_build_dir()` dans `common.py` écrit un fichier marqueur `.idf_target` à l'intérieur du répertoire de build. Avant tout build, `_ensure_clean_build_dir()` lit le marqueur et efface entièrement le répertoire de build s'il a été produit pour une autre puce cible. Cela empêche une contamination silencieuse entre MCU lorsque la même machine hôte a récemment compilé pour une autre variante ESP32.

### 4.4 Reconstruction automatique des artefacts d'usine

Les variantes de firmware régulières dépendent des artefacts d'usine (binaire de bootloader personnalisé, table de partition) produits par la variante `factory_16mb`. `copy_factory_artifacts()` vérifie si `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` contient un fichier `bootloader_*.bin`. Sinon — ou si le répertoire est vide parce que `cmake/targets.cmake` l'a recréé sans terminer le build — il exécute automatiquement `build_variant(factory_16mb_config)` avant de poursuivre le build régulier.

### 4.5 Chaîne de variante de ressources

`resource_variant_string(cmake_args)` décode les flags CMake pour les ramener au format de chaîne consommé par `generate_resources.py` (par ex. `16mb_wifi_grblhal`). Elle renvoie `None` pour la variante Factory (qui n'a pas de partition de ressources UI), ce qui amène `generate_resources()` à ignorer silencieusement la génération des ressources pour cette variante.

---

## 5. Référence des composants

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Crée la liste complète d'arguments cmake pour une variante.

| Aspect | Détail |
|---|---|
| **Entrée** | Une ou plusieurs chaînes `"KEY=VALUE"` (les flags à activer) |
| **Sortie** | `list[str]` plate de paires `-D KEY=VALUE` : toutes les options à OFF d'abord, puis les remplacements demandés ajoutés à la suite |
| **Effets de bord** | Aucun — purement fonctionnel |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

Liste maîtresse de toutes les options CMake du projet. Regroupées par catégories :

| Catégorie | Options |
|---|---|
| Sélection de la carte | `ESP32S3_8048S043C`, `ESP32S3_4827S043C`, `ESP32S3_8048S050C`, … (15 cartes au total) |
| Taille de mémoire | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Cible de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_NONE` |
| Transports | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| Fonctionnalités | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `SOCKET_CLIENT_SERVICE`, `UPDATE_SERVICE`, … |

#### `VARIANTS` et `FACTORY_VARIANTS`

Voir la [section 6](#6-catalogue-de-variantes) pour le tableau complet.

---

### 5.2 `build_one.py`

#### `main()`

Point d'entrée CLI. Accepte un nom de variante positionnel ainsi que des flags de mode optionnels.

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| Flag | Comportement |
|---|---|
| *(aucun)* | Build complet de la variante nommée via `build_variant()` |
| `--clean` | Nettoie les répertoires de build et d'installation, puis se termine |
| `--check` | Valide la configuration cmake via `check_variant()` sans compiler |
| `--dev` | Supprime `PROD_BUILD=ON` (build de développement) |
| `--jobs=N` | Définit `CMAKE_BUILD_PARALLEL_LEVEL=N` pour une compilation ninja parallèle |

**Gestion des erreurs** :
- Aucun nom de variante → affiche l'utilisation et les noms disponibles, se termine avec le code 1.
- Nom inconnu → affiche une erreur et la liste des noms valides, se termine avec le code 1.
- Échec du build ou de la vérification → transmet le code de sortie non nul de `common.py`.

---

### 5.3 `common.py`

#### `build_variant(config) → int`

Orchestrateur principal du build. Renvoie 0 en cas de succès, non nul en cas d'échec.

**Pipeline** (dans l'ordre) :

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

Si `cwd != REPO_ROOT` (c'est-à-dire pour la variante d'usine elle-même), les étapes 6 à 10 sont ignorées, car le build d'usine produit son propre répertoire d'installation de manière indépendante.

---

#### `check_variant(config) → int`

Validation à sec. Exécute `idf.py reconfigure` (phase de configuration CMake uniquement) pour détecter les erreurs cmake sans rien compiler. Utile pour les vérifications préalables en CI ou pour valider rapidement de nouvelles définitions de variantes.

---

#### `prepare_build_dir(build_dir)`

Vérifie que `build_dir` existe et appartient à la cible IDF attendue (`esp32s3`). Délégué à `_ensure_clean_build_dir()` qui lit `.idf_target` et efface le répertoire si la cible stockée ne correspond pas à `EXPECTED_IDF_TARGET`. Doit être appelé **avant** que `generate_resources()` n'écrive des fichiers dans `build_dir`, afin que le fichier marqueur existe au démarrage de cmake.

---

#### `generate_resources(cmake_args, build_dir) → int`

Décode `cmake_args` en une chaîne de variante de ressources via `resource_variant_string()`, puis appelle :

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

L'argument `--board-resources` n'est ajouté que si `boards/esp32s3_8048s043c/resources/` existe, ce qui permet des remplacements optionnels d'icônes/polices/thèmes par carte, en plus des valeurs par défaut partagées des ressources. Retourne 0 (ignoré silencieusement) pour les variantes sans variante de ressources reconnue (par ex. Factory).

---

#### `copy_factory_artifacts(cmake_args) → int`

1. Vérifie la présence d'un `bootloader_*.bin` dans `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` (`_factory_artifacts_complete()`).
2. S'il est absent ou si le répertoire est vide : appelle `_build_missing_factory()` qui recherche la configuration factory correspondante dans `FACTORY_VARIANTS` et exécute un `build_variant()` complet dessus.
3. Copie tous les artefacts (hors `size_report.txt`) vers `installer/<config_name>/`.
4. Ajoute une section de log `FACTORY` à `installer_history.log`.

---

#### `build_config_name(cmake_args) → str`

Déduit le nom du sous-répertoire d'installateur à partir des drapeaux cmake. Format :
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

Exemples :
- `ESP32S3_8048S043C_16MB_wifi_fluidnc`
- `ESP32S3_8048S043C_16MB_serial_grbl`
- `ESP32S3_8048S043C_16MB_bt_serial_grblhal`

---

#### `resource_variant_string(cmake_args) → str | None`

Convertit les drapeaux cmake → chaîne de variante de `generate_resources.py`. Format : `<mem>mb_<transport>_<firmware>`.

| Drapeaux cmake mis à ON | Chaîne de variante de ressources |
|---|---|
| `MEMORY_16_MB`, `WIFI_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`, `TARGET_FW_GRBL` (aucun radio explicite) | `16mb_serial_grbl` |
| `MEMORY_16_MB`, `BT_SERIAL_SERVICE`, `TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`, `BT_BLE_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| Variante factory (aucune combinaison mem/fw reconnue) | `None` — génération des ressources ignorée |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

Assemble et exécute :
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

Remplacements d'environnement appliqués au sous-processus :
- `IDF_TARGET=esp32s3` — force la cible correcte, quelle que soit la définition de VS Code / du shell.
- `CMAKE_BUILD_PARALLEL_LEVEL=N` — défini lorsque `--jobs=N` est présent dans `sys.argv` (propagé par `build_mgr.py`).

`PROD_BUILD=ON` est ajouté sauf si `--dev` est présent dans `sys.argv`.

---

#### `generate_flash_map(config)`

Appelle `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (avec `--flash-params boards/esp32s3_8048s043c/flash_params.json` en option). Produit la carte flash JSON de la variante, utilisée par l'installateur web et par `flash_mgr`.

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Trouve le `ui_resources_manifest_*.json` écrit par `generate_resources.py` et appelle :
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

Produit un répertoire autonome (aucun clone du dépôt requis) que les utilisateurs finaux peuvent utiliser pour personnaliser les icônes, les polices et les couleurs de thème via une carte SD. Voir [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

#### Fonctions utilitaires de soutien

| Fonction | Objectif |
|---|---|
| `ensure_idf_py()` | Valide que `idf.py` existe dans `IDF_PATH` ; sort avec une erreur s'il est absent |
| `clean_build_dir(build_dir)` | `shutil.rmtree` sur `build_dir` |
| `parse_cmake_flags(cmake_args)` | Analyse une liste plate `-D KEY=VALUE` en dictionnaire `{KEY: VALUE}` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Exécute `idf.py reconfigure` pour `check_variant()` |
| `_show_size_report(build_dir, cwd)` | Exécute `idf.py size` — informatif, non bloquant |
| `installer_dir_for(config)` | Retourne le chemin du répertoire de sortie de l'installateur pour un dictionnaire de configuration |
| `_factory_artifacts_complete(source_dir)` | Retourne `True` uniquement si le répertoire existe **et** contient un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Résout et compile la variante factory dont le répertoire d'installateur correspond à `source_dir` |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copie `ui_resources_*.bin` du répertoire de build vers le répertoire d'installateur |
| `_log_firmware_artifacts(...)` | Ajoute une section `FIRMWARE` horodatée à `installer_history.log` |
| `_get_jobs_env_value()` | Analyse `--jobs=N` dans `sys.argv` pour `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. Catalogue de variantes

### Variantes de firmware régulières (`VARIANTS`)

| Nom | Mémoire | Radio | Firmware CNC | Services supplémentaires | Répertoire de build |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | Série, mDNS, Socket Client, Lua, Update | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | Série | FluidNC | Update | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | Série | GRBL | Update | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | Série, mDNS, Socket Client, Lua, Update | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

Toutes les variantes régulières activent `TFT_UI_SERVICE=ON` et `TFT_TOUCH_SERVICE=ON`.

### Variantes factory (`FACTORY_VARIANTS`)

| Nom | Mémoire | CWD | Répertoire de build |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

La variante factory produit les artefacts de bootloader personnalisé et de table de partitions dont dépendent toutes les variantes régulières. Elle s'exécute depuis le sous-répertoire `Factory/` et produit sa propre sortie d'installateur sous `Factory/installer/ESP3D-FACTORY_16MB/`. Voir [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) pour les détails de l'application factory.

---

## Modifications de build a14

- Le nom du répertoire d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` comme `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (trailer de build, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `16mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Flux du processus de build

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["Recherche du dict de variante\ndans VARIANTS + FACTORY_VARIANTS"]
    LOOKUP --> MODE{Option ?}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py reconfigure\nvalidation cmake uniquement"]
    CHECK --> CHKRES{result}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "non-0" --> CHKFAIL(["ÉCHEC"])

    MODE -- "--clean" --> CLEAN["Nettoyage de build_dir\nNettoyage de installer_dir\nSi cwd factory : nettoie aussi le dossier de build parent"]
    CLEAN --> CLEANOK(["Terminé - aucun artefact construit"])

    MODE -- "build" --> PREP["prepare_build_dir()\nGarde IDF_TARGET\nCréation du dossier + écriture du marqueur .idf_target"]
    PREP --> GENRES["generate_resources()\nDécodage de resource_variant_string()\nExécution de generate_resources.py\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0 ?}
    RESOK -- non --> FAILRES(["ÉCHEC\ngénération des ressources UI"])
    RESOK -- oui --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\nenv : IDF_TARGET=esp32s3, PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0 ?}
    BUILDOK -- non --> FAILBUILD(["ÉCHEC\nbuild cmake/ninja"])
    BUILDOK -- oui --> SIZE["_show_size_report()\nidf.py size  (informatif)"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT ?}
    FACTCHECK -- "variante factory\ncwd = Factory/" --> DONE

    FACTCHECK -- "variante normale" --> COPYFACT["copy_factory_artifacts()\nVérifie Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\nprésent ?}
    FACTPRES -- non --> AUTOBUILD["_build_missing_factory()\nRecherche de la config factory\nExécution de build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["Copie de bootloader, partitions, ota_data\nvers le dossier installer/config_name/"]
    FACTPRES -- oui --> COPYFACT2
    COPYFACT2 --> VERIFYBL["Vérification du bootloader dans installer/\nAffichage de la taille du fichier dans la console"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\nCopie de ui_resources_*.bin\nde build_dir vers installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\nRecherche de ui_resources_manifest_*.json\nExécution de package_user_resources_kit.py\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\nAjout de la section FIRMWARE\nà installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\nProduit la carte flash *.json"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. Flux de données : assemblage des artefacts

```mermaid
flowchart LR
    subgraph "source des options cmake"
        FLAGS["VARIANTS / FACTORY_VARIANTS\ndicts dans variants.py"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph "idf.py build"
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Build factory (factory_16mb)"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\ncarte des adresses flash"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\ncarte flash *.json\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"arguments cmake"| RESGEN
    FLAGS -->|"arguments cmake"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"manifeste JSON"| KITBUILD
    INSTALLER -->|"chemin du dossier de variante"| FLASHMAP
```

---

## 9. Dépendances inter-modules

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts (ce module)"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "Cartes voisines"
        FAC["esp32s3_8048s043c_factory\nApplication factory + bootloader personnalisé"]
        BSP["esp32s3_8048s043c_bsp\nBoard Support Package"]
    end

    subgraph "Outils de build partagés"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "Outillage d’exécution"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"déclenchement auto si des artefacts manquent"| FAC
    BLDMGR -->|"sous-processus : python build_one.py"| BO
    FAC -->|"binaires du bootloader + de la table de partitions"| CM
    BSP -->|"compilé dans le firmware par idf.py"| ESPIDF
```

**Relation avec `build_mgr.py`** : le script `build_mgr.py` de plus haut niveau de [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) coordonne les builds par lots multi-cartes et multi-variantes en appelant le `build_one.py` de chaque carte comme sous-processus, en transmettant `--jobs=N` pour la compilation parallèle. Ce module est conçu pour être invoqué soit directement par un développeur, soit comme sous-processus de `build_mgr.py`.

---

## 10. Utilisation

### Compiler une variante unique

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### Lister toutes les variantes disponibles

```bash
python build_one.py
```

Sortie :
```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### Nettoyer avant de recompiler

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### Valider la configuration cmake sans compiler

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### Build de développement (ignorer `PROD_BUILD=ON`)

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### Compilation parallèle

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### Environnement requis

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

Si `IDF_PATH` n'est pas défini, `common.py` revient à `C:\Users\luc\esp\v5.4.3\esp-idf` et se termine avec une erreur explicite si `idf.py` n'y est pas trouvé.

---

## 11. Constantes de la carte et environnement

| Constante | Valeur | Objectif |
|---|---|---|
| `RESOLUTION` | `res_800_480` | Transmise à `generate_resources.py` — sélectionne l'échelle des images/polices pour le panneau 800×480 |
| `EXPECTED_IDF_TARGET` | `esp32s3` | Écrit dans le marqueur `.idf_target` ; une divergence déclenche un nettoyage complet du répertoire de build |
| `_TARGET_MARKER` | `.idf_target` | Nom du fichier de garde de la cible IDF propre à chaque répertoire de build |
| `PROD_BUILD=ON` | Définition CMake | Appliquée sauf si l'option `--dev` est présente ; active les optimisations de production dans `cmake/` |
| Sous-répertoire de l'installateur d'usine | `ESP3D-FACTORY_16MB` | Nom codé en dur correspondant au chemin de sortie de `cmake/targets.cmake` pour la compilation d'usine |

### Structure du répertoire de build

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

---

## Voir aussi

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — Board Support Package : pilote d'affichage RGB ST7262, tactile GT911, initialisation de LVGL, callback de flush basé sur le vsync, arbitrage SD `bsp_accessFs`/`bsp_releaseFs`
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — Application d'usine : interface de calibration tactile, processus de mise à jour SD, gestion des partitions OTA, hooks de bootloader personnalisés
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — Outillage de build partagé : `build_mgr.py` (builds par lots), `generate_resources.py` (partition des ressources UI), `package_user_resources_kit.py`, scripts de rapport de taille
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — Scripts de build de la carte sœur (même schéma à trois fichiers, résolution d'affichage et variantes différentes)
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — Carte sœur 800×480 avec un type de panneau RGB identique mais un BSP différent
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — Guide de build au niveau du projet : configuration d'IDF, drapeaux de fonctionnalités, stratégie de partitionnement
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Format de la partition des ressources UI, API de `generate_resources.py`, processus de mise à jour par carte SD
