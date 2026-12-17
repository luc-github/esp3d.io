---
title: "Module de carte ESP32_C3_BARE"
---

# Module de carte ESP32_C3_BARE

Le module de support de carte **ESP32_C3_BARE** fournit des scripts de build, des définitions BSP et une configuration matérielle pour une passerelle WiFi-série minimale basée sur ESP32-C3. Contrairement aux cartes équipées d'un écran de ce dépôt (voir [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) ou [esp32_3248s035r.md](esp32_3248s035r.md)), cette carte est **sans écran** : elle n'emporte ni TFT, ni contrôleur tactile, ni interface LVGL. Son seul objectif est de relier un contrôleur CNC (Grbl / grblHAL / FluidNC) en UART à un client distant de l'interface web via WiFi.

---

## Table des matières

1. [Objectif et périmètre](#1-objectif-et-périmètre)
2. [Profil matériel](#2-profil-matériel)
3. [Architecture du module](#3-architecture-du-module)
4. [Composant BSP](#4-composant-bsp)
5. [Système de build](#5-système-de-build)
6. [Variantes de build](#6-variantes-de-build)
7. [Répartition de la flash](#7-disposition-de-la-flash)
8. [Carte des tâches FreeRTOS](#8-carte-des-tâches-freertos)
9. [Contraintes de fonctionnalités](#9-contraintes-sur-les-fonctionnalités)
10. [Flux de build](#10-workflow-de-compilation)
11. [Comparaison des capacités avec les autres cartes](#11-comparaison-des-capacités-avec-les-autres-cartes)
12. [Documentation associée](#12-documentation-associée)

---

## 1. Objectif et périmètre

L'ESP32-C3-BARE agit comme une **passerelle WiFi sans écran** entre un PC hôte qui exécute l'interface web et une machine CNC connectée via une série UART. L'architecture est volontairement minimale :

- **WiFi** → sert l'interface web intégrée, gère HTTP + WebSocket, mDNS, SSDP et les mises à jour OTA.
- **Série (UART0)** → transmet les commandes GCode au contrôleur CNC et relaie les réponses.

Il n'existe aucune interface utilisateur locale, de quelque nature que ce soit. Toute l'interaction avec l'utilisateur se fait à distance via un navigateur.

```mermaid
graph LR
    PC["PC / Navigateur\n(Interface Web)"]
    C3["ESP32-C3-BARE\n(Passerelle WiFi)"]
    CNC["Contrôleur CNC\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0 (Série)\nTX=GPIO21 RX=GPIO20\n115200 bauds"| CNC
```

---

## 2. Profil matériel

| Propriété | Valeur |
|---|---|
| SoC | ESP32-C3 (RISC-V mono-cœur, 160 MHz) |
| Flash | 4 MB (DIO, 80 MHz) |
| PSRAM | Aucune |
| Écran | Aucun (sans écran) |
| Tactile | Aucun |
| Bluetooth | Non utilisé (variantes WiFi uniquement) |
| USB | USB-JTAG/CDC uniquement (pas d'USB OTG) |
| UART (CNC) | UART0 — TX : GPIO21, RX : GPIO20 |
| Débit UART | 115200, 8N1, aucun contrôle de flux |
| Carte SD | SPI via multiplexeur — **broches à définir, implémentation reportée** |
| Nom d'hôte de la carte | `ESP32-C3-BARE` |
| Secours WiFi | Mode 1 (rester en STA en cas d'échec de connexion) |
| Chaîne nom de la carte | `"ESP32-C3-BARE"` |
| Version de la carte | `"v1.0"` |

---

## 3. Architecture du module

### 3.1 Arborescence du dépôt

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET, sdkconfig selection, feature overrides
├── flash_params.json           # esptool flash parameters (chip, mode, freq, reset)
├── partitions_4mb.csv          # Single-OTA partition table for 4MB flash
├── sdkconfig.4mb.wifi          # Default sdkconfig for 4MB WiFi build
├── build_scripts/
│   ├── build_one.py            # CLI entry-point: build or check a single variant
│   ├── common.py               # Shared build helpers: build_variant, check_variant
│   └── variants.py             # Variant definitions and make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF component registration
        ├── board_config.h      # Pin assignments and hardware constants
        ├── board_init.h / .c   # board_init(), board_get_name(), board_get_version()
        ├── serial_def.h        # Extern declaration of esp3dSerialConfig
        ├── sd_def.h            # SD card config (SPI via multiplexer, pins NC)
        └── tasks_def.h         # FreeRTOS task sizes, priorities, and buffer sizes
```

### 3.2 Relations entre les composants

```mermaid
graph TD
    subgraph Build_Scripts["Scripts de compilation"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["Composant BSP (components/bsp/)"]
        H1["board_config.h\nDéfinitions des broches, paramètres UART"]
        H2["tasks_def.h\nTailles des piles, priorités"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["Configuration de la carte"]
        C1["board_config.cmake\nIDF_TARGET, sdkconfig,\nfonctionnalités désactivées de force"]
        C2["sdkconfig.4mb.wifi\nCPU, WiFi, HTTP, RTOS\nValeurs par défaut"]
        C3["partitions_4mb.csv\nDisposition de la flash"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"appelle idf.py avec\nles options CMake -D"| Config
    Config -->|"charge les chemins d'inclusion du BSP"| BSP
    BSP -->|"utilisé par"| CORE["Plateforme centrale\n(esp3d_core, serial_client,\nnetwork, http_service)"]
```

---

## 4. Composant BSP

Le BSP de cette carte est volontairement minimal — pas d'écran, pas de contrôleur tactile, pas d'encodeur et pas d'application de récupération d'usine.

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

Contrairement aux cartes équipées d'un écran (qui appellent `init_lvgl()`, `init_touch_controller()`, `lvgl_flush_cb()`, etc.), ce BSP n'effectue aucune initialisation de périphérique au démarrage. Tout le matériel dont le firmware a besoin (UART, WiFi, pile HTTP) est initialisé par les modules correspondants de la plateforme centrale.

### 4.2 `board_config.h` — Affectation des broches

| Constante | Valeur | Description |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | Débit par défaut du CNC |
| `UART_PORT_IDX` | `UART_NUM_0` | Port UART matériel |
| `UART_RX_BUFFER_SIZE` | `512` | Tampon circulaire RX UART |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | Délai de vidage à l'inactif |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **Non connecté — SD reportée** |
| `SD_SPI_FREQ_KHZ` | `4000` | Fréquence SPI lorsque la SD est implémentée |

### 4.3 `tasks_def.h` — Dimensionnement FreeRTOS

Comme l'ESP32-C3 est **mono-cœur**, toutes les tâches utilisent le Core 0. Il n'y a pas de séparation Core 1 / Core 0 comme sur les cartes bi-cœur (Xtensa / ESP32-S3).

Voir [§8 Carte des tâches FreeRTOS](#8-carte-des-tâches-freertos) pour le tableau complet.

### 4.4 `sd_def.h` — Carte SD (reportée)

La carte SD utilise le SPI via un multiplexeur. Les quatre broches SPI sont actuellement à `GPIO_NUM_NC`. La structure de configuration `esp3dSdConfig` est présente et correctement typée, mais le matériel n'est pas encore câblé. N'activez pas `SD_CARD_SERVICE` tant que la conception du multiplexeur n'est pas finalisée et que les broches ne sont pas attribuées.

### 4.5 Dépendances CMake

Le composant BSP déclare les exigences de composants IDF suivantes :

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

Aucune dépendance LVGL, aucun pilote d'écran et aucun pilote tactile n'existent.

---

## 5. Système de build

### 5.1 Responsabilités des scripts

| Script | Rôle |
|---|---|
| `build_one.py` | Point d'entrée CLI : analyse le nom de la variante et les indicateurs, dispatch vers `build_variant()` ou `check_variant()` |
| `common.py` | Moteur de build de bas niveau : invoque `idf.py`, applique `IDF_TARGET=esp32c3`, gère les répertoires de build, génère la carte de flash |
| `variants.py` | Couche de données : définit le dictionnaire `VARIANTS` et l'usine `make_variant_args()` |

### 5.2 Modèle `make_variant_args()`

Toutes les options CMake listées dans `ROOT_CMAKE_OPTIONS` sont d'abord réglées sur `OFF`, puis les indicateurs propres à chaque variante sont passés sur `ON`. Ce modèle explicite « liste blanche puis activation » empêche des valeurs de cache CMake obsolètes ou héritées d'activer des fonctionnalités non souhaitées.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 Flux de compilation

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["Analyser le nom de la variante\ndepuis VARIANTS + FACTORY_VARIANTS"]
    CHECK{"--check présent ?"}
    CLEAN{"--clean présent ?"}
    RM["Supprimer le répertoire de build\net le répertoire de l'installateur"]
    RECONF["idf.py reconfigure\n(config CMake uniquement)"]
    BUILD["idf.py build\n(IDF_TARGET=esp32c3 imposé)"]
    SIZE["idf.py size\n(affiche le rapport de taille)"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["Sortie 0 - OK"]
    FAIL["Sortie non nulle - ÉCHEC"]

    CLI --> PARSE --> CHECK
    CHECK -->|Oui| RECONF
    CHECK -->|Non| CLEAN
    CLEAN -->|Oui| RM --> OK
    CLEAN -->|Non| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 Application forcée de la cible IDF

`common.py` écrit un fichier marqueur `.idf_target` dans le répertoire de build. À l'invocation suivante, si la cible en cache diffère de `"esp32c3"`, l'intégralité du répertoire de build est **supprimée** avant la reconfiguration. Cela évite une corruption subtile du cache CMake entre cibles.

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 Builds de production et de développement

| Indicateur | Effet |
|---|---|
| *(par défaut)* | `PROD_BUILD=ON` injecté automatiquement |
| `--dev` passé au script | `PROD_BUILD` non ajouté — la journalisation de débogage et les asserts sont actifs |

### 5.6 Prise en charge des builds parallèles

L'argument `--jobs=N` est transmis via `CMAKE_BUILD_PARALLEL_LEVEL` (et non via `idf.py -j`, qui n'est pas pris en charge). Il est transmis par `build_mgr.py` lors de l'orchestration de builds parallèles multi-cartes (voir [tools_build_scripts.md](tools_build_scripts.md)).

### 5.7 Répertoires de sortie

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

---

## 6. Variantes de build

Cette carte n'a **aucune variante d'usine** (`FACTORY_VARIANTS = {}`). Il n'y a pas de bootloader personnalisé, pas d'application de récupération d'usine et pas de mécanisme de sauvegarde/restauration des données OTA au démarrage — alors que tout cela existe sur les cartes à boîtier de commande complet comme `pibot_pendant_v1_0`.

### 6.1 Référence des variantes

| Nom de la variante | Firmware CNC | WiFi | Série | mDNS | SSDP | WebUI | Heure | Mise à jour | Répertoire de build |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin (travail préparatoire a14) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

Les quatre variantes partagent un ensemble de fonctionnalités identique — la seule différence est l'indicateur `TARGET_FW_*`, qui détermine quel analyseur de réponses CNC et quelle logique de contrôle de flux GCode sont compilés. Voir [cnc_grbl.md](cnc_grbl.md), [cnc_grblhal.md](cnc_grblhal.md) et [cnc_fluidnc.md](cnc_fluidnc.md) pour les différences au niveau de l'analyseur.

### 6.2 Ensemble de fonctionnalités activées (toutes les variantes)

```mermaid
graph LR
    subgraph ON["Toujours actif"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

subgraph OFF["Toujours inactif (contraintes de la carte)"]
        HTTPS["HTTPS_SERVICE\n(pas de PSRAM)"]
        USB["USB_SERIAL_SERVICE\n(pas d'OTG)"]
        TFT["TFT_UI_SERVICE\n(pas d'écran)"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(broches à définir)"]
    end
```

---

**a14:** le nom du répertoire d'installation provient de CMake (`installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt`, qui porte le suffixe `_LOG_<LEVEL>` ; à défaut, il utilise `build_config_name()`). Cette carte n'a pas d'écran, donc pas de `ui_resources` et pas de `--build-name`.

## 7. Disposition de la flash

Le schéma de partitionnement utilise un **seul emplacement OTA**, sans partition `ota_1`, ce qui sacrifie la sécurité des mises à jour redondantes au profit d'une région application plus grande et d'un volume SPIFFS important pour les ressources WebUI et les fichiers utilisateur.

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **Remarque :** il n'existe pas de partition `ota_1`. Les mises à jour OTA écrasent directement `ota_0`. Si une mise à jour est interrompue, l'appareil peut ne pas démarrer tant qu'il n'est pas re-flasché via USB.

### Paramètres de flash (`flash_params.json`)

| Paramètre | Valeur |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. Carte des tâches FreeRTOS

L'ESP32-C3 est **mono-cœur** — toutes les tâches sont épinglées sur le cœur 0. Il n'y a pas de tâche LVGL (cœur 1), pas de tâche de rendu d'interface et pas d'interruption de vidage de l'affichage. Le modèle d'ordonnancement est plus simple que sur les cartes bi-cœur.

```mermaid
graph TD
    subgraph Core0["Core 0 - Toutes les tâches"]
        T1["Tâche réseau (tftNetwork)\nPile : 4096 B | Priorité : 0"]
        T2["Tâche flux (tftStream)\nPile : 8192 B | Priorité : 0"]
        T3["UART RX (esp3d_serial_rx_task)\nPile : 4096 B | Priorité : 10"]
        T4["Hôte GCode (esp3d_gcode_host_task)\nPile : 4096 B | Priorité : 14"]
        T5["Socket RX (esp3d_socket_rx_task)\nPile : 4096 B | Priorité : 5"]
        T6["WS RX / Client WS\nPile : 4096-8192 B | Priorité : 5"]
        T7["RX de rendu\nPile : 4096 B | Priorité : 5"]
        T8["Daemon HTTP (httpd)\nPile : 6144 B"]
        T9["Éphémère : wifi_scan, server_scan\nPile : 4096 B | Priorité : 1"]
    end
```

### Référence des tailles de tâches

| Tâche | Pile | Priorité | Cœur |
|---|---|---|---|
| Réseau (`tftNetwork`) | 4096 B | 0 | 0 |
| Flux (`tftStream`) | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| Hôte GCode | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| Client WS | 8192 B | 5 | 0 |
| Rendu RX | 4096 B | 5 | 0 |
| Daemon HTTP | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**Taille de bloc:** `STREAM_CHUNK_SIZE = 1024 B` (pas de PSRAM ; augmentée sur les cartes équipées d'une PSRAM).

**Limites HTTP (sans PSRAM):**

| Constante | Valeur |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. Contraintes sur les fonctionnalités

Les fonctionnalités suivantes sont **désactivées de façon permanente** par `board_config.cmake`, quel que soit le drapeau CMake passé par l'appelant :

| Drapeau de fonctionnalité | Raison de la désactivation forcée |
|---|---|
| `HTTPS_SERVICE` | Les tampons TLS (~50 KB/connexion) nécessitent une PSRAM — le C3 n'en a pas |
| `USB_SERIAL_SERVICE` | L'ESP32-C3 ne dispose que de l'USB-JTAG/CDC ; aucun périphérique USB OTG |
| `TFT_UI_SERVICE` | Aucun matériel d'affichage sur cette carte |

Les fonctionnalités suivantes sont **absentes de toutes les définitions de variantes** (désactivées par omission) :

| Fonctionnalité | Remarque |
|---|---|
| `BT_SERVICE` | Non utilisé ; WiFi et BT sont mutuellement exclusifs sur le C3 en raison des contraintes de RAM |
| `SD_CARD_SERVICE` | Le matériel SD n'est pas encore câblé (voir [§4.4](#44-sd_defh--carte-sd-reportée)) |
| `LUA_INTERPRETER_SERVICE` | Non nécessaire pour une passerelle sans écran |
| `SOCKET_CLIENT_SERVICE` | Non applicable — le WiFi est le lien *distant*, pas le lien *CNC* |
| `WS_CLIENT_SERVICE` | Non nécessaire |
| `NOTIFICATIONS_SERVICE` | Non nécessaire |
| `CAMERA_SERVICE` | Aucun matériel de caméra |

Pour le tableau des contraintes à l'échelle du système (WiFi vs. BT, SOCKET_CLIENT vs. WEB_SERVICES, etc.), consultez [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## 10. Workflow de compilation

### 10.1 Prérequis

- ESP-IDF v5.4.3 installé et sourcé (ou variable d'environnement `IDF_PATH` définie).
- Python 3.x disponible dans le PATH système.

### 10.2 Compiler une seule variante

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 Compiler via le Build Manager

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

Consultez [tools_build_scripts.md](tools_build_scripts.md) pour la documentation de `build_mgr.py`.

### 10.4 Flash

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 Gestion de sdkconfig

Le fichier `sdkconfig.4mb.wifi` contient les valeurs `CONFIG_*` par défaut de cette carte. Il est appliqué **une seule fois** — lorsque le fichier `build/<variant>/sdkconfig` n'existe pas encore. Après la première compilation, les modifications faites via `menuconfig` sont conservées lors des ré-exécutions de `cmake`.

Pour réinitialiser aux valeurs par défaut de la carte :

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **Ne modifiez pas** `build/<variant>/sdkconfig` directement pour des changements permanents — modifiez plutôt `sdkconfig.4mb.wifi`.

---

## 11. Comparaison des capacités avec les autres cartes

| Capacité | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3 (RISC-V) | ESP32-S3 | ESP32 (Xtensa) | ESP32-S3 |
| Cœurs | 1 | 2 | 2 | 2 |
| Flash | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | Aucune | 8 MB | Aucune | 8 MB |
| Écran | Aucun (sans écran) | ILI9341 SPI | ILI9341 SPI | RGB parallèle |
| Tactile | Aucun | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | Non | Oui | Oui | Oui |
| WiFi | Oui | Oui | Oui | Oui |
| Bluetooth | Non utilisé | BT SPP / BLE | — | — |
| HTTPS | Non (pas de PSRAM) | Oui | Non (pas de PSRAM) | Oui |
| USB série | Non (pas d'OTG) | Non | Non | Oui |
| Application d'usine | Non | Oui | Oui | Oui |
| Bootloader personnalisé | Non | Oui | Non | Non |
| Encodeur | Non | Oui | Non | Non |
| Buzzer | Non | Oui | Non | Oui |

---

## 12. Documentation associée

| Document | Pertinence |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilité des fonctionnalités, modèle d'utilisation WiFi/CNC, « tickets » de ressources |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice complète des fonctionnalités matériel × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Tas de mémoire, fragmentation, budget RAM WiFi vs BT |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Conventions générales de compilation des cartes |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Architecture du service hôte GCode |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Machine à états et contrôle de flux du streaming GCode |
| [cnc_grbl.md](cnc_grbl.md) | Cible Grbl : analyseur, gestion des réponses |
| [cnc_grblhal.md](cnc_grblhal.md) | Cible grblHAL : analyseur, contrôle de flux |
| [cnc_fluidnc.md](cnc_fluidnc.md) | Cible FluidNC : analyseur, streaming de fichiers |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport et modèle d'état |
| [mdns.md](mdns.md) | Référence des services enregistrés mDNS |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP de boîtier de commande complet (référence de contraste) |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Outils de développement (passerelle série, test WebSocket, simulateurs) |
