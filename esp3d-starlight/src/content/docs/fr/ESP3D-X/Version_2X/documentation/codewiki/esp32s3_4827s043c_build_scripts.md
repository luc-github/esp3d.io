---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

Scripts d'automatisation de la compilation pour la carte **ESP32-S3 4827S043C** — un écran LCD capacitif tactile de 480×272. Ce module gère l'ensemble du pipeline de compilation du firmware : composition des drapeaux CMake, invocation d'ESP-IDF, génération des ressources UI, mise en place des artefacts d'usine et création de l'installateur pour chaque variante de firmware prise en charge.

---

## Table des matières

1. [Aperçu du module](#1-aperçu-du-module)
2. [Structure des fichiers](#2-structure-des-fichiers)
3. [Diagramme d'architecture](#3-diagramme-darchitecture)
4. [Référence des composants](#4-référence-des-composants)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [Catalogue des variantes](#5-catalogue-des-variantes)
6. [Pipeline de compilation](#6-pipeline-de-build)
7. [Système de drapeaux CMake](#7-système-doptions-cmake)
8. [Structure de sortie de l'installateur](#8-structure-de-sortie-de-linstallateur)
9. [Carte des dépendances](#9-carte-des-dépendances)
10. [Utilisation](#10-utilisation)
11. [Modules associés](#11-modules-associés)

---

## 1. Aperçu du module

| Propriété | Valeur |
|---|---|
| **Carte** | ESP32-S3 4827S043C |
| **Affichage** | 480 × 272 px, RGB parallèle, tactile capacitif (GT911) |
| **Constante de résolution** | `res_480_272` |
| **Cible IDF** | `esp32s3` |
| **Variantes de flash** | 16 MB uniquement |
| **Firmwares CNC pris en charge** | FluidNC, grblHAL, GRBL |
| **Transports** | Série, WiFi (client socket) |
| **Application d'usine** | `boards/esp32s3_4827s043c/Factory/` |

Les scripts se trouvent dans `boards/esp32s3_4827s043c/build_scripts/` et suivent le même schéma à trois fichiers utilisé pour toutes les cibles de carte de ce dépôt. Ils constituent le point d'entrée principal de compilation pour les développeurs qui ciblent cette carte, et sont également appelés par programme par le gestionnaire de compilation global du dépôt (`tools/build_scripts/build_mgr.py`).

> **Voir aussi :** [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) pour le Board Support Package (BSP) que ces scripts compilent, et [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) pour l'application d'usine dont les artefacts sont mis en place ici.

---

## 2. Structure des fichiers

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. Diagramme d'architecture

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|importe| V
    B -->|importe| C
    C -->|lit les arguments cmake de| V

    C -->|"processus : idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"processus : generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"processus : package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"processus : flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|produit| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|produit| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|copies post-construction| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|préparé par build_variant| INST
    PK -->|produit| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|produit| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory (construit automatiquement si absent)"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|fusionné dans| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n(orchestrateur multi-variantes)"] -->|"python build_one.py name"| B
```

---

## 4. Référence des composants

### 4.1 `variants.py`

Définit **ce qui** doit être compilé. Aucune logique de compilation ne se trouve ici — il s'agit de données pures.

#### `ROOT_CMAKE_OPTIONS`

Une liste maîtresse de toutes les fonctions CMake `OPTION()` exposées par le `CMakeLists.txt` racine, couvrant :

| Catégorie | Options |
|---|---|
| Sélection de la carte | `ESP32S3_4827S043C`, `ESP32S3_8048S043C`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (16 cartes au total) |
| Mémoire | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Cible firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |
| Fonctionnalités | `TFT_UI_SERVICE`, `MDNS_SERVICE`, `UPDATE_SERVICE`, `LUA_INTERPRETER_SERVICE`, `SD_CARD_SERVICE`, … |

#### `DEFAULT_OFF_CMAKE_ARGS`

Généré automatiquement à partir de `ROOT_CMAKE_OPTIONS` : une liste plate de paires `-D OPTION=OFF` couvrant **chaque** option. Cela garantit qu'aucune valeur obsolète du cache CMake provenant d'une compilation précédente dans le même répertoire ne puisse activer accidentellement une fonctionnalité qui n'est pas destinée à la variante actuelle.

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

Renvoie la liste complète `-D KEY=VALUE` pour une variante. Chaque `on_flag` est une chaîne comme `"ESP32S3_4827S043C=ON"` ajoutée après les valeurs par défaut tout à OFF, et qui les remplace. CMake traite les drapeaux `-D` de gauche à droite, ce sont donc les dernières valeurs qui l'emportent.

#### Dictionnaire `VARIANTS`

| Clé | Transport | Firmware CNC | Fonctionnalités principales supplémentaires |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + Série | FluidNC | MDNS, SOCKET_CLIENT, LUA |
| `16mb_serial_fluidnc` | Série uniquement | FluidNC | UPDATE |
| `16mb_serial_grbl` | Série uniquement | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + Série | grblHAL | MDNS, SOCKET_CLIENT, LUA |

Chaque entrée est un dictionnaire avec quatre clés :

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### Dictionnaire `FACTORY_VARIANTS`

| Clé | Mémoire | CWD | Rôle |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | Application d'usine — fournit le bootloader et la table de partitions pour toutes les variantes régulières |

Les variantes d'usine utilisent un jeu minimal de drapeaux CMake (mémoire uniquement), car l'application d'usine possède son propre `CMakeLists.txt` et ne partage pas le système de drapeaux de fonctionnalités racine.

---

### 4.2 `common.py`

Implémente **comment** compiler. Tous les appels de sous-processus et la gestion des fichiers sont centralisés ici.

#### Constantes de chemin

| Constante | Valeur |
|---|---|
| `SCRIPT_DIR` | Chemin absolu vers `build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | Racine du dépôt |
| `IDF_PATH` | Depuis la variable d'environnement `IDF_PATH`, par défaut un chemin local Windows |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` — doit correspondre à `board_config.cmake` |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### Résumé des fonctions

| Fonction | Rôle |
|---|---|
| `ensure_idf_py()` | Vérifie que `idf.py` est accessible ; sort avec un message informatif sinon |
| `prepare_build_dir(build_dir)` | Crée le répertoire ; écrit le marqueur `.idf_target` ; vide le répertoire si le marqueur ne correspond pas à `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` d'un répertoire de compilation ou d'installateur |
| `parse_cmake_flags(cmake_args)` | Analyse une liste `-D KEY=VALUE` et la convertit en `dict` |
| `build_config_name(cmake_args)` | Déduit le nom du sous-répertoire de l'installateur, par ex. `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Déduit la chaîne `generate_resources.py --variant`, par ex. `16mb_wifi_fluidnc` ; renvoie `None` pour l'usine |
| `generate_resources(cmake_args, build_dir)` | Invoque `generate_resources.py` pour produire `ui_resources_*.bin` + le manifeste |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | Exécute `run_cmake_check` et signale succès/échec |
| `build_variant(config)` | Pipeline de compilation complet (voir §6) |
| `copy_factory_artifacts(cmake_args)` | Fusionne le répertoire d'installateur d'usine dans celui de la variante ; compile l'usine automatiquement si absent |
| `installer_dir_for(config)` | Résout le chemin de sortie de l'installateur pour une configuration de variante donnée |
| `generate_flash_map(config)` | Exécute `flash_mgr.py --generate` pour produire `<config>.json` |
| `_get_jobs_env_value()` | Extrait `--jobs=N` de `sys.argv` pour `CMAKE_BUILD_PARALLEL_LEVEL` |
| `_show_size_report(build_dir, cwd)` | `idf.py size` — affiché sur stdout uniquement, non bloquant |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Place `ui_resources_*.bin` dans le répertoire d'installateur |
| `_package_user_resources_kit(...)` | Exécute `package_user_resources_kit.py` pour créer `ui_resources_kit/` |
| `_log_firmware_artifacts(...)` | Ajoute la provenance de la compilation à `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | Vérifie que `bootloader_*.bin` existe dans le répertoire d'installateur d'usine |
| `_build_missing_factory(source_dir)` | Invoque récursivement `build_variant` pour la variante d'usine correspondante |
| `_ensure_clean_build_dir(build_dir)` | Interne : vide le répertoire de compilation en cas de divergence d'IDF_TARGET |

#### Garde IDF_TARGET

`prepare_build_dir` écrit un fichier marqueur `.idf_target` dans chaque répertoire de compilation, contenant la chaîne `esp32s3`. Si le marqueur existe mais contient une chaîne de cible différente (par ex. `esp32` laissé par une autre carte), le répertoire est vidé automatiquement **avant** l'écriture de nouveaux fichiers. Cela empêche une contamination silencieuse entre cibles lorsqu'un répertoire de compilation est réutilisé pour différentes cartes.

#### Compilations de production et de développement

Sauf si `--dev` est présent dans `sys.argv`, le drapeau `-D PROD_BUILD=ON` est ajouté automatiquement à chaque invocation de CMake. Cela exclut les symboles de débogage et de journalisation des images de release, sans demander à l'appelant de se souvenir du drapeau.

#### Prise en charge des compilations parallèles

`_get_jobs_env_value()` recherche `--jobs=N` dans `sys.argv` (injecté par `build_mgr.py`) et définit `CMAKE_BUILD_PARALLEL_LEVEL` dans l'environnement du sous-processus. La CLI `idf.py` n'accepte pas directement `-j`/`--jobs`, la variable d'environnement est donc le mécanisme approprié.

---

### 4.3 `build_one.py`

Enveloppe CLI légère autour de `common.build_variant` et `common.check_variant`.

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

Flux de contrôle de `main()` :

```mermaid
flowchart TD
    A([début]) --> B{arguments positionnels présents ?}
    B -- Non --> C["afficher l'utilisation + les noms de variantes disponibles\nsortie 1"]
    B -- Oui --> D["fusionner FACTORY_VARIANTS + VARIANTS\ndans le dictionnaire all_variants"]
    D --> E{name dans all_variants ?}
    E -- Non --> F["afficher l'erreur + les noms disponibles\nsortie 1"]
    E -- Oui --> G{--check dans les arguments ?}
    G -- Oui --> H["check_variant(all_variants[name])\nsortie avec un code de retour"]
    G -- Non --> I["build_variant(all_variants[name])\nsortie avec un code de retour"]
```

La recherche fusionnée (`{**FACTORY_VARIANTS, **VARIANTS}`) garantit que les variantes d'usine et régulières partagent le même espace de noms CLI — `python build_one.py factory_16mb` fonctionne comme `python build_one.py 16mb_wifi_fluidnc`.

---

## 5. Catalogue des variantes

### Variantes de firmware régulières

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 Mo Flash"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + Série\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · Série\nMise à jour"]
        V3["16mb_serial_grbl\nGRBL · Série\nMise à jour"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + Série\nMDNS · SocketClient · Lua"]
    end
```

| Clé de variante | Mémoire | Transport | Cible CNC | Fonctionnalités supplémentaires notables |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + Serial | FluidNC | MDNS, SocketClient, Lua |
| `16mb_serial_fluidnc` | 16 MB | Serial | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | Serial | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + Serial | grblHAL | MDNS, SocketClient, Lua |

Les quatre variantes partagent : `ESP32S3_4827S043C=ON`, `MEMORY_16_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SERIAL_SERVICE=ON`.

### Variante d'usine

| Clé de variante | Mémoire | CWD | Artefacts produits |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`, `partitions_16MB.bin`, binaire d'application d'usine |

Les builds de variantes régulières invoquent automatiquement le build d'usine si ses artefacts sont absents ou incomplets (aucun `bootloader_*.bin`).

---

## 6. Pipeline de build

La séquence complète exécutée par `build_variant(config)` :

```mermaid
flowchart TD
    Start([build_variant appelé]) --> Clean{--clean fourni ?}

    Clean -- Oui --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\nsi cwd factory : effacer aussi le répertoire de build parent"]
    WipeBuild --> Exit0([retourne 0])

    Clean -- Non --> PrepDir["prepare_build_dir(build_dir)\n• vérifier le marqueur .idf_target\n• effacer si IDF_TARGET ne correspond pas\n• créer le répertoire\n• écrire le marqueur"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• résoudre resource_variant_string()\n• exécuter generate_resources.py\n  --variant --resolution --partition-csv --out\n  [--board-resources si boards/.../resources/ existe]"]
    GenRes --> ResOK{returncode == 0?}
    ResOK -- Non --> FailRes([ÉCHEC : génération ui_resources\nretourne non-zéro])
    ResOK -- Oui --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N (si --jobs=N)"]
    CMake --> CMakeOK{returncode == 0?}
    CMakeOK -- Non --> FailCMake([ÉCHEC : build du firmware\nretourne non-zéro])
    CMakeOK -- Oui --> Size["_show_size_report()\nidf.py size  (indicatif uniquement)"]

    Size --> IsRoot{cwd == REPO_ROOT ?\nc.-à-d. pas une variante factory}
    IsRoot -- Non --> PrintOK_Factory([OK : variante factory terminée\nretourne 0])

    IsRoot -- Oui --> CopyFactory["copy_factory_artifacts(cmake_args)\n• localiser Factory/installer/ESP3D-FACTORY_16MB/\n• si manquant ou incomplet : _build_missing_factory()\n• copier bootloader, partitions, bin factory\n  dans installer/config_name/"]
    CopyFactory --> FactoryOK{returncode == 0?}
    FactoryOK -- Non --> FailFactory([ÉCHEC : artefacts factory indisponibles\nretourne 1])
    FactoryOK -- Oui --> VerifyBL["vérifier bootloader_16MB.bin dans le répertoire installer\n(afficher la taille du fichier pour confirmation)"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\ncopier ui_resources_*.bin dans installer/config_name/"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• trouver ui_resources_manifest_*.json dans build_dir\n• exécuter package_user_resources_kit.py\n  dans installer/config_name/ui_resources_kit/\nnon bloquant en cas d'échec"]
    PkgKit --> Log["_log_firmware_artifacts()\najouter les entrées FIRMWARE et FACTORY\ndans installer_history.log"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\ndans installer/config_name/config_name.json"]
    FlashMap --> PrintOK([OK : retourne 0])
```

### Récapitulatif des étapes

| Étape | Outil invoqué | Sortie principale |
|---|---|---|
| Génération des ressources UI | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`, `ui_resources_manifest_<variant>.json`, `esp3d_ui_offsets.h` |
| Compilation du firmware | `idf.py build` | `<variant>.elf`, `<variant>.bin`, `bootloader.bin`, `partitions.bin` |
| Rapport de taille | `idf.py size` | Stdout uniquement |
| Préparation des artefacts d'usine | `shutil.copy2` interne | `bootloader_16MB.bin`, `partitions_16MB.bin`, binaire d'usine → `installer/<config>/` |
| Préparation des ressources UI | `shutil.copy2` interne | `ui_resources_<variant>.bin` → `installer/<config>/` |
| Paquetage du kit utilisateur | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| Journalisation de la provenance | interne | `installer/<config>/installer_history.log` (ajout) |
| Génération de la flash map | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 Modifications du build

- Le nom du répertoire d'installateur provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute phase de configure ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est transmis à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (build trailer, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `16mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Système d'options CMake

### Comment les options sont composées

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ noms d'options"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... toutes les options à OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["Liste finale des arguments cmake transmise à idf.py\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON (ajouté par common.py)"]
```

La stratégie « tout désactiver, puis activer sélectivement » garantit une configuration reproductible, quel que soit le contenu mis en cache dans le répertoire de build.

### Dérivation du nom de configuration

`build_config_name()` convertit les options CMake en un nom canonique de répertoire d'installateur :

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` convertit les mêmes options en un identifiant de variante de ressources plus court, utilisé par `generate_resources.py` :

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

Retourne `None` pour les variantes d'usine — elles n'ont pas de partition de ressources UI.

### Catégories d'options et exclusivités mutuelles

| Catégorie | Règle |
|---|---|
| Sélection de la carte | Exactement une option de carte `=ON` |
| Mémoire | Exactement une option de mémoire `=ON` |
| Cible firmware | Exactement un `TARGET_FW_*=ON` |
| WiFi vs Bluetooth | Exclusifs mutuellement — aucune PSRAM sur cette carte. `cmake/sanity_check.cmake` l'impose au moment du configure. |
| `SOCKET_CLIENT_SERVICE` | Valide uniquement lorsque `WIFI_SERVICE=ON`. Lorsqu'il est à ON, `WEBUI_SERVER`, `SSDP_SERVICE` et `WS_SERVER_SERVICE` sont interdits. |

---

## 8. Structure de sortie de l'installateur

Après un `build_variant` réussi pour une variante régulière :

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

Sortie de la variante d'usine :

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

`installer_history.log` sépare les entrées par type afin de suivre quels fichiers proviennent du build d'usine et lesquels proviennent du build du firmware :

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. Carte des dépendances

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/ (scripts externes)"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\nappelle build_one.py par variante"]
    end

    subgraph firmware_src["Source du firmware"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["Source Factory"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt et main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|sous-processus| GR
    CM -->|sous-processus| PK
    CM -->|sous-processus| FM
    CM -->|sous-processus| IDF
    BM -->|sous-processus| BO

    IDF -->|lit| RL
    IDF -->|lit| BSP
    IDF -->|lit| FA

    GR -->|lit la configuration carte depuis| BSP
    GR -->|utilise la constante RESOLUTION de| CM
```

---

## 10. Utilisation

### Compiler une seule variante

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### Compiler toutes les variantes via build_mgr

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### Prérequis d'environnement

| Prérequis | Remarques |
|---|---|
| Variable d'environnement `IDF_PATH` | Doit pointer vers l'installation d'ESP-IDF 5.4.3 |
| Shell ESP-IDF activé | Exécuter `. $IDF_PATH/export.sh` (Linux/Mac) ou `export.bat` (Windows) avant le build |
| Python 3.8+ | Utilisé via `sys.executable` pour tous les appels de sous-processus, ce qui garantit une cohérence de version |
| Option `--dev` | Omet `PROD_BUILD=ON` pour conserver les macros de log debug/verbeux dans le firmware |

### Ajouter une nouvelle variante

1. Ouvrez `boards/esp32s3_4827s043c/build_scripts/variants.py`.
2. Ajoutez une entrée à `VARIANTS` en utilisant `make_variant_args()` :

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. Vérifiez la configuration CMake : `python build_one.py 16mb_serial_grblhal --check`.
4. Lancez une compilation complète : `python build_one.py 16mb_serial_grblhal`.

> **Rappel de contrainte :** WiFi (`WIFI_SERVICE`) et Bluetooth (`BT_SERVICE`) sont mutuellement exclusifs sur cette carte (pas de PSRAM). `cmake/sanity_check.cmake` l'impose au moment de la configuration. Consultez [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) avant d'ajouter de nouvelles combinaisons de services, ainsi que [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour les implications sur le budget RAM.

---

## 11. Modules associés

| Module | Relation |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | BSP compilé par ces scripts — `board_init`, configuration de LVGL, pilote d'affichage RGB, tactile GT911 |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | Application d'usine dont les artefacts d'installation sont préparés lors des compilations de variantes classiques |
| [`tools_build_scripts.md`](tools_build_scripts.md) | Outils de compilation à l'échelle du dépôt : `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | Scripts de compilation d'une carte voisine — motif identique à trois fichiers, affichage SPI |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | Scripts de compilation d'une carte voisine — affichage SPI, tactile résistif |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | Carte voisine ESP32-S3 — affichage RGB 800×480, même motif de script de compilation |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | Carte voisine ESP32-S3 — affichage 7 pouces 800×480 |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Conventions et recommandations de compilation communes aux cartes |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matrice de compatibilité des fonctionnalités — à consulter avant de modifier les indicateurs de transport ou de service |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format de la partition de ressources UI ; explique les entrées et les sorties de `generate_resources.py` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contraintes du tas mémoire (heap) ESP32-S3 pertinentes pour le choix de la variante |
