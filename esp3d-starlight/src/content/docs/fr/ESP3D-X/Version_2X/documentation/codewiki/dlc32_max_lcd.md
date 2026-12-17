---
title: "DLC32 MAX LCD — Pack de support de carte"
---

# DLC32 MAX LCD — Pack de support de carte

Le BSP **DLC32 MAX LCD** cible un boîtier de commande CNC compact basé ESP32 qui associe un ESP32-WROOM-32U-N8 8 Mo à un écran SPI tactile capacitif 3,5″ 320 × 480 (portrait) (contrôleur ST7796). La carte est la MKS ESP-TFT35 V4.1 avec un panneau TS35 ; les réglages d'affichage ont été confirmés sur matériel le 2026-09-30. C'est une carte uniquement affichage et tactile : pas de carte SD, pas d'encodeur rotatif, pas de potentiomètre et aucun buzzer activé par défaut. Toute la saisie utilisateur passe par l'écran tactile.

Le BSP se trouve sous `boards/dlc32_max_lcd/` et compte parmi les cartes documentées aux côtés du [BSP pibot\_pendant\_v1\_0](pibot_pendant_v1_0.md) et des [cartes d'affichage esp32s3](esp32s3_8048s043c.md). Il s'intègre aux [pilotes périphériques matériels](Hardware_Peripheral_Drivers.md) partagés, à la [plateforme centrale](Core_Platform_and_Infrastructure.md) et au [framework UI](UI_Framework_and_Screens.md).

---

## Table des matières

1. [Aperçu de l'architecture](#1-aperçu-de-larchitecture)
2. [Spécification matérielle](#2-spécification-matérielle)
3. [Structure des composants du BSP](#3-structure-des-composants-du-bsp)
4. [Séquence d'initialisation de la carte](#4-séquence-dinitialisation-de-la-carte)
5. [Sous-système d'affichage](#5-sous-système-daffichage)
6. [Sous-système tactile](#6-sous-système-tactile)
7. [Événements de commande](#7-événements-de-contrôle)
8. [Organisation des tâches FreeRTOS](#8-répartition-des-tâches-freertos)
9. [Organisation des partitions de flash](#9-répartition-des-partitions-de-flash)
10. [Système de build](#10-système-de-build)
11. [Variantes de firmware](#11-variantes-de-firmware)
12. [Variantes sdkconfig](#12-variantes-de-sdkconfig)
13. [Principales différences avec les autres cartes](#13-principales-différences-avec-les-autres-cartes)

---

## 1. Aperçu de l'architecture

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\nConstantes broches & temporisation]
        BI[board_init.c\nInitialisation matérielle]
        CT[control_types.h/.c\nÉvénements personnalisés LVGL]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nConfiguration de compilation LVGL]
        TASKS[tasks_def.h\nTailles & priorités des tâches]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\nInstances de pilotes]
    end

    subgraph HW_DRIVERS["Pilotes des périphériques matériels"]
        ST7796[disp_st7796_spi\nPilote d'affichage SPI]
        FT6336[touch_ft6336u\nPilote tactile I2C]
        BL[disp_backlight\nRétroéclairage GPIO]
        I2C[bus_i2c\nBus I2C partagé]
    end

    subgraph CORE["Plateforme de base"]
        ACT[activity_manager\nGestion veille / inactivité]
        SNAP[esp3d_snapshot\nCapture d'écran]
        LOG[esp3d_log]
    end

    subgraph UI["Framework UI (Core 1)"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[Écrans]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

Le BSP est la seule couche propre à une carte. Tout ce qui se trouve au-dessus (UIManager, écrans, hôte GCode, transports de communication) est partagé entre toutes les cartes. `board_init()` est le point d'entrée unique appelé par `ESP3DX::begin()` avant le démarrage de la tâche UI.

---

## 2. Spécification matérielle

| Composant | Détail |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8 (Xtensa LX6 double cœur, 240 MHz) |
| **Flash** | 8 Mo (pas de PSRAM) |
| **Écran** | 3,5″ 320 × 480 SPI TFT, utilisé en portrait fixe — ST7796 |
| **Tactile** | Contrôleur capacitif FT6336U, I2C |
| **Rétroéclairage** | GPIO 5, actif bas (inversé), variation PWM |
| **Série CNC** | UART2 (matérielle) |
| **Entrées physiques** | 1 bouton physique (GPIO 35) ; 3 boutons virtuels via l'interface tactile |
| **Carte SD** | Aucune (désactivée dans la configuration de la carte) |
| **Buzzer** | Emplacement GPIO 22 — désactivé par défaut |
| **Encodeur** | Non prévu |
| **Potentiomètre** | Non prévu |

### Brochage GPIO

| Fonction | GPIO | Remarques |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| Rétroéclairage | 5 | Actif bas (inversé), PWM LEDC 5 kHz |
| Tactile SDA | 0 | I2C0 |
| Tactile SCL | 4 | I2C0 |
| Tactile INT | 21 | |
| Tactile RST | 14 | |
| UART2 RX | 16 | Entrée série CNC |
| UART2 TX | 17 | Sortie série CNC |
| Bouton physique | 35 | Entrée uniquement, sans pull-up |
| Buzzer | 22 | Emplacement GPIO, non activé |

---

## 3. Structure des composants du BSP

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

Les fichiers `*_def.h` contiennent les structures `const` de configuration des pilotes, instanciées directement à partir des constantes de `board_config.h`. Ce modèle évite la configuration dynamique et regroupe toutes les constantes matérielles en un seul endroit.

---

## 4. Séquence d'initialisation de la carte

`board_init()` s'exécute une seule fois sur le Core 0 avant la création de la tâche LVGL. Il initialise le matériel dans un ordre de dépendance strict.

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u (I2C)
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: Démarrage du suivi veille/réveil

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure() puis backlight_set(0)
            Note over BL: Rétroéclairage éteint pendant l'initialisation
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz, 320x480 portrait
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: mirror-X uniquement (spécifique à la carte)

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() puis touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz, adresse 0x38
        end

        BI->>LV: lv_init() puis lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: allocation du tampon de dessin DMA (unique, 8 lignes)
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic (tick LVGL, 20 ms)
        BI->>ST: enregistrement de on_color_trans_done pour notify_lvgl_flush_ready
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) avec touch_read_cb
            Note over LV: Période d'interrogation du tactile : 10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: Enregistre des codes d'événement LVGL personnalisés
    end

    BI-->>App: ESP_OK
```

### Comportement en cas d'échec

Chaque étape renvoie `ESP_OK` ou journalise une erreur et retourne immédiatement. Si une étape échoue, l'application n'atteindra pas la tâche UI ; l'échec est visible dans le journal série avant que l'affichage ne soit actif.

---

## 5. Sous-système d'affichage

### Configuration du pilote

| Paramètre | Valeur |
|---|---|
| Contrôleur | ST7796 (mode SPI) |
| Hôte SPI | SPI3_HOST |
| Fréquence d'horloge | 20 MHz (40 MHz donne un écran noir uniforme avec le rétroéclairage allumé et aucune erreur dans les journaux ; 10 MHz fonctionne aussi) |
| Résolution | 320 × 480 px (portrait) |
| Profondeur de couleur | 16 bits RGB565 |
| Inversion d'octets | Activée (`DISPLAY_SWAP_COLOR_FLAG = 1`) |
| Orientation | Portrait (`DISPLAY_ORIENTATION = 0`), fixe : `DYNAMIC_ROTATION_FEATURE` OFF, `DEFAULT_ORIENTATION` `PORTRAIT`, `FIXED_UI` OFF |
| Miroir | Mirror-X uniquement, appliqué dans `board_init()` avec `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` |
| Inversion des couleurs | Activée (`DISPLAY_INVERT_FLAG = 1`) |
| Contrôle du rétroéclairage | GPIO 5, actif bas, PWM (`BACKLIGHT_PWM_ENABLED_FLAG = 1`, 5 kHz, 8 bits, timer LEDC 0 / canal 0) |

L'enum d'orientation du pilote ST7796 partagé ne comporte que quatre combinaisons et ne peut pas exprimer le mirror-X seul ; `DISPLAY_ORIENTATION` reste donc sur le portrait simple et la carte applique elle-même le miroir, comme `esp32_3248s035c`. L'UI utilise le jeu de ressources `res_480_320`, dont la disposition est dessinée pour le portrait (voir [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)).

> **Écran noir sur une nouvelle carte SPI :** avec le rétroéclairage allumé et aucune erreur, essayez d'abord une fréquence SPI basse (10 MHz) ; sur cette carte, le symptôme ressemblait à un mauvais contrôleur ou à un câblage incorrect, alors qu'il s'agissait de la fréquence SPI.

### Stratégie de tampon LVGL

```mermaid
graph LR
    LVGL["LVGL\n(Cœur 1)"] -->|"rendu partiel\n(8 lignes x 320 px = 5120 B)"| BUF["tampon DMA\n(MALLOC_CAP_DMA)"]
    BUF -->|SPI DMA| ST7796["ST7796\npanneau"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

La carte utilise un **seul** tampon de rendu partiel (8 lignes de balayage de 320 px, 5 120 octets). Le double tamponnement est explicitement désactivé (`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`) pour économiser la heap sur l'ESP32 sans PSRAM. Le callback `notify_lvgl_flush_ready` est déclenché par l'ISR de fin de transfert DMA SPI et libère LVGL pour démarrer le cycle de rendu suivant.

### Intégration des instantanés

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `lvgl_flush_cb` intercepte chaque transfert DMA et envoie les données de pixels brutes vers un fichier avant de les transmettre au panneau, ce qui permet des captures plein écran sans tampon d'image dédié.

---

## 6. Sous-système tactile

### Configuration du pilote

| Paramètre | Valeur |
|---|---|
| Contrôleur | FT6336U |
| Interface | I2C0 |
| Adresse I2C | `0x38` |
| Vitesse I2C | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| Inversion XY | Non |
| Miroir X/Y | Non |
| Période d'interrogation | 10 ms |

### Consommation du tactile au réveil

Le `touch_read_cb` met en œuvre un modèle de **toucher consommé pour le réveil** afin d'empêcher la première pression après une inactivité de l'écran de déclencher accidentellement une action de l'UI :

```mermaid
stateDiagram-v2
    [*] --> IDLE: écran inactif / toucher relâché
    IDLE --> FIRST_PRESS: toucher pressé
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() renvoie false\n(l'écran était en veille)
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() renvoie true\n(l'écran déjà actif)
    WAKEUP_CONSUMED --> IDLE: toucher relâché (ignoré)
    NORMAL_PRESS --> IDLE: toucher relâché\n(activity_process_event notifié)
    NORMAL_PRESS --> NORMAL_PRESS: toucher maintenu
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: toucher maintenu (state=RELEASED envoyé à LVGL)
```

`activity_process_event()` est appelé par le composant [Activity Manager](Core_Platform_and_Infrastructure.md), qui pilote le délai d'extinction de l'écran et le cycle atténuation/réveil.

---

## 7. Événements de contrôle

### `control_event_t`

Tous les événements d'entrée matériel de cette carte passent par une structure unifiée :

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### Énumération `control_family_t`

| Valeur | Signification | Utilisée sur cette carte |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | Boutons physiques | ✓ (GPIO 35 + 2 virtuels) |
| `CONTROL_FAMILY_SWITCH` | Commutateur 4 positions | ✗ |
| `CONTROL_FAMILY_TOUCH` | Écran tactile | ✓ (entrée principale) |
| `CONTROL_FAMILY_ENCODER` | Encodeur rotatif | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | Potentiomètre analogique | ✗ |

### Événements LVGL personnalisés

`control_events_init()` enregistre trois codes d'événement personnalisés après `lv_init()` :

| Code d'événement | Déclencheur |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Commutateur positionnel pressé (non équipé) |
| `LV_EVENT_SWITCH_RELEASED` | Commutateur positionnel relâché (non équipé) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valeur analogique modifiée (non équipé) |

Ces emplacements sont déclarés pour la compatibilité de l'interface BSP. Ils ne déclenchent aucun événement matériel sur cette carte, mais ils sont nécessaires pour que le code d'interface partagé compile sans gardes `#ifdef`. Voir [Architecture du système d'entrée](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) pour savoir comment les écrans consomment les événements de contrôle.

---

## 8. Répartition des tâches FreeRTOS

```mermaid
graph LR
    subgraph CORE0["Cœur 0"]
        NET["tftNetwork\npriorité 0 / 4 Ko"]
        UART["esp3d_serial_rx_task\npriorité 10 / 4 Ko"]
        SOCK["esp3d_socket_*\npriorité 5 / 4-8 Ko"]
    end
    subgraph CORE1["Cœur 1"]
        UI["tftUI (LVGL)\npriorité 15 / 12 Ko"]
        STREAM["tftStream\npriorité 0 / 8 Ko"]
        GCODE["esp3d_gcode_host_task\npriorité 14 / 4 Ko"]
        RENDER["esp3d_rendering_rx_task\npriorité 5 / 4 Ko"]
    end
    subgraph TIMERS["esp_timer (n'importe quel cœur)"]
        TICK["lvgl_tick\npériode de 20 ms"]
    end
```

| Tâche | Cœur | Priorité | Pile |
|---|---|---|---|
| Réseau (`tftNetwork`) | 0 | 0 | 4 096 B |
| Réception série | 0 | 10 | 4 096 B |
| Réception client socket | 0 | 5 | 8 192 B |
| Réception serveur socket | 0 | 5 | 4 096 B |
| Interface LVGL (`tftUI`) | 1 | 15 | 12 288 B |
| Hôte GCode | 1 | 14 | 4 096 B |
| Réception de rendu | 1 | 5 | 4 096 B |
| Flux (`tftStream`) | 1 | 0 | 8 192 B |

> **Important :** LVGL s'exécute exclusivement sur le cœur 1 avec la priorité la plus élevée. Tous les appels `lv_obj_*` doivent provenir de la tâche UI (ou être placés sous `lvgl_api_lock`). Voir la documentation [Architecture des écrans](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour les schémas sûrs.

Aucune PSRAM n'est équipée; `STREAM_CHUNK_SIZE` retombe donc à 1 024 B (la branche `< 2 MB` dans `tasks_def.h`).

---

## 9. Répartition des partitions de flash

La table de partitions est personnalisée, avec la table elle-même déplacée à `0xC000` (au lieu de `0x8000` en standard) pour accueillir une zone de bootloader plus grande (~44 KB contre 32 KB en standard).

```
Address    Name          Type   SubType   Size        Notes
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      Standard ESP32 bootloader
0x0C000    [pt table]   —      —         —           Partition table (custom offset)
0x0D000    nvs           data   nvs       12 KB       NVS key-value store
0x10000    otadata       data   ota        8 KB       OTA selection metadata
0x20000    app0          app    ota_0      3.1 MB     Active firmware slot
0x340000   app1          app    ota_1      3.1 MB     OTA update slot
0x660000   ui_resources  data   0x42       212 KB     LVGL icon/font/theme assets
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS user filesystem
```

> **Aucune partition d'usine** — il n'y a pas de carte SD et donc aucun mécanisme de récupération en cas de firmware inutilisable. Le double OTA (`app0` / `app1`) est la seule voie de récupération. Flashez le firmware initial avec la commande esptool complète; les mises à jour ultérieures passent par le mécanisme OTA.

La partition `ui_resources` est gérée par le [pipeline de build des ressources UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). La partition `flashfs` stocke la configuration utilisateur, les macros et les packs de langue.

---

## 10. Système de build

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"valide le nom de variante\nissu du dictionnaire VARIANTS"| BV["common.py\nbuild_variant()"]
    BV -->|"option --clean"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|compilation normale| PREP["prepare_build_dir()\n(vérification du marqueur IDF_TARGET)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"binaire de variante + en-tête des décalages"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### Fonctions principales de `common.py`

| Fonction | Rôle |
|---|---|
| `build_variant(config)` | Pipeline de build complet : nettoyage → ressources → cmake → rapport de taille → copie dans l'installateur |
| `check_variant(config)` | Uniquement le `reconfigure` CMake — valide les drapeaux sans compiler |
| `generate_resources(cmake_args, build_dir)` | Déduit la chaîne `--variant` à partir des drapeaux cmake et appelle `generate_resources.py` |
| `resource_variant_string(cmake_args)` | Convertit les drapeaux cmake en chaîne `{mem}mb_{transport}_{fw}` (par ex. `8mb_wifi_fluidnc`) |
| `build_config_name(cmake_args)` | Déduit le nom de configuration (sans suffixe de log); également transmis à `generate_resources.py` comme `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs |
| `installer_config_name(cmake_args, build_dir)` | Nom du répertoire d'installateur calculé par CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`), lu dans `<build_dir>/build_config_name.txt`; revient à `build_config_name()` avant toute configuration |
| `prepare_build_dir(build_dir)` | Écrit le marqueur `.idf_target`; vide le répertoire de build si la cible a changé |
| `installer_dir_for(config)` | Renvoie le chemin `installer/<installer_config_name>/` lorsque `cwd == REPO_ROOT` |

### Invocation

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

Pour compiler toutes les variantes en une seule fois, utilisez `tools/build_scripts/build_mgr.py` au niveau du dépôt, qui parcourt les cartes et appelle `build_one.py` pour chaque variante.

---

## 11. Variantes de firmware

Toutes les variantes nécessitent `MEMORY_8_MB=ON`. La carte l'impose dans `board_config.cmake` — tout autre réglage de mémoire déclenche une `FATAL_ERROR`.

WiFi et Bluetooth sont mutuellement exclusifs (pas de PSRAM; les deux piles ne peuvent pas coexister). `cmake/sanity_check.cmake` l'impose au moment de la configuration.

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin (travail préparatoire)"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + Socket client + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\nBT Serial + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\nBT Serial uniquement"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\nBLE uniquement"]
    FLUIDNC --> FS["8mb_serial_fluidnc\nUART2 uniquement"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + Socket client + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\nBT Serial + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\nBT Serial uniquement"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\nBLE uniquement"]
    GRBLHAL --> GS["8mb_serial_grblhal\nUART2 uniquement"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\nUART2 uniquement"]
    MARLIN --> MS["8mb_serial_marlin\nUART2 uniquement"]
```

### Matrice des fonctionnalités des variantes

| Variante | FW | Radio | UART2 | Client socket | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | Aucune | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | Aucune | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | Aucune | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | Aucune | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin` (`TARGET_FW_MARLIN=ON`, `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`) est la cible de build des fondations imprimante 3D / Marlin ajoutées en a14 (voir [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) et [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)).

> **Aucune variante d'usine.** `FACTORY_VARIANTS = {}` dans `variants.py`. La carte n'a pas de carte SD, donc la récupération par l'application d'usine n'est pas implémentée.

---

## 12. Variantes de sdkconfig

Cinq fichiers de valeurs par défaut sdkconfig couvrent les cinq combinaisons radio. Le système de build sélectionne le fichier approprié dans `board_config.cmake` en fonction des drapeaux `BT_SERVICE` / `WIFI_SERVICE` actifs. Le fichier n'est appliqué que lors de la **première** configuration (lorsqu'aucun fichier `sdkconfig` n'existe dans le répertoire de build); les configurations ultérieures conservent toute modification effectuée via `menuconfig`.

| Fichier | Appliqué quand |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON` avec `BT_SERIAL_SERVICE` et `BT_BLE_SERVICE` tous les deux à ON |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`, `BT_SERIAL_SERVICE=ON`, `BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`, `BT_BLE_SERVICE=ON`, `BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | Ni WiFi ni BT actif |

Tous les sdkconfig partagent les réglages principaux suivants :

| Réglage | Valeur |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. Principales différences avec les autres cartes

| Fonctionnalité | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32 (Xtensa) | ESP32 (Xtensa) | ESP32 |
| Flash | 8 MB (sans PSRAM) | 4 MB ou 8 MB (sans PSRAM) | 4 MB |
| Écran | 320×480 SPI ST7796, portrait | 240×320 SPI ILI9341 | 320×480 SPI ST7796, portrait |
| Touch | FT6336U (capacitif) | FT6336U (capacitif) | GT911 (capacitif) |
| Boutons physiques | 1 | 3 | ✗ (touch uniquement) |
| Encodeur | ✗ | ✓ | ✗ |
| Potentiomètre | ✗ | ✓ | ✗ |
| Carte SD | ✗ | ✓ | ✓ |
| Application d'usine | ✗ | ✓ | ✓ |
| Buzzer | ✗ (empreinte seulement) | ✓ | ✗ |
| Coexistence BT + WiFi | ✗ | ✗ (pas de PSRAM) | ✗ |
| Mode de repli WiFi | STA uniquement (pas d'AP) | STA avec repli AP | STA avec repli AP |
| Nom d'hôte | `DLC32-MAX-LCD` | `ESP3D-TFT` | spécifique à la carte |
| Tampon LVGL | Simple / 8 lignes | Simple / configurable | Simple / configurable |

### Comportement de repli WiFi

Cette carte définit `ESP3D_FALLBACK_MODE="1"` (rester en `wifi_sta` en cas d'échec de connexion) plutôt que le repli AP par défaut. Cela signifie qu'une connexion WiFi en échec maintient le boîtier de commande en mode STA, et l'utilisateur se reconnecte manuellement via l'[Écran d'état de la connexion](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Documentation associée

- [Matériel — PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [Architecture des pilotes d'affichage](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Architecture des écrans](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [Flux de transition entre les écrans](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [Système d'entrée](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [Gestion de la connexion](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [Développement des ressources d'interface utilisateur](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guide des ressources d'interface utilisateur](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Contraintes de mémoire](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Matrice des ressources par fonctionnalité](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [Guide esp3d\_log](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
