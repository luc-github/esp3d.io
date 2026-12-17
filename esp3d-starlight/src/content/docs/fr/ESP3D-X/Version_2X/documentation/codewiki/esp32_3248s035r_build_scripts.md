---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

Scripts d'automatisation de build pour la carte **ESP32-3248S035R** (ESP32, 4 MB de flash, écran ST7796 SPI 480 × 320 avec **toucher résistif XPT2046**). Ces trois scripts Python définissent chaque *variante* de firmware nommée pour cette carte et orchestrent l'ensemble du pipeline de build : génération des ressources d'interface, compilation ESP-IDF, injection des artefacts d'usine, assemblage de l'installateur et génération de la carte de flash.

La carte `esp32_3248s035r` est la version à tactile résistif de sa sœur `esp32_3248s035c`. Les deux cartes partagent le même écran ST7796 et le schéma identique de scripts de build à trois fichiers, mais diffèrent par leur sous-système tactile (XPT2046 résistif vs. GT911 capacitif) et par l'étape `touch_calibrate()` propre à cette variante.

---

## Table des matières

1. [Position du module](#1-position-du-module)
2. [Aperçu des fichiers](#2-aperçu-des-fichiers)
3. [Système de variantes](#3-système-de-variantes)
4. [Pipeline de build](#4-pipeline-de-build)
5. [Conventions de répertoires et de chemins](#5-conventions-de-répertoires-et-de-chemins)
6. [Référence des composants](#6-référence-des-composants)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Environnement et prérequis](#7-environnement-et-prérequis)
8. [Utilisation](#8-utilisation)
9. [Ajouter une nouvelle variante](#9-ajout-dune-nouvelle-variante)
10. [Dépendances entre modules](#10-dépendances-inter-modules)

---

## 1. Position du module

Ce module est l'un des trois sous-modules frères qui forment ensemble le paquet complet de la carte `esp32_3248s035r`. Les deux autres frères sont documentés séparément :

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** — les sources de l'application Factory dont le résultat de build (bootloader, table de partitions, binaire d'usine) est copié par ce module dans le répertoire d'installateur de chaque variante régulière.
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** — le Board Support Package (initialisation de la carte, câblage LVGL, calibration XPT2046, événements de contrôle) compilé dans chaque variante de firmware.

Les scripts de build font également appel à des utilitaires de **[Build, ressources et chaîne d'outils de développement](Build_and_Development_Tools.md)** pour la génération des ressources d'interface et l'emballage du kit d'installateur.

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>(board_init, LVGL, calib. tactile XPT2046)"]
    FACTORY["esp32_3248s035r_factory<br/>(appli factory, bootloader)"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"options -D de cmake"| IDF
    BUILD -->|"appelle"| TOOLS
    FACTORY -->|"bootloader + partitions<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilé dans le firmware"| IDF
    IDF -->|"firmware.bin + données ota"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

La carte sœur `esp32_3248s035c` utilise une structure identique à trois fichiers ; voir **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)** pour comparaison.

---

## 2. Aperçu des fichiers

| Fichier | Rôle |
|------|------|
| `variants.py` | Déclare chaque variante de build nommée sous forme de dict Python avec les options cmake, le répertoire de travail et le répertoire de build. Source unique de vérité pour *ce qui* peut être compilé. |
| `common.py` | Met en œuvre l'ensemble du pipeline de build — nettoyage, appel de cmake, génération des ressources, injection des artefacts d'usine, assemblage de l'installateur et génération de la carte de flash. |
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
| `cmake` | `list[str]` | Liste ordonnée d'arguments `-D KEY=VALUE` passés tels quels à `idf.py` |
| `cwd` | `str` | Répertoire de travail pour `idf.py` (`REPO_ROOT` pour les variantes régulières, `FACTORY_DIR` pour la variante factory) |
| `build_dir` | `str` | Chemin absolu vers le répertoire des artefacts de build |

### 3.2 Registre des variantes (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTS (firmware standard)"]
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
| `4mb_serial_marlin` | 4 MB | série | Marlin (préparation a14, SD + Factory) | — | — | — |
| `factory_4mb` *(spéciale)* | 4 MB | — | Factory App | — | — | — |

> **Remarque:** `SOCKET_CLIENT_SERVICE=ON` dédie la radio WiFi au lien TCP de la CNC. `WEBUI_SERVER` et `WS_SERVER_SERVICE` sont volontairement OFF — `cmake/sanity_check.cmake` l'impose lorsque `SOCKET_CLIENT_SERVICE` est ON.

> **Remarque sur le Bluetooth :** aucune variante BT n'est actuellement définie pour cette carte. `ROOT_CMAKE_OPTIONS` inclut `BT_SERVICE`, `BT_SERIAL_SERVICE` et `BT_BLE_SERVICE` pour la cohérence des options entre les cartes, mais activer BT et WiFi simultanément est interdit (pas de PSRAM sur cette carte ; `sanity_check.cmake` impose l'exclusion mutuelle).

### 3.3 `make_variant_args()` — Génération des options

`make_variant_args()` commence par mettre **toutes** les options cmake connues à `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), puis remplace sélectivement certaines options par `ON`. Cela empêche des valeurs obsolètes du cache cmake issues d'un profil de build précédent de se propager au profil actuel.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["liste ROOT_CMAKE_OPTIONS<br/>(tous les drapeaux carte / mémoire / transport /<br/>firmware / fonctionnalités)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["liste d'arguments cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

La liste finale est ajoutée à la ligne de commande `idf.py`, de sorte que les entrées `-D` ultérieures remplacent les précédentes pour les options activées.

`ROOT_CMAKE_OPTIONS` couvre six catégories :

| Catégorie | Exemples |
|----------|---------|
| Sélection de la carte | `ESP32_3248S035R`, `ESP32_3248S035C`, `ESP32S3_4827S043C`, … |
| Mémoire | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Cible de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Fonctionnalités | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

---

## 4. Pipeline de build

**Changements de build a14 :**

- Le nom du répertoire d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration. `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est passé à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `4mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Build complet

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"drapeau --clean ?"}
    WIPE["clean_build_dir(build_dir)\nnettoyer installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → effacer si IDF_TARGET différent\n• écrire le marqueur .idf_target = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• dériver la chaîne de variante (p. ex. '4mb_wifi_fluidnc')\n• appeler generate_resources.py --variant … --resolution res_480_320\n• sortie : ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0 ?"}
    FAIL_RES(["ÉCHEC : génération de ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forcé dans l'environnement\n• CMAKE_BUILD_PARALLEL_LEVEL depuis --jobs=N"]
    CMAKE_FAIL{"rc != 0 ?"}
    FAIL_BUILD(["ÉCHEC : compilation cmake"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT ?\n(variante standard)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• source : Factory/installer/ESP3D-FACTORY_4MB/\n• compilation automatique de la factory si les artefacts sont absents\n• copier bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• journaliser dans installer_history.log"]
    FACTORY_FAIL{"rc != 0 ?"}
    FAIL_FACTORY(["ÉCHEC : artefacts factory"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• copier ui_resources_*.bin vers installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• appeler package_user_resources_kit.py\n• sortie : installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• ajouter la section FIRMWARE à installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• appeler flash_mgr.py --variant-dir … --generate\n• sortie : installer/<config>/<config>.json"]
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

Un chemin léger qui exécute `idf.py reconfigure` (passage de configuration cmake uniquement, sans compilation) afin de valider les options cmake sans produire de binaires. Utile pour détecter rapidement les erreurs de configuration avant un build complet.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags reconfigure"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED : affiche l'erreur, retourne rc"])
    OK(["OK : retourne 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- oui --> FAIL_OUT
    FAIL -- non --> OK
```

### 4.3 Auto-amorçage des artefacts d'usine

Les variantes ordinaires dépendent des binaires du bootloader et de la table de partitions compilés par la variante factory. `copy_factory_artifacts()` implémente une dépendance auto-réparatrice : si `Factory/installer/ESP3D-FACTORY_4MB/` est absent ou incomplet (aucun `bootloader_*.bin` présent), il déclenche automatiquement `build_variant(factory_4mb)` avant de continuer.

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\ntrouvé ?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artefacts\ncomplets maintenant ?"}
    ERROR(["ERREUR : impossible de produire les artefacts factory"])
    COPY["copier tous les fichiers sauf size_report.txt\n→ installer/<config_name>/\najouter à installer_history.log"]
    DONE(["retourner 0"])

    CHECK --> PRESENT
    PRESENT -- oui --> COPY --> DONE
    PRESENT -- non --> BUILD_FACTORY --> VERIFY
    VERIFY -- oui --> COPY
    VERIFY -- non --> ERROR
```

> **Pourquoi `size_report.txt` est exclu :** la compilation factory écrit son propre `size_report.txt`. Le copier écraserait le rapport de taille propre à la variante ordinaire, que `build_mgr.py` écrit séparément.

### 4.4 Garde IDF\_TARGET

`prepare_build_dir()` écrit un fichier marqueur `.idf_target` et purge le répertoire de build si la cible en cache ne correspond pas à `"esp32"`. Cela évite qu'un répertoire de build ESP32-S3 obsolète ne provoque une compilation erronée silencieuse.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir existe ?"}
    READ_MARKER["lire .idf_target"]
    MATCH{"cached == 'esp32' ?"}
    WIPE["shutil.rmtree(build_dir)\n(incompatibilité : effacement)"]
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
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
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

`build_config_name()` déduit le nom du sous-répertoire d'installation à partir des drapeaux cmake :

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Jetons radio : `wifi`, `serial`, `bt`, `bt_serial`, `bt_ble`.

Pour la variante factory (`cwd == FACTORY_DIR`), le nom fixe `ESP3D-FACTORY_4MB` est utilisé à la place.

### Chaîne de variante de ressources

`resource_variant_string()` déduit l'argument `--variant` destiné à `generate_resources.py` :

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

Renvoie `None` pour la variante factory (aucune partition de ressources UI n'est générée pour elle).

---

## 6. Référence des composants

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Génère la liste d'arguments cmake pour une variante. Part de `DEFAULT_OFF_CMAKE_ARGS` (tous les drapeaux de `ROOT_CMAKE_OPTIONS` mis à `OFF`) et ajoute chaque élément de `on_flags` sous la forme `-D <flag>` pour le passer à `ON`.

#### `VARIANTS`

| Clé | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

Toutes les variantes ordinaires partagent : `ESP32_3248S035R=ON`, `MEMORY_4_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SD_CARD_SERVICE=ON`, `UPDATE_SERVICE=ON`, `FACTORY_SERVICE=ON`.

#### `FACTORY_VARIANTS`

| Clé | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

La variante factory ne définit que `MEMORY_4_MB=ON` et `MEMORY_8_MB=OFF` ; tous les drapeaux de fonctionnalités sont contrôlés par le CMakeLists de Factory.

#### Constantes de chemin

| Constante | Valeur |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Racine du dépôt (deux niveaux au-dessus de `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### Constantes

| Nom | Valeur / Source |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Deux niveaux au-dessus de `build_scripts/` |
| `IDF_PATH` | Variable d'environnement `$IDF_PATH` ; par défaut `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (codé en dur pour le panneau 480 × 320 de cette carte) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Fonctions publiques

| Fonction | Signature | Rôle |
|----------|-----------|---------| 
| `build_variant` | `(config: dict) → int` | Exécute le pipeline de build complet pour une variante |
| `check_variant` | `(config: dict) → int` | Exécute uniquement la reconfiguration cmake (aucune compilation) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcule le chemin du répertoire de sortie de l'installateur |
| `generate_flash_map` | `(config: dict)` | Invoque `flash_mgr.py --generate` après une compilation réussie |

#### Fonctions internes

| Fonction | Rôle |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analyse les paires `-D KEY=VALUE` de la liste d'arguments cmake dans un `dict` |
| `build_config_name(cmake_args)` | Déduit le nom du sous-répertoire d'installation à partir des drapeaux cmake |
| `resource_variant_string(cmake_args)` | Déduit la chaîne `generate_resources.py --variant` ; `None` pour factory |
| `generate_resources(cmake_args, build_dir)` | Appelle `generate_resources.py` pour produire le binaire de la partition de ressources UI |
| `copy_factory_artifacts(cmake_args)` | Copie les binaires bootloader/partition depuis l'installateur factory ; déclenche automatiquement la compilation factory s'il est absent |
| `_factory_artifacts_complete(source_dir)` | Renvoie `True` uniquement si `source_dir` contient un fichier `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Localise et compile la variante factory dont la sortie est `source_dir` |
| `prepare_build_dir(build_dir)` | S'assure que le répertoire de build existe ; écrit le marqueur `.idf_target` ; le purge en cas de non-correspondance de cible |
| `_ensure_clean_build_dir(build_dir)` | Lit le marqueur `.idf_target` ; appelle `shutil.rmtree` s'il ne correspond pas à `"esp32"` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Invoque `idf.py … build` avec `IDF_TARGET=esp32` forcé dans l'environnement |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Invoque `idf.py … reconfigure` avec `IDF_TARGET=esp32` forcé dans l'environnement |
| `_show_size_report(build_dir, cwd)` | Affiche la sortie de `idf.py size` après une compilation réussie |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copie `ui_resources_*.bin` du répertoire de build vers le répertoire d'installation |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Appelle `package_user_resources_kit.py` pour assembler le kit autonome destiné à l'utilisateur final |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Ajoute des entrées `FACTORY`/`FIRMWARE` horodatées à `installer_history.log` |
| `clean_build_dir(build_dir)` | Supprime le répertoire de build via `shutil.rmtree` |
| `ensure_idf_py()` | Vérifie que `IDF_PY` existe ; abandonne avec un message explicite sinon |
| `_get_jobs_env_value()` | Analyse `--jobs=N` dans `sys.argv` ; propagé via `CMAKE_BUILD_PARALLEL_LEVEL` |

#### Note sur le parallélisme — `_get_jobs_env_value()`

`idf.py` n'a pas d'option CLI `-j` / `--jobs`. Le nombre de travaux est à la place défini via la variable d'environnement `CMAKE_BUILD_PARALLEL_LEVEL`, que l'étape `cmake --build` sous-jacente respecte quel que soit le générateur de build (Ninja ou Make).

---

### 6.3 `build_one.py`

#### `main()`

L'unique fonction de `build_one.py`. Fusionne `FACTORY_VARIANTS` et `VARIANTS`, recherche le nom de variante demandé, puis transmet l'exécution à `check_variant()` ou `build_variant()`.

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["filtrer les arguments non-drapeaux → noms"]
    EMPTY{"noms vides ?"}
    LISTALL["afficher l'usage + tous les noms de variantes\nsys.exit(1)"]
    LOOKUP{"nom dans\nall_variants ?"}
    ERROR["afficher l'erreur + les noms disponibles\nsys.exit(1)"]
    CHECKFLAG{"--check\ndans les arguments ?"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- oui --> LISTALL
    EMPTY -- non --> LOOKUP
    LOOKUP -- non --> ERROR
    LOOKUP -- oui --> CHECKFLAG
    CHECKFLAG -- oui --> CV
    CHECKFLAG -- non --> BV
```

`--clean` n'est pas analysé dans `build_one.py` — il est lu directement depuis `sys.argv` à l'intérieur de `build_variant()` dans `common.py`.

---

## 7. Environnement et prérequis

| Exigence | Détails |
|-------------|---------|
| Python | 3.x (invoqué via `sys.executable`) |
| ESP-IDF | v5.4.3, activé dans le shell (`IDF_PATH` doit être défini, ou le chemin Windows par défaut doit exister) |
| CMake | Fourni avec ESP-IDF |
| Ninja / Make | Fourni avec ESP-IDF |
| `--jobs=N` | Facultatif ; transmis via `CMAKE_BUILD_PARALLEL_LEVEL` au build cmake sous-jacent |

Définissez `IDF_PATH` pour remplacer le chemin d'installation par défaut :

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. Utilisation

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

Codes de sortie : `0` = succès, non nul = échec (propagés directement depuis `build_variant` / `check_variant`).

---

## 9. Ajout d'une nouvelle variante

1. Ouvrez `boards/esp32_3248s035r/build_scripts/variants.py`.
2. Appelez `make_variant_args()` avec les indicateurs souhaités et ajoutez l'entrée à `VARIANTS` :

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. Validez la configuration cmake : `python build_one.py 4mb_bt_ble_grblhal --check`
4. Compilation : `python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **Exclusion mutuelle Bluetooth + WiFi :** Cette carte ne dispose d'aucune PSRAM. `cmake/sanity_check.cmake` rejette les combinaisons de `BT_SERVICE` et `WIFI_SERVICE`.

---

## 10. Dépendances inter-modules

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>Application d'usine - bootloader_4MB.bin,<br/>partitions_4mb.bin, factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init, LVGL, calibration XPT2046,<br/>control_events - compilé dans le firmware"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py (appelle build_one.py)"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>génération de la flash map"]

    SANITY["cmake/sanity_check.cmake<br/>impose l'exclusion BT/WiFi,<br/>SOCKET_CLIENT vs WebUI"]

    THIS -->|"copy_factory_artifacts()\ndéclenchement automatique si les artefacts sont absents"| FACTORY
    THIS -->|"idf.py compile le BSP comme composant"| BSP
    THIS -->|"subprocess : generate_resources.py\nsubprocess : package_user_resources_kit.py"| TOOLS
    THIS -->|"subprocess : idf.py build / reconfigure"| IDF
    THIS -->|"subprocess : flash_mgr.py --generate"| FLASH
    IDF -->|"évalué à la configuration"| SANITY
```

| Dépendance | Direction | Nature |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | Compilation | `copy_factory_artifacts()` copie sa sortie ; la compile automatiquement si elle est absente |
| `esp32_3248s035r_bsp` | Compilation | Compilé par `idf.py` comme composant ESP-IDF du firmware principal |
| `tools_build_scripts` (generate_resources) | Sous-processus à l'exécution | Produit `ui_resources_*.bin` et `esp3d_ui_offsets.h` avant l'exécution de `idf.py` |
| `tools_build_scripts` (package_user_resources_kit) | Sous-processus à l'exécution | Assemble le kit de personnalisation de l'interface utilisateur autonome destiné à l'utilisateur final |
| `tools_build_scripts` (build_mgr) | Appelant | Appelle `build_one.py` en sous-processus pour les compilations par lots multi-cartes |
| `tools/flash_scripts/flash_mgr.py` | Sous-processus à l'exécution | Génère le JSON de la carte flash de la variante pour l'installateur web |
| `cmake/sanity_check.cmake` | Compilation | Applique l'exclusivité du transport (BT vs WiFi, SOCKET_CLIENT vs WebUI/WS) |
