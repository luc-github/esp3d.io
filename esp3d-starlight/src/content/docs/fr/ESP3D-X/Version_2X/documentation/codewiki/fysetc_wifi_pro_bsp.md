---
title: "FYSETC WiFi Pro — Kit de support de carte (BSP)"
---

# FYSETC WiFi Pro — Kit de support de carte (BSP)

## Introduction

Le module `fysetc_wifi_pro_bsp` est le kit de support de carte (BSP) de la carte **FYSETC WiFi Pro**. Contrairement à toutes les autres cartes prises en charge dans ce projet, le FYSETC WiFi Pro est un **pont WiFi + SD sans interface** : il n'a ni écran, ni écran tactile, ni commandes d'entrée physiques. Son seul objectif est de donner à une machine CNC une connectivité sans fil en partageant le lecteur de carte SD de la machine via WiFi (WebUI, WebDAV, mDNS, SSDP).

Comme il n'y a aucun matériel d'affichage, ce BSP est le plus petit de la base de code — `board_init()` se contente de journaliser l'identité de la carte et de renvoyer `ESP_OK`. Toute la complexité réside dans le câblage des broches matérielles, le schéma de multiplexage du SD et le réglage du sdkconfig axé sur le WiFi.

---

## Aperçu de la carte

| Propriété             | Valeur                                       |
|-----------------------|----------------------------------------------|
| **MCU**               | ESP32 (Xtensa LX6 double cœur, 240 MHz)      |
| **Flash**             | 4 Mo (DIO, 80 MHz)                           |
| **PSRAM**             | Aucune                                       |
| **Affichage**         | Aucun                                        |
| **Tactile**           | Aucun                                        |
| **Entrées matérielles** | Aucune (pas de boutons, d'encodeur, de potentiomètre) |
| **Connectivité**      | WiFi (STA + repli), UART (console/série)     |
| **Stockage**          | Carte SD via SPI (partagée avec le MCU CNC)  |
| **Nom d'hôte par défaut** | `FYSETC-WIFI-PRO`                        |
| **Identifiant de la carte** | `FYSETC_WIFI_PRO`                      |
| **Version**           | v1.0                                         |

---

## Architecture

### Contexte système

Le FYSETC WiFi Pro se situe entre une machine CNC et le réseau WiFi de l'utilisateur. Il se branche physiquement sur le connecteur de carte SD de la machine CNC et multiplexe le bus SPI du SD entre lui-même et le MCU CNC.

```mermaid
graph TD
    subgraph WiFi["Réseau WiFi"]
        Browser["Navigateur / WebUI"]
        WebDAVClient["Client WebDAV"]
        Discovery["Découverte mDNS / SSDP"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["Pile WiFi (STA)"]
        WebServer["Serveur HTTP / WebUI"]
        WebDAVSvc["Service WebDAV"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["Service SD partagé\n(SPI MUX)"]
        Serial["UART série"]
        BSP["BSP: board_init()"]
    end

    subgraph CNC["Machine CNC"]
        CNCMCU["MCU CNC\n(Marlin / grbl / FluidNC ...)"]
        SDCard["Carte SD"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|découverte| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|SPI MUX via GPIO26| SDCard
    CNCMCU -->|SPI CS| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### Architecture des modules

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h: pins\ntasks_def.h: tasks\nsd_def.h: SD config\nserial_def.h: UART config"]
    end

    subgraph Platform["Core Platform"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["Application Services"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI shared)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|logs identity| esp3d_log
    board_init -->|returns ESP_OK| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|sd_def.h config| board_init
    SerialClient -->|serial_def.h config| board_init
```

---

## Structure des fichiers du BSP

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## API publique du BSP

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` est le seul point d'entrée obligatoire appelé par `ESP3DX::begin()`. Sur cette carte, il est volontairement minimal : il journalise le nom et la version de la carte puis renvoie immédiatement `ESP_OK`. Il n'y a aucun sous-système d'affichage, LVGL, tactile ou de commande matérielle à initialiser.

> **Pourquoi si minimal ?**
> Toutes les autres cartes de ce projet initialisent LVGL, son pilote d'affichage et un contrôleur tactile dans `board_init()`. Le FYSETC WiFi Pro ne possède aucun de ces périphériques, donc la fonction ne fait rien en dehors de la journalisation d'identification. Toute l'initialisation réelle est gérée par la couche applicative (`ESP3DX::begin()`).

### Stub d'affichage (`#if ESP3D_DISPLAY_FEATURE`)

`board_init.h` protège les stubs `get_lvgl_display()` et `get_lvgl_lock()` derrière l'option de compilation `ESP3D_DISPLAY_FEATURE`. Cette option est toujours `OFF` pour cette carte (forcée dans `board_config.cmake`), donc ces stubs ne sont jamais compilés en production.

---

## Configuration matérielle (`board_config.h`)

### UART (lien console / série CNC)

| Symbole                  | Valeur            | Description                   |
|-------------------------|-------------------|-------------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1        | Émission                      |
| `UART_RX_PIN`           | GPIO_NUM_3        | Réception                     |
| `UART_PORT_IDX`         | UART_NUM_0        | Port UART matériel            |
| `UART_BAUD_RATE_BPS`    | 115200            | Vitesse par défaut            |
| `UART_RX_BUFFER_SIZE`   | 512 octets        | Tampon circulaire RX matériel |
| `UART_TX_BUFFER_SIZE`   | 0 (non tamponné)  | Les écritures sont synchrones |
| `UART_RX_FLUSH_TIMEOUT` | 1500 ms           | Délai de vidage RX au repos   |

### Carte SD en SPI

| Symbole                  | Valeur           | Description                           |
|-------------------------|------------------|---------------------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2       | SPI MISO (D0)                         |
| `SD_MOSI_PIN`           | GPIO_NUM_15      | SPI MOSI (CMD)                        |
| `SD_CLK_PIN`            | GPIO_NUM_14      | Horloge SPI (CLK)                     |
| `SD_CS_PIN`             | GPIO_NUM_26      | Sélection de carte SPI / **ligne de sélection du MUX** |
| `SD_SPI_HOST_IDX`       | SPI2_HOST        | Hôte SPI ESP-IDF                      |
| `SD_SPI_FREQ_HZ`        | 20 MHz           | Fréquence d'horloge SPI               |
| `SD_MAX_TRANSFER_SIZE`  | 4096 octets      | Limite de transfert DMA               |
| `SD_ALLOCATION_SIZE`    | 4096 octets      | Unité d'allocation de cluster FatFS   |

### Bus SD partagé (MUX)

Le FYSETC WiFi Pro utilise un schéma de **multiplexage logiciel** pour partager la carte SD entre l'ESP32 et le MCU CNC. Il n'y a pas de circuit MUX dédié — la ligne CS elle-même joue le rôle d'arbitre du bus.

| Symbole                       | Valeur        | Description                                          |
|------------------------------|---------------|------------------------------------------------------|
| `SD_SHARED_MUX_PIN`          | GPIO_NUM_26   | Identique à CS — pilote la sélection du MUX          |
| `SD_SHARED_MUX_ESP_VALUE`    | LOW (0)       | L'ESP32 possède le bus SD                            |
| `SD_SHARED_MUX_IDLE_VALUE`   | HIGH (1)      | Le MCU CNC possède le bus SD (l'ESP32 est au repos) |
| `SD_SHARED_SWITCH_DELAY_MS`  | 10 ms         | Délai de stabilisation après commutation du MUX      |
| `SD_WATCHDOG_MS`             | 300 000 ms    | Durée de détention maximale avant libération forcée  |
| `SD_CS_SENSE_PIN`            | GPIO_NUM_32   | Détecte l'activité CS du MCU CNC — LOW signifie que le MCU est occupé |
| `SD_CS_SENSE_ACTIVE_VALUE`   | LOW (0)       | Indique que le MCU pilote activement la ligne CS de la carte SD |
| `SD_POWER_PIN`               | GPIO_NUM_27   | Contrôle de l'alimentation de la carte SD            |
| `SD_POWER_ACTIVE_VALUE`      | LOW (0)       | LOW = carte SD alimentée                             |
| `SD_SHARED_D1_PIN`           | GPIO_NUM_4    | Isolation SDIO D1 (INPUT_PULLUP quand le MCU possède le bus) |
| `SD_SHARED_D2_PIN`           | GPIO_NUM_12   | Isolation SDIO D2 (INPUT_PULLUP quand le MCU possède le bus) |

> Pour la machine à états complète d'arbitrage du SD partagé et le protocole de propriété, voir [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Bus SD partagé — flux de données

```mermaid
sequenceDiagram
    participant ESP as ESP32 (WiFi Pro)
    participant MUX as GPIO26 (CS / MUX)
    participant SENSE as GPIO32 (détection CS)
    participant SD as Carte SD
    participant MCU as MCU CNC

    Note over ESP,MCU: État au repos : le MCU possède le bus (GPIO26 HIGH)

    MCU->>MUX: Active CS à LOW (démarre la transaction SPI)
    SENSE-->>ESP: GPIO32 passe à LOW, le ESP détecte que le MCU est occupé
    MCU->>SD: Transaction SPI (lecture / écriture)
    MCU->>MUX: Relâche CS à HIGH (transaction terminée)
    SENSE-->>ESP: GPIO32 passe à HIGH, le bus est libre

    ESP->>MUX: Met GPIO26 à LOW (le ESP revendique le bus)
    ESP->>SD: Transaction SPI (lecture / écriture WebDAV)
    ESP->>MUX: Met GPIO26 à HIGH (libère le bus)

    Note over MCU: Le MCU peut reprendre le bus à tout moment
```

---

## Comparaison avec les cartes à écran

Ce BSP est volontairement allégé par rapport à toutes les autres cartes du projet. Le tableau ci-dessous le compare à une carte à écran typique (par ex. `pibot_pendant_v1_0_bsp`) :

| Capacité du BSP                  | FYSETC WiFi Pro | Cartes à écran (typiques) |
|----------------------------------|:---------------:|:------------------------:|
| `board_init()`                   | ✓               | ✓                        |
| `init_lvgl()`                    | —               | ✓                        |
| `lvgl_flush_cb()`                | —               | ✓                        |
| `notify_lvgl_flush_ready()`      | —               | ✓ (cartes à écran SPI)   |
| `disp_on_vsync_event()`          | —               | ✓ (cartes à écran RGB)   |
| `increase_lvgl_tick()`           | —               | ✓                        |
| `init_touch_controller()`        | —               | ✓                        |
| `touch_read_cb()`                | —               | ✓                        |
| `button_read_cb()`               | —               | ✓ (pibot uniquement)     |
| `encoder_read_cb()`              | —               | ✓ (pibot uniquement)     |
| `potentiometer_read_cb()`        | —               | ✓ (pibot uniquement)     |
| `control_event_t`                | —               | ✓                        |
| `control_events_init()`          | —               | ✓                        |
| Carte SD (SPI, MUX partagé)      | ✓               | Facultatif (certaines cartes) |
| Application d'usine              | —               | ✓ (la plupart des cartes) |
| Bootloader personnalisé          | —               | ✓ (pibot, cartes cam)    |
| `TFT_UI_SERVICE`                 | OFF (forcé)     | ON                       |
| `TFT_TOUCH_SERVICE`              | OFF (forcé)     | ON                       |
| `BUZZER_SERVICE`                 | OFF (forcé)     | Facultatif               |
| `WIFI_SERVICE`                   | ON              | Facultatif               |

La documentation relative au système d'interface, à la tâche LVGL et aux pilotes d'affichage **ne s'applique pas** à cette carte. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) et [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour ces systèmes.

---

## Système de compilation

### Sélection de la carte par CMake (`board_config.cmake`)

Lorsque `FYSETC_WIFI_PRO=ON` est passé à CMake :

- La cible est verrouillée sur `esp32`.
- `MEMORY_4_MB=ON` est **requis** — toute autre taille de mémoire déclenche une erreur CMake fatale.
- `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` et `BUZZER_SERVICE` sont **forcés à OFF**.
- `SD_CARD_SERVICE` et `SD_SHARED_SERVICE` sont **forcés à ON**.
- Tous les drapeaux d'entrée matériel (`HARDWARE_BUTTONS`, `HARDWARE_ENCODER`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) sont définis sur OFF.
- Définitions de compilation : `-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`, `-DESP3D_FALLBACK_MODE="1"`.

### Composant IDF (`components/bsp/CMakeLists.txt`)

Le composant BSP a des dépendances minimales — pas de pilotes d'affichage, pas de LVGL, pas de bibliothèques tactiles :

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### Variantes de compilation (`build_scripts/variants.py`)

Il y a **une variante de production** et **aucune variante d'usine** pour cette carte :

| Nom de la variante    | Description                                                                |
|----------------------|----------------------------------------------------------------------------|
| `4mb_wifi_generic`   | Passerelle WiFi complète : série + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**Fonctionnalités activées dans `4mb_wifi_generic` :**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** signifie que le firmware n'analyse pas les réponses spécifiques au CNC (pas de suivi de position, pas de machine à états de l'hôte GCode). La carte agit uniquement comme une passerelle WiFi SD transparente avec une WebUI. Voir [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) pour savoir quand une cible firmware CNC est active.

### Compilation

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

---

## Disposition des partitions

La flash de 4 Mo utilise une table de partitions personnalisée. Le bootloader est étendu à 48 Ko (la table de partitions commence au décalage `0xC000`) pour accommoder la taille du bootloader IDF 5.x :

| Nom       | Type | SubType | Décalage  | Taille  | Rôle                              |
|-----------|------|---------|-----------|---------|--------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | Paramètres ESP3D (NVS)          |
| otadata   | data | ota     | 0x010000  | 8 KB    | Sélection du slot OTA           |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | Application principale          |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI + fichiers de configuration (SPIFFS) |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **Important :** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` doit être défini dans sdkconfig. Il est préconfiguré dans `sdkconfig.4mb.wifi` et appliqué automatiquement lors d'une compilation propre.

---

## Disposition des tâches FreeRTOS

> **Aucune tâche LVGL.** Cette carte n'exécute aucune tâche d'interface. Les deux cœurs sont entièrement disponibles pour le réseau et le traitement des données.

| Tâche                         | Pile     | Cœur | Priorité | Groupe de symboles de configuration |
|-------------------------------|----------|------|----------|---------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0        | `NETWORK_*`               |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10       | `UART_*`                  |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5        | `ESP3D_SOCKET_*`          |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5        | `ESP3D_SOCKET_CLIENT_*`   |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5        | `ESP3D_RENDERING_*`       |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14       | `ESP3D_GCODE_HOST_*`      |
| `streamTask`                  | 8 192 B  | 1    | 0        | `STREAM_*`                |
| httpd (interne IDF)           | 8 192 B  | tout | —        | `ESP3D_HTTP_STACK_SIZE`   |
| wifi_scan / server_scan       | 4 096 B  | tout | idle+1   | éphémère, non épinglée    |

```mermaid
graph LR
    subgraph Core0["Cœur 0 : Réseau"]
        N["networkTask\npri=0, 4 KB"]
        U["serial_rx_task\npri=10, 4 KB"]
        S["socket_rx_task\npri=5, 4 KB"]
        SC["socket_client_rx\npri=5, 8 KB"]
    end
    subgraph Core1["Cœur 1 : Traitement des données"]
        R["rendering_rx_task\npri=5, 4 KB"]
        G["gcode_host_task\npri=14, 4 KB"]
        ST["streamTask\npri=0, 8 KB"]
    end
    subgraph Unpinned["Non épinglées (éphémères)"]
        W["wifi_scan\n4 KB, idle+1"]
        SS["server_scan\n4 KB, idle+1"]
    end
```

La taille des blocs de flux s'adapte à la PSRAM. Comme cette carte ne dispose pas de PSRAM, `STREAM_CHUNK_SIZE` vaut 1024 octets (voir `tasks_def.h`).

---

## Points saillants de sdkconfig (`sdkconfig.4mb.wifi`)

| Paramètre                              | Valeur  | Justification                                    |
|----------------------------------------|---------|--------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`           | 4MB     | Contrainte de la carte                           |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`  | y       | Fréquence CPU maximale pour le débit             |
| `CONFIG_PARTITION_TABLE_OFFSET`        | 0xC000  | Permet d'héberger le bootloader de 48 Ko         |
| `CONFIG_SPIRAM` (non défini)           | —       | Pas de PSRAM sur cette carte                     |
| `CONFIG_FATFS_LFN_STACK`              | y       | Noms de fichiers longs sans allocation dans le tas |
| `CONFIG_FATFS_SECTOR_4096`            | y       | Taille de secteur des cartes SD modernes         |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`        | 1024    | L'interface web a besoin d'en-têtes volumineux   |
| `CONFIG_HTTPD_WS_SUPPORT`             | y       | Support WebSocket dans httpd                     |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM`| 5       | Tampons WiFi statiques — réduit la fragmentation du tas |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`    | y       | Tampons TX statiques                             |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`       | y       | L'ISR SPI SD survit à la pression du cache WiFi  |
| `CONFIG_UART_ISR_IN_IRAM`             | y       | L'ISR UART survit aux échecs de cache flash      |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`      | y       | Requis pour la capture de `std::bad_alloc`       |
| `CONFIG_ESP_GDBSTUB_ENABLED`          | y       | Support du débogage distant GDB                  |

Pour les implications des tampons WiFi statiques sur la fragmentation du tas, voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Configuration du service partagé SD (`sd_def.h`)

L'en-tête `sd_def.h` définit la structure `esp3dSdConfig` utilisée par `ESP3DSD::begin()` :

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

La logique d'arbitrage SD partagée (détection CS sur `GPIO32`, contrôle d'alimentation sur `GPIO27`, isolation D1/D2 sur `GPIO4`/`GPIO12`) est gérée par la couche SD Shared Service, au-dessus du BSP. Le BSP n'appelle directement aucune fonction d'arbitrage. Voir [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) pour le protocole complet de propriété.

---

## Paramètres de flash (`flash_params.json`)

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

Utilisé par `build_one.py` lors de l'appel à `esptool.py`. Le mode DIO est requis pour cet ESP32 classique (contrairement à l'ESP32-S3, qui utilise QIO).

---

## Flux d'initialisation

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log: FYSETC WiFi Pro v1.0\nCarte WiFi+SD sans écran"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nInitialisation NVS"]
    F --> G["ESP3DValues::begin()\nInitialisation du système observable"]
    G --> H["ESP3DNetwork::begin()\nDémarrage WiFi STA"]
    H --> I["Démarrage des services réseau\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 pour la liaison série CNC"]
```

La responsabilité du BSP s'arrête à l'étape E. Tout le reste est piloté par le cœur applicatif (`ESP3DX`). C'est voulu : une carte sans écran n'a aucun matériel d'affichage à configurer, et tous les autres services (SD, UART, WiFi) s'initialisent à partir des structures de configuration définies dans les fichiers d'en-tête du BSP.

---

## Documentation associée

| Document | Sujet |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocole d'arbitrage du bus SD entre l'ESP32 et le MCU CNC |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilité des fonctionnalités, modèle d'utilisation du transport WiFi/CNC |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice complète matériel/connectivité/services x SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentation du tas, budget RAM WiFi, stratégie de tampons statiques |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Comment ajouter ou modifier les BSP de carte |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport et système d'état des connexions |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Hôte GCode (non actif en mode TARGET_FW_NONE) |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture des pilotes d'affichage (ne s'applique pas à cette carte) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Système d'écrans de l'interface (ne s'applique pas à cette carte) |
