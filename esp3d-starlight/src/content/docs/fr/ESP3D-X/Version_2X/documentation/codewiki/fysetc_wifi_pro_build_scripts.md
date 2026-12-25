---
title: "FYSETC WiFi Pro — Scripts de build"
---

# FYSETC WiFi Pro — Scripts de build

## Introduction

Le module `fysetc_wifi_pro_build_scripts` contient l'automatisation de build basée sur Python pour la carte **FYSETC WiFi Pro**. Il suit le même modèle à trois fichiers utilisé par toutes les autres cartes du projet (`build_one.py` / `common.py` / `variants.py`), mais reflète l'identité propre de la carte : un **pont WiFi + SD sans écran**, sans affichage, sans tactile, sans Bluetooth et sans connexion directe au firmware CNC.

Contrairement aux cartes de type boîtier de commande comme `pibot_pendant_v1_0` ou à la carte à grand écran `esp32s3_8048s070c`, la FYSETC WiFi Pro n'a **aucune application Factory** et **aucune couche UI**. Sa seule variante de firmware expose la WebUI intégrée via WiFi afin que le navigateur d'une machine hôte puisse atteindre le contrôleur CNC à travers la liaison série du boîtier de commande.

---

## Identité de la carte

| Propriété | Valeur |
|---|---|
| SoC | ESP32 (Xtensa LX6, double cœur) |
| Flash | 4 MB |
| PSRAM | Aucune |
| Affichage / Tactile | Aucun (sans écran) |
| Cible IDF | `esp32` |
| Transport CNC | Série (UART) → contrôleur CNC |
| Rôle WiFi | Distant (WebUI + WebDAV + mDNS + SSDP) |
| Bluetooth | Non utilisé (WiFi et BT sont mutuellement exclusifs sur cette carte) |
| Application Factory | Aucune |

> **Contexte d'architecture :** Pour le modèle rôle WiFi vs. transport CNC et les contraintes de mémoire, voir les notes au niveau du projet dans `CLAUDE.md` et `docs/guides/esp32_memory_constraints.md`.

---

## Structure du module

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n(point d'entrée CLI)"]
    CMN["common.py\n(orchestration du build)"]
    VAR["variants.py\n(définitions des variantes)"]
    IDF["idf.py\n(outil de build ESP-IDF)"]
    FM["tools/flash_scripts/flash_mgr.py\n(générateur de plan de flash)"]
    OUT["build/fysetc_4mb_wifi_generic/\n(artefacts de build)"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n(binaires flashables + plan JSON)"]

    CLI -->|"importe VARIANTS, FACTORY_VARIANTS"| VAR
    CLI -->|"appelle build_variant / check_variant"| CMN
    CMN -->|"subprocess: idf.py build / reconfigure / size"| IDF
    CMN -->|"subprocess: --generate"| FM
    IDF --> OUT
    FM --> INST
```

---

## Référence des composants

### `build_one.py` — point d'entrée CLI

**Exported symbol:** `main()`

`main()` est le point d'entrée du script. Il :

1. Fusionne `FACTORY_VARIANTS` et `VARIANTS` en un seul dictionnaire de recherche.
2. Lit le premier argument positionnel qui n'est pas un drapeau comme nom de la variante.
3. Quitte en affichant l'aide d'utilisation (avec la liste de tous les noms de variantes) si aucun nom n'est fourni.
4. Transfère l'exécution à `check_variant` lorsque `--check` est passé, ou à `build_variant` sinon.

Le drapeau `--clean` n'est pas analysé ici — il est transmis de manière transparente à `build_variant` via `sys.argv`, où `common.py` l'examine directement.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Drapeau | Effet |
|---|---|
| *(aucun)* | Compilation incrémentale complète |
| `--clean` | Supprime le répertoire de build et le répertoire d'installation, puis quitte |
| `--check` | Reconfiguration CMake uniquement (valide la config, sans compilation) |

---

### `common.py` — Orchestration de la compilation

**Exported symbols:** `build_variant(config)`, `check_variant(config)`

Ce fichier contient toute la logique indépendante de la variante spécifique qui est compilée. Son graphe d'appels interne est le suivant :

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

Pipeline de build complet pour une variante :

1. **Nettoyage** (flag `--clean`) : supprime le répertoire de build et le répertoire installer, puis retourne immédiatement.
2. **Build CMake** (`run_cmake_build`) : lance `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build`.
3. **Rapport de taille** : exécute `idf.py size` pour afficher un récapitulatif de l'utilisation de la mémoire.
4. **Plan de flash** : appelle `generate_flash_map` pour (ré)écrire `installer/<config>/<config>.json` via `flash_mgr.py`.

#### `check_variant(config)`

Validation légère de la configuration — exécute `idf.py reconfigure` (CMake uniquement, sans compilation C). Utile pour les pré-vérifications CI ou pour valider qu'une combinaison de flags CMake est cohérente sans attendre un build complet.

#### Garde de la cible IDF

Chaque répertoire de build contient un fichier marqueur `.idf_target`. Avant chaque build ou vérification, `_ensure_clean_build_dir` lit le marqueur. Si la cible en cache diffère de `EXPECTED_IDF_TARGET` (`"esp32"`), tout le répertoire de build est supprimé afin d'éviter toute contamination entre cibles.

#### Flag `PROD_BUILD`

Sauf si `--dev` est présent dans `sys.argv`, `-D PROD_BUILD=ON` est automatiquement ajouté à chaque invocation de build ou de vérification. Cela active les chemins CMake réservés à la production (p. ex., suppression des symboles de debug, figeage des niveaux de log).

#### Builds parallèles

`common.py` reconnaît un argument `--jobs=N` transmis depuis [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`). Comme `idf.py` n'a pas de flag CLI `-j`, le parallélisme est appliqué via `CMAKE_BUILD_PARALLEL_LEVEL` dans l'environnement du sous-processus.

#### `build_config_name(cmake_args)`

Dérive la chaîne de configuration canonique à partir des flags CMake, en reproduisant la variable `BUILD_CONFIG_NAME` produite par `cmake/postbuild.cmake`. Pour cette carte, le résultat est toujours :

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

Cette chaîne est utilisée comme nom du sous-répertoire installer.

#### `generate_flash_map(config)`

Après un build réussi, cette fonction appelle `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (éventuellement avec `--flash-params boards/fysetc_wifi_pro/flash_params.json` si ce fichier existe) afin de produire un plan de flash JSON utilisé par l'outil de flash basé sur le web.

---

### `variants.py` — Définitions des variantes

**Symboles exportés :** `make_variant_args(*on_flags)`, `VARIANTS`, `FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

Met en œuvre le motif de *base tout à OFF* partagé par toutes les cartes de ce projet :

1. Toutes les options CMake connues de `ROOT_CMAKE_OPTIONS` sont passées sous la forme `-D OPTION=OFF`.
2. Chaque flag de `*on_flags` est ensuite ajouté sous la forme `-D FLAG` (l'appelant fournit le suffixe `=ON`).

Cela garantit que le changement de carte ne laisse jamais de valeurs `ON` obsolètes issues d'une configuration précédente dans le cache CMake, car chaque option est explicitement réinitialisée.

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n(liste complète des options)"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["Liste finale d'arguments CMake\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"base"| MVA
    MVA --> OUT
```

#### `VARIANTS`

La carte expose **une variante de firmware** :

| Key | `4mb_wifi_generic` |
|---|---|
| Board | `FYSETC_WIFI_PRO=ON` |
| Memory | `MEMORY_4_MB=ON` |
| CNC target | `TARGET_FW_NONE=ON` |
| CNC transport | `SERIAL_SERVICE=ON` |
| Network | `WIFI_SERVICE=ON` |
| Discovery | `MDNS_SERVICE=ON`, `SSDP_SERVICE=ON` |
| Time | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`, `WEBUI_SERVER=ON`, `WEBDAV_SERVICES=ON` |
| Storage | `SD_CARD_SERVICE=ON`, `SD_SHARED_SERVICE=ON` |
| Maintenance | `UPDATE_SERVICE=ON` |
| Répertoire de compilation | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Répertoire de travail | `REPO_ROOT` (projet firmware principal) |

**Omissions notables** (toutes explicitement `OFF`) :

| Catégorie | Options désactivées |
|---|---|
| UI | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| Bluetooth | `BT_SERVICE` |
| Série étendue | `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE` |
| Scripting | `LUA_INTERPRETER_SERVICE` |
| Notifications | `NOTIFICATIONS_SERVICE` |
| Authentication | `ESP3D_AUTHENTICATION` |
| Camera | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

Dictionnaire vide `{}`. Le FYSETC WiFi Pro n'a **aucune application d'usine** — pas de personnalisation du bootloader, pas de menu de récupération et pas de firmware de test de pré-production pour cette carte. Comparez avec [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) ou [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md), qui embarquent tous deux une application d'usine complète en plus de leur firmware principal.

---

## Flux de compilation complet

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py (ESP-IDF)
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: look up VARIANTS["4mb_wifi_generic"]
    VR-->>B1: config {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure (CMake only)
        IDF-->>CM: exit code
        CM-->>Dev: OK / FAILED
    else --clean
        B1->>CM: build_variant(config) with --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: done
    else normal build
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir (IDF_TARGET guard)
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: exit code
        CM->>IDF: idf.py size (memory report)
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: JSON flash map written
        CM-->>Dev: OK / FAILED
    end
```

---

## Chemins et environnement

| Symbole | Valeur |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | Racine du projet (deux niveaux au-dessus de `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| Répertoire de build | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Répertoire installer | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | variable d'environnement `$IDF_PATH` (repli sur `C:\Users\luc\esp\v5.4.3\esp-idf`) |
| `IDF_TARGET` | `esp32` (codé en dur ; appliqué via le marqueur `.idf_target`) |

---

## Ensemble de fonctionnalités activées

Le diagramme suivant montre quels sous-systèmes du firmware sont actifs dans la variante `4mb_wifi_generic` et comment ils se rapportent aux modules d'architecture plus larges :

```mermaid
graph TB
    subgraph "Firmware FYSETC WiFi Pro (4mb_wifi_generic)"
        SER["Client série\n(SERIAL_SERVICE)"]
        WIFI["Stack WiFi\n(WIFI_SERVICE)"]
        SD["Carte SD\n(SD_CARD_SERVICE\nSD_SHARED_SERVICE)"]
        WEB["Services web\n(WEB_SERVICES)"]
        WUI["Serveur WebUI\n(WEBUI_SERVER)"]
        WDA["WebDAV\n(WEBDAV_SERVICES)"]
        MDNS["mDNS\n(MDNS_SERVICE)"]
        SSDP["SSDP\n(SSDP_SERVICE)"]
        TIME["Service d'heure\n(TIME_SERVICE)"]
        UPD["Service de mise à jour\n(UPDATE_SERVICE)"]
        TARGET["TARGET_FW_NONE\n(hôte CNC générique)"]
    end

    subgraph "Désactivé - carte sans écran"
        direction LR
        D1["TFT_UI / Tactile"]
        D2["BT / BLE"]
        D3["Client/Serveur Socket"]
        D4["Serveur/Client WebSocket"]
        D5["Lua / Caméra / HTTPS"]
        D6["Notifications / Auth"]
    end

    SER -->|"UART ↔ contrôleur CNC"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## Modifications du build a14

- Le nom du répertoire installer vient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et se rabat sur `build_config_name()` avant toute configuration.
- Cette carte n'a pas d'écran : pas de `ui_resources`, pas de `--build-name`.

## Comment ce module s'intègre dans le système de build global

Les modules `build_scripts/` par carte sont les **nœuds feuilles** de la hiérarchie du système de build. L'orchestrateur de premier niveau est [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`), qui détecte tous les scripts de build des cartes et pilote les builds parallèles multi-cartes. Le `build_one.py` de chaque carte est également invocable de manière autonome pour les builds de développement d'une seule variante.

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n(orchestrateur de premier niveau)"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n(ce module)"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["Firmware principal\n(main/main.cpp → ESP3DX::begin())"]

    BM -->|"subprocess / import"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include BSP de la carte"| BSP
```

### Modules associés

| Module | Relation |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | BSP compagnon (`board_init.c`) ; compilé dans le firmware déclenché par ces scripts |
| [`tools_build_scripts`](tools_build_scripts.md) | Fournit `build_mgr.py` (orchestration multi-cartes) et `flash_mgr.py` (invoqué par `generate_flash_map`) |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | Les modules WiFi, HTTP, WebDAV, mDNS, SSDP et Time qui constituent l'essentiel du firmware compilé |
| [`Communication_Transports`](Communication_Transports.md) | Le transport `serial_client` (`SERIAL_SERVICE`) qui fait le lien entre le WiFi et l'UART du contrôleur CNC |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`, `ESP3DSettings` et `ESP3DValues` — le cœur du firmware que compile `idf.py build` |

---

## Guide du développeur

### Prerequisites

- ESP-IDF v5.4.3 installé et la variable d'environnement `IDF_PATH` définie.
- Python 3 in `PATH`.

### Construction de la variante

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### Programmation

Après un build réussi, les binaires prêts à être programmés et la carte JSON de flashage sont écrits dans :

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

Utilisez `tools/flash_scripts/flash_mgr.py` ou l'outil de flashage basé sur le web pour programmer l'appareil.

### Ajout d'une nouvelle variante

1. Ouvrez `variants.py`.
2. Définissez la nouvelle configuration en appelant `make_variant_args(...)` avec les drapeaux `ON` souhaités.
3. Ajoutez une entrée à `VARIANTS` (ou à `FACTORY_VARIANTS` s'il s'agit d'un build en mode usine — il n'en existe actuellement aucun pour cette carte).
4. Choisissez un chemin `build_dir` unique sous `BUILD_BASE`.

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **Rappel de contrainte :** N'activez pas `BT_SERVICE` et `WIFI_SERVICE` simultanément sur cette carte — l'ESP32 n'a pas de PSRAM et ne peut pas soutenir les deux piles radio. Voir `cmake/sanity_check.cmake` pour les exclusivités mutuelles imposées.

### Exécution via l'orchestrateur de build de premier niveau

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` détecte `build_one.py` dans le répertoire `build_scripts/` de chaque carte et l'invoque comme un sous-processus, cette carte participe donc automatiquement.
