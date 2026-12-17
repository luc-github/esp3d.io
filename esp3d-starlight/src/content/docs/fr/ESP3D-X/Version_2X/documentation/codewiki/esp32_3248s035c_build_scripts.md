---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

Scripts d'automatisation de la compilation pour la carte **ESP32-3248S035C** (ESP32, 4 MB de flash, écran ST7796 SPI 480 × 320 avec tactile capacitif GT911). Ces trois scripts Python définissent chaque *variante* de firmware nommée pour cette carte et orchestrent le pipeline de compilation complet : génération des ressources d'interface, compilation ESP-IDF, injection des artefacts d'usine, assemblage de l'installateur et génération de la carte de flash.

---

## Table des matières

1. [Position du module](#1-position-du-module)
2. [Aperçu des fichiers](#2-aperçu-des-fichiers)
3. [Système de variantes](#3-système-de-variantes)
4. [Pipeline de compilation](#4-pipeline-de-compilation)
5. [Conventions de répertoires et de chemins](#5-conventions-de-répertoires-et-de-chemins)
6. [Référence des composants](#6-référence-des-composants)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Environnement et prérequis](#7-environnement-et-prérequis)
8. [Utilisation](#8-utilisation)
9. [Dépendances entre modules](#9-dépendances-entre-les-modules)

---

## 1. Position du module

Ce module est l'un des trois sous-modules frères qui forment ensemble le paquet complet de la carte `esp32_3248s035c`. Les deux autres frères sont documentés séparément :

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** — les sources de l'application Factory dont la sortie de compilation est copiée par ce module dans le répertoire d'installateur de chaque variante ordinaire.
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** — le Board Support Package compilé dans chaque variante de firmware.

Les scripts de compilation appellent également des utilitaires de **[tools\_build\_scripts](tools_build_scripts.md)** pour la génération des ressources d'interface et l'emballage du kit d'installateur.

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>(board_init, LVGL, tactile)"]
    FACTORY["esp32_3248s035c_factory<br/>(appli factory, bootloader)"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"options cmake -D"| IDF
    BUILD -->|"appelle"| TOOLS
    FACTORY -->|"bootloader + partitions<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilé dans le firmware"| IDF
    IDF -->|"firmware.bin + données OTA"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

---

## 2. Aperçu des fichiers

| Fichier | Rôle |
|------|------|
| `variants.py` | Déclare chaque variante de compilation nommée sous forme de dict Python avec les drapeaux cmake, le répertoire de travail et le répertoire de build. Source unique de vérité pour *ce qui* peut être compilé. |
| `common.py` | Met en œuvre le pipeline de compilation complet — nettoyage, appel de cmake, génération des ressources, injection des artefacts d'usine, assemblage de l'installateur et génération de la carte de flash. |
| `build_one.py` | Point d'entrée CLI léger. Analyse le nom de la variante depuis `sys.argv`, puis délègue à `check_variant()` ou `build_variant()` dans `common.py`. |

```mermaid
graph LR
    CLI["build_one.py<br/>(point d'entrée CLI)"]
    COMMON["common.py<br/>(logique du pipeline)"]
    VARIANTS["variants.py<br/>(registre des variantes)"]

    CLI -->|"importe VARIANTS, FACTORY_VARIANTS"| VARIANTS
    CLI -->|"appelle build_variant() / check_variant()"| COMMON
    COMMON -->|"lit cmake / cwd / build_dir"| VARIANTS
```

---

## 3. Système de variantes

### 3.1 Principe de conception

Chaque variante est un simple `dict` Python avec quatre clés :

| Clé | Type | Description |
|-----|------|-------------|
| `name` | `str` | Identifiant lisible par un humain, également utilisé comme suffixe du répertoire de build |
| `cmake` | `list[str]` | Liste ordonnée d'arguments `-D KEY=VALUE` transmis tels quels à `idf.py` |
| `cwd` | `str` | Répertoire de travail pour `idf.py` (`REPO_ROOT` pour les variantes ordinaires, `FACTORY_DIR` pour la variante factory) |
| `build_dir` | `str` | Chemin absolu vers le répertoire des artefacts de compilation |

### 3.2 Registre des variantes (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTES (firmware standard)"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"artefacts requis par"| V1
    FV1 -->|"artefacts requis par"| V2
    FV1 -->|"artefacts requis par"| V3
    FV1 -->|"artefacts requis par"| V4
```

#### Matrice des fonctionnalités

| Variante | Mémoire | Transport | Firmware | MDNS | Socket Client | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + série | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | série | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | série | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + série | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | série | Marlin (travaux préparatoires a14) | — | — | — |
| `factory_4mb` *(spéciale)* | 4 MB | — | Factory App | — | — | — |

> **Remarque :** `SOCKET_CLIENT_SERVICE=ON` est utilisé pour le contrôle CNC en WiFi (socket TCP vers la machine). `WEBUI_SERVER` et `WS_SERVER_SERVICE` sont volontairement OFF — la radio WiFi est dédiée au lien CNC. Voir la [matrice des ressources de fonctionnalités](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la justification.

### 3.3 `make_variant_args()` — Génération des drapeaux

`make_variant_args()` commence par mettre **toutes** les options cmake connues à `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), puis remplace sélectivement certains drapeaux par `ON`. Cela empêche les valeurs obsolètes du cache cmake issues d'une compilation précédente avec un autre profil de contaminer la compilation actuelle.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["liste ROOT_CMAKE_OPTIONS<br/>(toutes les options carte / mémoire / transport /<br/>micrologiciel / fonctionnalités)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["liste d'arguments cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

La liste finale est ajoutée à la ligne de commande `idf.py` de sorte que les entrées `-D` ultérieures remplacent les précédentes pour les drapeaux activés.

---

## 4. Pipeline de compilation

**Changements de compilation a14 :**

- Le nom du répertoire d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration. `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `4mb_serial_marlin` (travaux préparatoires Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Compilation complète

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"indicateur --clean ?"}
    WIPE["clean_build_dir(build_dir)\nnettoie installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → efface si IDF_TARGET différent\n• écrit le marqueur .idf_target = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• dérive la chaîne de variante (p. ex. '4mb_wifi_fluidnc')\n• appelle generate_resources.py --variant … --resolution res_480_320\n• sortie : ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0 ?"}
    FAIL_RES(["ÉCHEC : génération de ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 imposé dans l'environnement\n• CMAKE_BUILD_PARALLEL_LEVEL depuis --jobs=N"]
    CMAKE_FAIL{"rc != 0 ?"}
    FAIL_BUILD(["ÉCHEC : build cmake"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT ?\n(variante régulière)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• source : Factory/installer/ESP3D-FACTORY_4MB/\n• compile automatiquement la factory si les artefacts sont absents\n• copie bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• journalise dans installer_history.log"]
    FACTORY_FAIL{"rc != 0 ?"}
    FAIL_FACTORY(["ÉCHEC : artefacts factory"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• copie ui_resources_*.bin vers installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• appelle package_user_resources_kit.py\n• sortie : installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• ajoute la section FIRMWARE à installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• appelle flash_mgr.py --variant-dir … --generate\n• sortie : installer/<config>/<config>.json"]
    OK(["return 0 - OK"])

    START --> CLEAN
    CLEAN -- oui --> WIPE --> RETURN_CLEAN
    CLEAN -- non --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- oui --> FAIL_RES
    GEN_FAIL -- non --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- oui --> FAIL_BUILD
    CMAKE_FAIL -- non --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- oui --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- oui --> FAIL_FACTORY
    FACTORY_FAIL -- non --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- non --> OK
```

### 4.2 `check_variant()` — Validation de la configuration uniquement

Un chemin léger qui exécute `idf.py reconfigure` (passage de configuration cmake uniquement, sans compilation) afin de valider les drapeaux cmake sans produire de binaires.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags reconfigure"]
    FAIL{"rc != 0 ?"}
    FAIL_OUT(["ÉCHEC : afficher l'erreur, retourner rc"])
    OK(["OK : retourner 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- oui --> FAIL_OUT
    FAIL -- non --> OK
```

### 4.3 Amorçage automatique des artefacts d'usine

Les variantes ordinaires dépendent des binaires du bootloader et de la table de partitions compilés par la variante factory. `copy_factory_artifacts()` met en œuvre une dépendance auto-réparatrice :

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\ntrouvé ?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artefacts\ncomplets maintenant ?"}
    ERROR(["ERREUR : impossible de produire les artefacts factory"])
    COPY["copier tous les fichiers sauf size_report.txt\n→ installer/<config_name>/\najouter à installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- oui --> COPY --> DONE
    PRESENT -- non --> BUILD_FACTORY --> VERIFY
    VERIFY -- oui --> COPY
    VERIFY -- non --> ERROR
```

### 4.4 Garde IDF_TARGET

Pour empêcher des répertoires de build obsolètes provenant d'une autre cible de puce (par exemple une compilation ESP32-S3) de provoquer une compilation erronée silencieuse, `prepare_build_dir()` écrit un fichier marqueur `.idf_target` et supprime le répertoire si la cible en cache ne correspond pas à `"esp32"`.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir existe ?"}
    READ_MARKER["lire .idf_target"]
    MATCH{"cache == 'esp32' ?"}
    WIPE["shutil.rmtree(build_dir)\n(non conforme : effacer)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["écrire .idf_target = 'esp32'"]

    DIR_EXISTS -- oui --> READ_MARKER --> MATCH
    MATCH -- non --> WIPE --> MKDIR --> WRITE
    MATCH -- oui --> WRITE
    DIR_EXISTS -- non --> MKDIR --> WRITE
```

---

## 5. Conventions de répertoires et de chemins

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### Nommage du répertoire d'installation

`build_config_name()` dérive le nom du sous-répertoire d'installation à partir des drapeaux cmake :

```
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

Pour la variante factory (`cwd == FACTORY_DIR`), c'est le nom fixe `ESP3D-FACTORY_4MB` qui est utilisé à la place.

---

## 6. Référence des composants

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Génère la liste d'arguments cmake d'une variante. Elle part de `DEFAULT_OFF_CMAKE_ARGS` (tous les drapeaux de `ROOT_CMAKE_OPTIONS` réglés sur `OFF`) puis ajoute chaque élément de `on_flags` sous la forme `-D <flag>` pour le passer à `ON`.

#### `ROOT_CMAKE_OPTIONS`

Liste maîtresse de toutes les options cmake activables du projet entier, regroupées par catégorie :

| Catégorie | Exemples |
|----------|---------|
| Sélection de la carte | `ESP32_3248S035C`, `ESP32_3248S035R`, `ESP32S3_4827S043C`, … |
| Mémoire | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Cible firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Fonctionnalités | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

#### `VARIANTS`

| Clé | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| Clé | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### Constantes

| Nom | Valeur / Source |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | Deux niveaux au-dessus de `build_scripts/` |
| `IDF_PATH` | variable d'environnement `$IDF_PATH`, par défaut `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (codé en dur pour cette carte) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Fonctions publiques

| Fonction | Signature | Rôle |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | Exécute le pipeline de build complet pour une variante |
| `check_variant` | `(config: dict) → int` | Exécute uniquement la reconfiguration cmake (aucune compilation) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcule le chemin du répertoire de sortie de l'installateur |
| `generate_flash_map` | `(config: dict)` | Appelle `flash_mgr.py --generate` après un build réussi |

#### Fonctions internes

| Fonction | Rôle |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analyse les paires `-D KEY=VALUE` de la liste d'arguments cmake et les convertit en `dict` |
| `build_config_name(cmake_args)` | Dérive le nom de configuration lisible par un humain (utilisé comme nom du répertoire d'installation) |
| `resource_variant_string(cmake_args)` | Dérive la chaîne `--variant` de `generate_resources.py` (p. ex. `"4mb_wifi_fluidnc"`) ; renvoie `None` pour les variantes factory |
| `generate_resources(cmake_args, build_dir)` | Appelle `generate_resources.py` ; ignoré silencieusement s'il n'y a pas de variante de ressources |
| `copy_factory_artifacts(cmake_args)` | Copie les binaires factory dans le répertoire d'installation ; compile automatiquement la factory si elle est absente |
| `_factory_artifacts_complete(source_dir)` | Renvoie `True` uniquement si `source_dir` contient au moins un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Identifie et compile la variante factory correspondante en comparant les répertoires d'installation |
| `prepare_build_dir(build_dir)` | Crée le répertoire de build et écrit `.idf_target` ; le vide d'abord si la cible ne correspond pas |
| `_ensure_clean_build_dir(build_dir)` | Vide le répertoire de build si le marqueur `.idf_target` ne correspond pas à `EXPECTED_IDF_TARGET` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Exécute `idf.py … build` avec `IDF_TARGET=esp32` forcé dans l'environnement |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Exécute `idf.py … reconfigure` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` avec vérification de l'existence |
| `_show_size_report(build_dir, cwd)` | Exécute `idf.py size` (informatif, non bloquant) |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copie `ui_resources_*.bin` du répertoire de build vers le répertoire d'installation |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Appelle `package_user_resources_kit.py` ; les échecs sont non bloquants (WARN) |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Ajoute une section `FIRMWARE` à `installer_history.log` |
| `ensure_idf_py()` | Interrompt l'exécution avec une erreur explicite si le chemin `IDF_PY` n'existe pas |
| `_get_jobs_env_value()` | Extrait `--jobs=N` de `sys.argv` pour l'utiliser comme `CMAKE_BUILD_PARALLEL_LEVEL` |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

Le registre fusionné (`{**FACTORY_VARIANTS, **VARIANTS}`) implique que `factory_4mb` et toutes les variantes ordinaires sont accessibles depuis la même CLI, sans qu'il faille distinguer les deux dicts.

---

## 7. Environnement et prérequis

| Exigence | Détails |
|------------|---------|
| ESP-IDF | v5.4.3, activé dans le shell courant (`idf.py` dans le PATH ou `IDF_PATH` défini) |
| Python | 3.x (les scripts se relancent eux-mêmes via `sys.executable`) |
| `IDF_PATH` | Doit pointer vers la racine d'ESP-IDF ; la valeur par défaut de repli est `C:\Users\luc\esp\v5.4.3\esp-idf` |
| Cible IDF de la carte | `esp32` (imposée via la variable d'environnement `IDF_TARGET` et le marqueur `.idf_target`) |
| `tools/build_scripts/generate_resources.py` | Requis pour la génération de la partition de ressources UI |
| `tools/build_scripts/package_user_resources_kit.py` | Requis pour l'emballage du kit (non bloquant s'il échoue) |
| `tools/flash_scripts/flash_mgr.py` | Requis pour la génération du JSON de la flash map (appelé après le build) |

> **Builds parallèles :** passez `--jobs=N` via `build_mgr.py`. La valeur est transmise comme `CMAKE_BUILD_PARALLEL_LEVEL` dans l'environnement; `idf.py` n'accepte pas `-j` directement.

> **Builds de production ou de développement :** par défaut (lorsque `--dev` est absent), le drapeau cmake `-D PROD_BUILD=ON` est injecté automatiquement. Passez `--dev` en ligne de commande pour le désactiver.

---

## 8. Utilisation

### Compiler une seule variante

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### Nettoyer les répertoires de build et d'installation d'une variante

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### Valider la configuration cmake sans compiler

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### Lister toutes les variantes disponibles

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### Compiler toutes les variantes via build\_mgr

Le script de premier niveau `tools/build_scripts/build_mgr.py` orchestre les builds multi-cartes et multi-variantes et transmet `--jobs=N` pour le parallélisme. Voir [tools\_build\_scripts](tools_build_scripts.md) pour plus de détails.

---

## 9. Dépendances entre les modules

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph Outils externes
        GENRES["tools/build_scripts/generate_resources.py<br/>binaire de la partition des ressources UI"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>ui_resources_kit/ autonome"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>carte flash JSON"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>compilation cmake + ninja"]
    end

    subgraph Modules voisins
        BSP["esp32_3248s035c_bsp<br/>compilé dans le firmware"]
        FACTORYMOD["esp32_3248s035c_factory<br/>(source des artefacts d'usine)"]
    end

    subgraph Sortie de l'installateur
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"subprocess"| GENRES
    BS -->|"subprocess"| PKGKIT
    BS -->|"subprocess"| FLASHMGR
    BS -->|"subprocess"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"*.json de la carte flash"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>bootloader · partitions · factory.bin"| INSTALLER
    BSP -.->|"composant cmake"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### Résumé des dépendances

| Dépendance | Direction | Nature |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | Consomme la sortie de build | `shutil.copy2` de `bootloader_4MB.bin`, `partitions_4mb.bin`, `factory_4MB.bin` depuis `Factory/installer/ESP3D-FACTORY_4MB/` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | Compilé dans le firmware | Composant cmake ESP-IDF — aucune dépendance Python directe |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | Appel de sous-processus | Produit `ui_resources_*.bin` et `esp3d_ui_offsets.h` pour la partition d'affichage |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | Appel de sous-processus (non fatal) | Assemble le kit de personnalisation utilisateur autonome |
| `tools/flash_scripts/flash_mgr.py` | Appel de sous-processus | Génère le JSON de carte de flash par variante consommé par l'installateur web |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | Pair structurel | Motif identique à trois fichiers ; référence utile pour comparaison avec une autre carte |
