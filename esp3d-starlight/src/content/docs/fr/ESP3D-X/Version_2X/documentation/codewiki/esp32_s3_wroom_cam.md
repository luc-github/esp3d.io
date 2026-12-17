---
title: "Package de support de carte ESP32-S3-WROOM-CAM"
---

# Package de support de carte ESP32-S3-WROOM-CAM

Le module `esp32_s3_wroom_cam` est le package de support de carte (BSP) de la cible **ESP32-S3-WROOM-CAM**. Il s'agit d'un nœud boîtier de commande **sans écran** (aucun affichage, aucun buzzer) construit autour de l'ESP32-S3 avec 16 MB de flash, 8 MB de PSRAM, une caméra intégrée et l'USB OTG. Contrairement à ses cousins axés sur l'affichage comme [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md), cette carte expose toutes les sorties de diagnostic et d'état exclusivement via UART/USB-CDC et est destinée à servir de passerelle CNC connectée en WiFi avec diffusion vidéo de la caméra en option.

---

## Table des matières

1. [Profil matériel](#profil-matériel)
2. [Architecture du module](#architecture-du-module)
3. [Sous-modules](#sous-modules)
   - [Bootloader personnalisé](#bootloader-personnalisé)
   - [Application de restauration d'usine](#application-de-restauration-dusine)
   - [Package de support de carte (BSP)](#package-de-support-de-carte-bsp)
   - [Scripts de build et variantes](#scripts-de-build-et-variantes)
4. [Organisation de la mémoire flash](#disposition-de-la-mémoire-flash)
5. [Flux de démarrage et de restauration](#flux-de-démarrage-et-de-récupération)
6. [Variantes de build](#variantes-de-build)
7. [Instructions de build](#instructions-de-build)
8. [Principales différences avec les cartes à écran](#principales-différences-avec-les-cartes-à-écran)
9. [Contraintes matérielles](#contraintes-matérielles)

---

## Profil matériel

| Propriété | Valeur |
|---|---|
| MCU | ESP32-S3 (Xtensa LX7 double cœur) |
| Flash | 16 MB SPI |
| PSRAM | 8 MB (SPI octal) |
| Connectivité | WiFi 802.11 b/g/n (Bluetooth **exclu** — conflit PSRAM sur S3) |
| Affichage | **Aucun** |
| Tactile | **Aucun** |
| Buzzer | **Aucun** |
| Caméra | Oui (`CAMERA_SERVICE` — OV2640 ou compatible via `esp32_camera`) |
| USB | USB OTG (USB série via `USB_SERIAL_SERVICE`) |
| Bouton de restauration | GPIO0 — bouton BOOT (actif à l'état bas, pull-up interne, broche de strapping) |

> **Exclusion PSRAM/BT :** L'ESP32-S3 ne peut pas fonctionner simultanément avec 8 MB de PSRAM et Bluetooth en raison du partage de la RF. Cette carte est **WiFi uniquement** par conception ; les variantes BT sont interdites par le système de build. Voir [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md) pour la règle d'application.

---

## Architecture du module

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["Carte ESP32-S3-WROOM-CAM"]
        BTL["Chargeur d'amorçage personnalisé\n(hooks.c)"]
        FAC["Application de récupération d'usine\n(main.c)"]
        BSP["Composant BSP\n(board_init.c)"]
        FW["Micrologiciel OTA principal\n(ota_0 / ota_1)"]
    end

    subgraph Build["Système de compilation"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(point d'entrée CLI)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["Périphériques matériels"]
        CAM["Caméra\n(esp32_camera)"]
        USB["USB-Serial OTG\n(usb_serial)"]
        SD["Carte SD"]
        GPIO0["GPIO0\nBouton BOOT"]
    end

    BTL -->|"GPIO0 maintenu → récupération"| FAC
    BTL -->|"Démarrage normal"| FW
    FAC -->|"esp3dfw.bin trouvé"| SD
    FAC -->|"Écriture OTA + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build (répertoire Factory)"| FAC
```

---

## Sous-modules

### Bootloader personnalisé

**Chemins :**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — composant bootloader ESP-IDF (utilisé par le build du projet factory)
- `boards/ESP32_S3_WROOM_CAM/Factory/custom_bootloader/hooks.c` — copie source avec l'ensemble complet des fonctions

Le bootloader personnalisé implémente le **déclencheur de restauration matériel** à l'aide de l'API de hooks du bootloader ESP-IDF. Il n'y a aucun retour visuel ou sonore ; toute la journalisation va vers l'UART de débogage de la ROM.

#### Fonctions clés

| Fonction | Visibilité | Rôle |
|---|---|---|
| `bootloader_hooks_include()` | Public (ancre du linker) | Force l'objet du hook dans l'édition de liens du bootloader |
| `bootloader_before_init()` | Public | Réservé ; actuellement vide |
| `bootloader_after_init()` | Public | Détection de GPIO0 et aiguillage vers la restauration (logique principale) |
| `is_button_pressed(pin)` | Statique | Lecture GPIO avec anti-rebond — 5 échantillons sur 25 ms, retourne true si ≥ 3 lectures sont à l'état bas |
| `backup_and_erase_otadata()` | Statique | Copie les deux secteurs otadata vers le secteur flash de sauvegarde, puis efface otadata |

#### Séquence de déclenchement de la restauration

```mermaid
sequenceDiagram
    participant ROM as Bootloader ROM
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as Mémoire Flash SPI

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: Configurer GPIO0 (entrée + pull-up), attendre 100 ms
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 non pressé - démarrage normal
        HOOK-->>ROM: retour immédiat
    else GPIO0 pressé - attente du relâchement
        HOOK->>HOOK: Sonder toutes les 10 ms jusqu'au relâchement ou expiration du délai de 5 s
        alt Bouton maintenu plus de 5 s
            HOOK-->>ROM: retour (abandon de la récupération, démarrage normal)
        else Bouton relâché dans les 5 s
            HOOK->>FLASH: Lire le secteur otadata 1 (0x10000, 32 o)
            HOOK->>FLASH: Lire le secteur otadata 2 (0x11000, 32 o)
            HOOK->>FLASH: Effacer le secteur de sauvegarde (0xF000)
            HOOK->>FLASH: Écrire entry1 en 0xF000, entry2 en 0xF020, magic 0xAA55AA55 en 0xF040
            HOOK->>FLASH: Effacer le secteur otadata 1 (0x10000)
            HOOK->>FLASH: Effacer le secteur otadata 2 (0x11000)
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: Deuxième démarrage avec otadata vide - partition d'usine sélectionnée
        end
    end
```

#### Constantes flash (portée du bootloader)

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **Pourquoi pas d'écran/buzzer ?** La carte ESP32-S3-WROOM-CAM ne possède ni panneau ni matériel audio. Comparez avec [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md), qui ajoute des appels `beep_confirm()` / `beep_short()` au même flux de restauration.

---

### Application de restauration d'usine

**Chemin :** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

Une application C minimale qui occupe la partition `factory`. Elle ne s'exécute que lorsque le bootloader sélectionne factory (c.-à-d. après un effacement d'otadata déclenché par la restauration). La sortie est **UART/USB-CDC uniquement** — pas de LVGL, pas de pilote d'affichage.

#### Point d'entrée : `app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{Magic de sauvegarde\n0xAA55AA55\ntrouvé ?}
    C -- Oui --> D[Effacer la partition otadata\nÉcrire l'entrée 1 à l'offset 0\nÉcrire l'entrée 2 à l'offset 0x1000\nInvalider le magic à 0]
    C -- Non --> E[Ignorer la restauration]
    D --> F
    E --> F[sdcard_mount]
    F --> G{SD monté ?}
    G -- Non --> H[Journaliser un avertissement]
    H --> R
    G -- Oui --> I{/sdcard/esp3dfw.bin\nexiste ?}
    I -- Non --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- Oui --> K[esp_ota_begin sur next_update_partition]
    K --> L[Flux fread vers esp_ota_write\nblocs de 4 Ko]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[renommer en /sdcard/esp3dfw.ok]
    O --> P[Attente 3 s]
    P --> Q([esp_restart - démarre le nouveau firmware])
    N -- échec --> ERR[renommer en /sdcard/esp3dfw.bad\nJournaliser l'erreur]
    ERR --> R
    R[Attente 10 s] --> T([esp_restart - revient au dernier slot OTA valide])
```

#### Comportements clés

| Comportement | Détail |
|---|---|
| Restauration de otadata | Appelée en premier, avant l'init NVS, pour empêcher l'écrasement du secteur de sauvegarde |
| Nom du fichier firmware | `/sdcard/esp3dfw.bin` |
| Marqueur de succès | Renommé en `/sdcard/esp3dfw.ok` |
| Marqueur d'échec | Renommé en `/sdcard/esp3dfw.bad` (chemin d'erreur flash uniquement) |
| Taille de bloc | 4 096 octets (`static uint8_t buf[4096]` alloué sur la pile) |
| Journalisation de progression | Toutes les 64 KB via `ESP_LOGI` |
| Redémarrage sans mise à jour | Délai de 10 s puis `esp_restart()` (retour au dernier slot OTA valide) |

#### Dépendances (application Factory)

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(constantes des broches de la carte)"]
    MAIN --> VER["version.h\n(chaine VERSION_BOOTLOADER)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA write/end/set_boot)"]
    MAIN --> FLASH["esp_flash\n(IDF - lecture/ecriture brute de la flash)"]
    MAIN --> PART["esp_partition\n(IDF - recherche/effacement/ecriture de partition)"]
```

---

### Package de support de carte (BSP)

**Chemin :** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

Le BSP est volontairement minimal car cette carte n'a ni écran, ni tactile, ni encodeur. Il expose une API standard `board_init.h` appelée par la couche plateforme du firmware au démarrage.

#### Surface de l'API

| Symbole | Retourne | Description |
|---|---|---|
| `board_init()` | `esp_err_t` | Initialisation matérielle de haut niveau — caméra (facultative), pas d'écran |
| `board_get_name()` | `const char *` | Retourne `BOARD_NAME_STR` depuis `board_config.h` |
| `board_get_version()` | `const char *` | Retourne `BOARD_VERSION_STR` depuis `board_config.h` |
| `board_init_usb()` | `esp_err_t` | Démarre la tâche série USB (`usb_serial_create_task`) — protégée par `ESP3D_USB_SERIAL_FEATURE` |
| `board_deinit_usb()` | `esp_err_t` | Détruit la tâche série USB — protégée par `ESP3D_USB_SERIAL_FEATURE` |

#### Logique de `board_init()`

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log nom de la carte]
    B --> C{ESP3D_CAMERA_FEATURE\nactivé ?}
    C -- Oui --> D[esp32_camera_init\navec esp3dCameraConfig]
    D --> E{Init OK ?}
    E -- Non --> F[esp3d_log_e\nnon bloquant, continuer]
    E -- Oui --> G
    F --> G
    C -- Non --> G([retour ESP_OK])
```

> **La caméra est non bloquante :** Un échec d'initialisation de la caméra n'interrompt pas le démarrage du firmware. Cela permet au firmware de fonctionner en mode dégradé si le capteur est absent ou défectueux.

#### Protections de fonctionnalités à la compilation

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

Celles-ci correspondent aux drapeaux `OPTION()` de CMake (`USB_SERIAL_SERVICE`, `CAMERA_SERVICE`) via `cmake/features.cmake`. Voir [Build_Development_Tools](Build_and_Development_Tools.md) pour le pipeline de fonctionnalités.

#### Comparaison du BSP avec les cartes à écran

Le BSP de cette carte est nettement plus simple que celui de ses cousins avec écran :

| Fonction BSP | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | Caméra uniquement | Affichage + Tactile + Encodeur + Buzzer + Potentiomètre | Affichage + Tactile |
| `increase_lvgl_tick` | **Absent** | ✓ | ✓ |
| `lvgl_flush_cb` | **Absent** | ✓ | ✓ |
| `touch_read_cb` | **Absent** | ✓ | ✓ |
| `encoder_read_cb` | **Absent** | ✓ | ✗ |
| `board_init_usb` | ✓ | **Absent** | **Absent** |
| Initialisation caméra | ✓ | **Absent** | **Absent** |

---

### Scripts de build et variantes

**Chemin :** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

Trois fichiers Python reprennent le schéma utilisé pour toutes les cartes de ce dépôt.

#### `build_one.py`

Point d'entrée CLI. Accepte un nom de variante unique ainsi que des drapeaux facultatifs.

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — supprime le répertoire de build et la sortie de l'installateur, puis quitte
- `--check` — exécute `idf.py reconfigure` (CMake uniquement) sans build complet

#### `common.py`

Aides partagées. Responsabilités clés :

| Fonction | Rôle |
|---|---|
| `build_variant(config)` | Orchestre clean → build cmake → rapport de taille → copie des artefacts factory → génération de la carte flash |
| `check_variant(config)` | Exécute uniquement le reconfigure CMake (vérification rapide) |
| `copy_factory_artifacts(cmake_args)` | Copie les binaires bootloader/partition de `Factory/installer/ESP3D-FACTORY_16MB/` vers le répertoire d'installateur de la variante |
| `build_config_name(cmake_args)` | Déduit `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` à partir des drapeaux CMake |
| `generate_flash_map(config)` | Appelle `tools/flash_scripts/flash_mgr.py --generate` pour le répertoire d'installateur |
| `_ensure_clean_build_dir(build_dir)` | Vide le répertoire de build s'il a déjà été utilisé pour un `IDF_TARGET` différent |
| `_build_missing_factory(source_dir)` | Déclenche automatiquement le build factory lorsque ses artefacts sont absents |

**Application forcée d'`IDF_TARGET` :** toutes les commandes de build et de vérification définissent explicitement `env["IDF_TARGET"] = "esp32s3". Cela empêche la sélection du mauvais circuit intégré même si l'environnement du shell diffère.

**Prise en charge du build parallèle :** `CMAKE_BUILD_PARALLEL_LEVEL` est transmis depuis l'argument `--jobs=N` passé par `build_mgr.py` (idf.py n'a pas d'option `-j` en ligne de commande).

#### `variants.py`

Définit les dictionnaires `VARIANTS` (firmware principal) et `FACTORY_VARIANTS` (récupération d'usine) utilisés par `build_one.py` et par `build_mgr.py` de premier niveau.

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"artefacts bootloader + partition\ncopiés vers l'installateur de variante/"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

Génère la liste d'arguments CMake pour une variante. Elle commence par passer **toutes** les options connues de carte/fonctionnalité à OFF (pour empêcher des valeurs obsolètes du cache CMake de se propager entre les builds incrémentaux), puis n'active que les options explicitement listées :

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

Cela garantit des builds déterministes et reproductibles, quel que soit l'état du cache CMake local.

---

## Disposition de la mémoire flash

La disposition suivante est dérivée de `Factory/partitions/partitions_16mb.csv` et des constantes intégrées dans `hooks.c` / `main.c`.

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### Disposition du secteur de sauvegarde (à 0xF000)

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

Le mot magique situé en `0xF040` constitue la poignée de main entre le bootloader et l'application d'usine :
- **Le bootloader** écrit le mot magique après avoir terminé la sauvegarde → signale à l'application d'usine de restaurer
- **L'application d'usine** lit le mot magique, restaure les entrées, puis écrit `0x00000000` pour l'invalidation

---

## Flux de démarrage et de récupération

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : La ROM charge le bootloader personnalisé

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 configuré, stabilisation de 100 ms

    CheckButton --> NormalBoot : GPIO0 HIGH (non enfoncé)
    CheckButton --> WaitRelease : GPIO0 LOW (enfoncé)

    WaitRelease --> AbortRecovery : Maintenu plus de 5 s
    WaitRelease --> BackupOtadata : Relâché dans les 5 s

    AbortRecovery --> NormalBoot : Le démarrage normal continue

    BackupOtadata --> EraseOtadata : Sauvegarde écrite en 0xF000
    EraseOtadata --> SoftwareReset : Secteurs otadata effacés

    SoftwareReset --> BootloaderInit : Second démarrage - otadata vide

    NormalBoot --> SelectPartition : Le bootloader lit otadata
    SelectPartition --> FactoryApp : otadata vide → usine sélectionnée
    SelectPartition --> MainFirmware : otadata valide → slot OTA sélectionné

    FactoryApp --> RestoreOtadata : Lit la magic en 0xF040
    RestoreOtadata --> MountSD : otadata restaurée, magic invalidée
    MountSD --> FlashFirmware : esp3dfw.bin trouvé sur la SD
    MountSD --> Reboot10s : SD indisponible ou aucun fichier
    FlashFirmware --> RebootApp : Écriture OTA + set_boot_partition
    Reboot10s --> MainFirmware : Retour au dernier slot OTA valide
    RebootApp --> MainFirmware : Démarre le firmware nouvellement flashé

    MainFirmware --> Running : board_init() → caméra + série USB
    Running --> [*]
```

---

## Variantes de build

Toutes les variantes partagent la configuration de base suivante :

| Option CMake | Valeur |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### Matrice des variantes

| Nom de la variante | `TARGET_FW_*` | Répertoire de build | Répertoire d'installation |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **Dépendance des artefacts d'usine :** les trois variantes principales exigent que la variante d'usine soit construite en premier. `common.py::copy_factory_artifacts()` déclenche automatiquement `factory_16mb` si son répertoire de sortie est absent.

### Notes sur les interactions entre fonctionnalités

- **Caméra + WiFi :** les deux fonctionnent simultanément. Les tampons d'images de la caméra sont alloués dans la PSRAM (`MALLOC_CAP_SPIRAM`) afin d'éviter d'épuiser la DRAM.
- **Pas de Bluetooth :** le BT est exclu sans condition par `cmake/sanity_check.cmake`.
- **WebUI disponible :** `WEBUI_SERVER=ON` active l'interface web intégrée sur WiFi. SSDP est à OFF pour cette carte.
- **La liaison CNC est une liaison série USB :** `USB_SERIAL_SERVICE=ON`. Le client et le serveur de sockets sont tous les deux à OFF. Voir le modèle de rôle WiFi/transport CNC dans la [vue d'ensemble de l'architecture](Core_Platform_and_Infrastructure.md).

---

## Modifications du build a14

- Le nom du répertoire d'installation provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- Nouvelle variante `16mb_wifi_marlin` (préparation pour Marlin, `TARGET_FW_MARLIN=ON`, liaison CNC série USB, WiFi + WebUI, caméra, SD).

---

## Instructions de build

### Prérequis

- ESP-IDF v5.4.3 installé et sourcé
- Variable d'environnement `IDF_PATH` définie (ou mise à jour dans `common.py`)
- Python 3.x

### Construire une seule variante

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### Flasher

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### Récupération d'usine via carte SD

1. Copiez le binaire du firmware principal à la racine de la carte SD sous le nom `esp3dfw.bin`
2. Maintenez GPIO0 (bouton BOOT) enfoncé au démarrage
3. Relâchez-le lorsque la carte redémarre (dans les 5 s suivant l'appui)
4. L'application d'usine programme `esp3dfw.bin` dans `ota_0`, puis redémarre
5. En cas de succès, `esp3dfw.bin` est renommé en `esp3dfw.ok` sur la carte SD
6. En cas d'échec, `esp3dfw.bin` est renommé en `esp3dfw.bad` pour diagnostic

---

## Principales différences avec les cartes à écran

Cette carte omet volontairement les sous-systèmes présents sur toutes les cartes à écran :

| Sous-système | Cartes à écran | ESP32-S3-WROOM-CAM |
|---|---|---|
| Pilote d'écran (SPI/RGB/I80) | Requis | **Absent** |
| Init LVGL + minuterie de tick | Requis | **Absent** |
| Contrôleur tactile | Requis | **Absent** |
| Retour buzzer dans le bootloader | présent sur pibot_pendant_v1_0 | **Absent** |
| Interface graphique de l'application d'usine | Menus complets + GFX | **UART/USB-CDC uniquement** |
| Encodeur / potentiomètre | pibot_pendant_v1_0 | **Absent** |
| Caméra | absente sur toutes les cartes à écran | **Présente** |
| Série USB comme liaison CNC principale | rare | **Standard** |
| PSRAM | 0–4 MB sur les autres | **8 MB** |

L'absence de LVGL signifie qu'aucun sous-système de [UI Framework & Screens](UI_Framework_and_Screens.md) n'est compilé pour cette cible. `board_init.c` n'appelle ni `init_lvgl()`, ni `increase_lvgl_tick()`, ni aucun callback de rafraîchissement de l'écran.

---

## Contraintes matérielles

### Mémoire

| Mode | DRAM disponible approximative |
|---|---|
| WiFi actif | ~75 KB (avant les allocations PSRAM) |
| Bluetooth | **Non pris en charge** |

Les tampons d'images de la caméra sont alloués dans la PSRAM (`MALLOC_CAP_SPIRAM`). La marge de 8 MB de PSRAM rend cette carte nettement moins contrainte que les cibles à DRAM seule pour les charges de travail caméra et web.

### Attention au pin de strapping GPIO0

GPIO0 est un pin de strapping de l'ESP32-S3. La pull-up interne est activée par le hook du bootloader (`gpio_ll_pullup_en`). Un circuit externe connecté à GPIO0 ne doit pas le maintenir à LOW au démarrage, sauf si une récupération d'usine est souhaitée.

### Ordre d'initialisation de l'USB OTG

`board_init_usb()` est appelé séparément de `board_init()`. La couche plateforme doit appeler les deux dans l'ordre :

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

L'USB OTG et l'UART standard peuvent journaliser simultanément.

### Application par le système de build

- `IDF_TARGET` est défini explicitement à `esp32s3` dans chaque appel à `subprocess.run()` — les remplacements provenant de l'environnement externe sont ignorés.
- L'utilitaire `_ensure_clean_build_dir()` écrit un fichier marqueur `.idf_target` et vide le répertoire de build en cas de cible différente, ce qui évite une contamination silencieuse entre cibles.

---

## Documentation associée

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP de référence avec écran et pile LVGL complète
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Bootloader avec retour de récupération par buzzer (comparaison)
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`, conventions de variantes, `sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — Transports série USB, socket WiFi et WebSocket
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — Hôte GCode, cibles FluidNC / GRBL / grblHAL
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Conseils sur le tas mémoire et la fragmentation
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Matrice de compatibilité des fonctionnalités


## Documents de conception (dépôt)

- [camera](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
