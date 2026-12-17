---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

Board Support Package (BSP) pour la carte **ESP32-S3 BZM TFT 3.5″**, qui associe un écran SPI piloté par un ST7796 à un contrôleur tactile capacitif GT911. Le BSP fait le lien entre les pilotes matériels bas niveau, LVGL et la couche applicative ESP3D, et est accompagné d'une application d'usine autonome et d'un système de variantes de build basé sur Python.

---

## Table des matières

1. [Aperçu du matériel](#1-aperçu-du-matériel)
2. [Structure du module](#2-structure-du-module)
3. [Architecture](#3-architecture)
4. [Référence du composant BSP](#4-référence-du-composant-bsp)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [Sous-système d'affichage](#42-sous-système-daffichage)
   - 4.3 [Sous-système tactile](#43-sous-système-tactile)
   - 4.4 [Système d'événements de commande](#44-système-dévénements-de-commande)
5. [Séquence d'initialisation](#5-séquence-dinitialisation)
6. [Flux de données](#6-flux-de-données)
7. [Application d'usine](#7-application-dusine)
8. [Système de build](#8-système-de-compilation)
9. [Référence de configuration](#9-référence-de-configuration)
10. [Intégration avec la couche applicative](#10-intégration-avec-la-couche-applicative)
11. [Modules associés](#11-modules-associés)

---

## 1. Aperçu du matériel

| Attribut | Valeur |
|---|---|
| MCU | ESP32-S3 (module WROOM) |
| Contrôleur d'affichage | ST7796 |
| Interface d'affichage | SPI (SPI matériel avec DMA) |
| Format de couleur de l'affichage | RGB565 (16 bits) |
| Contrôleur tactile | GT911 |
| Interface tactile | I2C |
| Interface de carte SD | SPI |
| Contrôle du rétroéclairage | GPIO (PWM en option via LEDC) |
| Encodeur | Quadrature via ESP32-S3 PCNT (facultatif) |
| Boutons | Jusqu'à 3, actifs à l'état bas |
| Buzzer | Buzzer passif piloté par GPIO |

La carte intègre un TFT 3.5″ avec multi-touch capacitif. Contrairement aux cartes à écran tactile résistif de la même famille (voir [esp32_3248s035r](esp32_3248s035r_bsp.md)), aucune calibration n'est nécessaire pour le GT911 — les coordonnées sont lues directement depuis le contrôleur via I2C.

---

## 2. Structure du module

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. Architecture

### 3.1 Graphe de dépendance des composants

```mermaid
graph TD
    subgraph Application["Couche application"]
        APP["ESP3DX / UIManager<br/>(firmware principal)"]
    end

    subgraph BSP["Composant BSP<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["Pilotes matériels<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>Panneau SPI ST7796"]
        GT911["touch_gt911<br/>Tactile GT911 I2C"]
        BL["disp_backlight<br/>Contrôle du rétroéclairage"]
        I2C["bus_i2c<br/>Bus I2C partagé"]
    end

    subgraph LVGL_Stack["Pile LVGL"]
        LVGL["Cœur LVGL<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>Périphérique d’entrée tactile"]
    end

    subgraph System["Services ESP3D"]
        ACT["activity_manager<br/>Détection de réveil"]
        SNAP["esp3d_snapshot<br/>Capture d’écran"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 Modèle de tâches à l'exécution

```mermaid
graph LR
    subgraph Core0["Cœur 0 - Réseau & CNC"]
        NET["Tâche réseau / série"]
        GH["Tâche hôte GCode"]
    end

    subgraph Core1["Cœur 1 - IU (LVGL)"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() toutes les LVGL_TICK_PERIOD_MS" --> UI
    UI -- "lvgl_flush_cb" --> DISP["Écran ST7796<br/>(SPI + DMA)"]
    DISP -- "notify_lvgl_flush_ready<br/>(rappel d'ISR)" --> UI
    UI -- "touch_read_cb<br/>(sondage 10 ms)" --> TOUCH["GT911 Tactile<br/>(I2C)"]
```

LVGL **doit** s'exécuter entièrement sur le Core 1. Le mutex `_lock_t lvgl_api_lock` (renvoyé par `get_lvgl_lock()`) doit être détenu par tout code du Core 0 appelant les API LVGL.

---

## 4. Référence du composant BSP

### 4.1 `board_init()`

**Fichier :** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

Initialisation matérielle de haut niveau. Appelée une seule fois depuis `ESP3DX::begin()` avant le démarrage de la tâche UI.

```c
esp_err_t board_init(void);
```

**Séquence des opérations :**

1. `activity_manager_init()` — initialise le suivi d'inactivité / de réveil
2. *(si `ESP3D_BRIGHTNESS_CONTROL_FEATURE`)* `backlight_configure()` + `backlight_set(0)` — rétroéclairage éteint pendant l'initialisation
3. `st7796_spi_configure()` — configure le bus SPI et le panneau ST7796
4. `init_touch_controller()` — configure le bus I2C et le GT911
5. `init_lvgl()` — crée l'affichage LVGL, alloue les tampons de dessin, démarre la minuterie de tick, enregistre les callbacks de flush et d'indev
6. `control_events_init()` — enregistre les identifiants d'événements LVGL personnalisés

Renvoie `ESP_OK` en cas de succès; la première étape en échec renvoie immédiatement son `esp_err_t`.

**Fonctions d'accès** (utilisées par `ESP3DXUi`) :

| Fonction | Renvoie |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — le handle d'affichage LVGL actif |
| `get_lvgl_lock()` | `_lock_t*` — mutex pour l'accès à l'API LVGL depuis d'autres cores |
| `get_touch_indev()` | `lv_indev_t*` — le périphérique d'entrée tactile LVGL |

---

### 4.2 Sous-système d'affichage

#### Pilote : ST7796 sur SPI

Le panneau ST7796 est initialisé par le pilote partagé `disp_st7796_spi` (voir [display_drivers_spi](display_drivers_spi.md)). La configuration est fournie par `disp_st7796_spi_def.h` (instance spécifique à la carte des broches et des timings de `spi_st7796_config_t`).

| Paramètre | Description |
|---|---|
| `spi_bus.host` | Index de l'hôte SPI (`SPI2_HOST` ou `SPI3_HOST`) |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | Affectation des broches GPIO |
| `spi_bus.clock_speed_hz` | Horloge SPI (généralement 40 à 80 MHz) |
| `display.width / height` | Résolution du panneau |
| `display.orientation` | Rotation mappée sur le registre MADCTL |
| `interface.swap_color_bytes` | Inversion des octets RGB565 pour l'alignement DMA |

#### Tampons de dessin LVGL

Les tampons sont alloués dans la **DRAM capable de DMA** (`MALLOC_CAP_DMA`) :

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

Le double buffering est contrôlé par `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. Lorsqu'il est activé, `lvgl_buf2` est alloué en plus de `lvgl_buf1`, ce qui permet aux transferts DMA de se chevaucher avec le cycle de rendu suivant.

#### `lvgl_flush_cb()`

Appelé par LVGL lorsqu'une zone modifiée doit être envoyée à l'affichage :

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *(si `ESP3D_SNAPSHOT_FEATURE`)* Capture les données de pixels vers un `FILE*` ouvert dans `g_snapshot`, par blocs de 120 octets
2. *(si `DISPLAY_SWAP_COLOR_FLAG`)* Inverse les octets du tampon RGB565 sur place via `lv_draw_sw_rgb565_swap()`
3. Appelle `esp_lcd_panel_draw_bitmap()` pour envoyer le rectangle via SPI/DMA

#### `notify_lvgl_flush_ready()`

Enregistré comme `esp_lcd_panel_io_callbacks_t.on_color_trans_done`. Déclenché lorsque le transfert DMA SPI est terminé, il appelle `lv_display_flush_ready()` pour débloquer LVGL.

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

Callback `esp_timer` périodique qui fait avancer la base de temps LVGL :

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

Période : `LVGL_TICK_PERIOD_MS` millisecondes (définie dans `tasks_def.h`).

---

### 4.3 Sous-système tactile

Protégé par `ESP3D_TOUCH_FEATURE`. Lorsqu'il est désactivé, tous les symboles liés au tactile sont omis.

#### Pilote : GT911 sur I2C

Le GT911 est un contrôleur tactile capacitif multi-touch. LVGL n'utilise que le premier point de contact. La configuration est fournie par `touch_gt911_def.h` (instance spécifique à la carte de `touch_gt911_config_t`).

| Champ | Description |
|---|---|
| `i2c_addr[3]` | Adresses I2C candidates (0x5D / 0x14), terminées par 0 |
| `i2c_port` | Index du port I2C |
| `i2c_clk_speed` | Fréquence I2C (généralement 400 kHz) |
| `rst_pin / int_pin` | Broches GPIO de reset et d'interruption |
| `swap_xy / invert_x / invert_y` | Corrections d'orientation des coordonnées |
| `x_max / y_max` | 0 = détecté automatiquement depuis les registres du périphérique |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` — initialise le bus I2C partagé
2. `touch_gt911_configure()` — programme le GT911 et vérifie la communication I2C

#### `touch_read_cb()`

Enregistré comme callback de lecture du périphérique d'entrée LVGL. Appelé toutes les **10 ms** (configuré via `lv_timer_set_period`).

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Logique de réveil :** le premier événement tactile survenu après une période d'inactivité de l'écran est transmis à `activity_process_event()`. Si le gestionnaire d'activité indique une transition de réveil, le contact est *consommé* — il réinitialise la minuterie d'inactivité mais ne **déclenche pas** d'événement d'appui vers LVGL. Cela évite qu'un appui accidentel provoque une action dans l'interface après le réveil de l'écran.

```mermaid
flowchart TD
    A["touch_read_cb appelé"] --> B{"touch_data.is_pressed?"}
    B -- Non --> C{"était déjà pressé ?"}
    C -- Oui --> D{"consommé\npour le réveil ?"}
    D -- Oui --> E["Effacer le drapeau de réveil\nLog : relâchement ignoré"]
    D -- Non --> F["activity_process_event()\nLog : relâché"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- Non --> G
    B -- Oui --> H{"première pression\n(pas déjà pressé) ?"}
    H -- Oui --> I["activity_process_event()"]
    I --> J{"a renvoyé true\n(déjà actif) ?"}
    J -- Oui --> K["data->state = PRESSED\ntransmettre les coordonnées"]
    J -- Non --> L["consumed_for_wakeup = true\ndata->state = RELEASED\nLog : consommé"]
    H -- Non --> M{"consumed_for_wakeup?"}
    M -- Non --> K
    M -- Oui --> G
```

---

### 4.4 Système d'événements de commande

**Files:**
- `control_event.h` — structure `control_event_t`
- `control_types.c` — `control_events_init()` et identifiants d'événements personnalisés

#### `control_event_t`

Structure unifiée transmise avec tout événement de contrôle LVGL personnalisé :

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### Événements LVGL personnalisés

Trois codes d'événement LVGL personnalisés sont enregistrés après `lv_init()` :

| Variable globale | Signification |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Un interrupteur physique a été enfoncé |
| `LV_EVENT_SWITCH_RELEASED` | Un interrupteur physique a été relâché |
| `LV_EVENT_POTENTIOMETER_CHANGED` | La valeur du potentiomètre analogique a changé |

Les identifiants sont attribués dynamiquement par `lv_event_register_id()` et stockés dans des globales `lv_event_code_t` au niveau du module. Cette carte n'utilise pas les chemins d'encodeur ou de potentiomètre dans le BSP principal (ils restent disponibles pour une extension future), mais les événements sont préenregistrés afin que la couche applicative puisse s'y abonner de manière uniforme sur toutes les cartes prises en charge.

> **Remarque :** `control_events_init()` **doit** être appelé après `lv_init()`. `board_init()` garantit cet ordre.

---

## 5. Séquence d'initialisation

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as pilote SPI ST7796
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [si double tampon]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. Flux de données

### 6.1 Chemin de rendu (LVGL → Affichage)

```mermaid
flowchart LR
    subgraph Core1["Cœur 1"]
        LV["LVGL\nlv_task_handler()"] -- "zone à rafraîchir" --> FC["lvgl_flush_cb()"]
        FC -- "facultatif\ninversion des octets RGB565" --> FC
        FC -- "facultatif\nécriture de l'instantané\n(blocs de 120 octets)" --> FILE["FILE* sur flash/SD"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["transfert DMA SPI"]
    end
    DMA -- "ISR on_color_trans_done" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["Panneau ST7796\nTFT 3,5 pouces"]
```

### 6.2 Chemin d'entrée tactile (Matériel → LVGL)

```mermaid
flowchart LR
    FINGER["Doigt sur la vitre"] --> GT911["GT911 (I2C)\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\ntoutes les 10 ms"]
    CB -- "vérification d'activité" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "réveil : consommer" --> DROP["Supprimer l'événement d'appui"]
    ACT -- "déjà actif : passer" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["Geste LVGL\n& routage"]
```

---

## 7. Application d'usine

**Emplacement :** `boards/esp32s3_bzm_tft35_gt911/Factory/`

L'application d'usine est un **projet ESP-IDF autonome** compilé séparément du firmware principal. Elle s'exécute directement sur le matériel sans LVGL, en utilisant des écritures SPI en bare-metal pour l'affichage et un framebuffer logiciel (`gfx.c`).

### 7.1 Objectif

- Tests de recette matériel après l'assemblage du PCB
- Procédure de mise à jour du firmware basée sur la carte SD
- Gestion des partitions OTA (sauvegarde/restauration de `otadata`)
- Capture d'instantanés d'écran pour vérification visuelle

### 7.2 Modules principaux

| Module | Fichier(s) | Description |
|---|---|---|
| Affichage | `st7796.c` | Initialisation SPI bare-metal + flush (sans LVGL) |
| Tactile | `touch.c` / `touch.h` | Enveloppe GT911 renvoyant `touch_point_t` |
| Graphismes | `gfx.c` | Framebuffer logiciel, primitives, instantané |
| Boutons | `buttons.c` | GPIO actif à l'état bas, `button_is_pressed()` / `button_wait_press()` |
| Encodeur | `encoder.c` | Décodeur quadrature PCNT, garde GPIO_NUM_NC |
| Buzzer | `buzzer.c` | Buzzer passif sur GPIO, `buzzer_beep_short()` |
| Carte SD | `sdcard.c` | Montage/démontage FAT en SPI |
| Principal | `main.c` | Système de menus, OTA, mise à jour SD, instantanés |

### 7.3 Initialisation de l'affichage en mode usine

`st7796_init()` exécute une séquence matérielle complète :

1. Configurer les sorties GPIO DC / RST / rétroéclairage
2. Initialiser le bus SPI2 + attacher le périphérique à `TFT_SPI_FREQ_HZ`
3. Réinitialisation matérielle via la broche RST (10 ms à l'état bas → 120 ms de rétablissement)
4. SLPOUT (0x11) + 120 ms
5. MADCTL (0x36) — orientation issue de `rotation_map[]`
6. COLMOD (0x3A) — format de pixel 0x55 (RGB565)
7. Courbes gamma positive/négative (0xE0 / 0xE1)
8. DISPON (0x29)

`st7796_flush()` transfère les données de pixel en **blocs de 4 096 octets** via un SPI en polling afin de respecter les limites de taille DMA.

### 7.4 Hooks du bootloader d'usine

Deux couches de substitution du bootloader existent :

| Chemin | Hook | Objectif |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | Framework de hooks léger |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` + `is_button_pressed` | Détecte un appui long sur le bouton au démarrage ; sauvegarde `otadata` et l'efface pour forcer l'application d'usine au prochain redémarrage |

### 7.5 Outils de flashage

| Script | Description |
|---|---|
| `tools/flash_all.py` | Flasher le bootloader + la table de partitions + l'application d'usine + le firmware complet |
| `tools/flash_factory.py` | Flasher uniquement la partition de l'application d'usine |

---

## 8. Système de compilation

**Emplacement :** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

Le système de compilation suit le même schéma que toutes les autres cartes du projet.

### 8.1 Points d'entrée

| Script | Utilisation CLI | Description |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | Compiler une seule variante |
| `build_one.py` | `python build_one.py --check` | Simulation CMake (sans compilation) |

### 8.2 Chaîne de traitement des variantes

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["Construire le dictionnaire de config\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"--clean flag ?"}
    CLEAN -- Oui --> RM["clean_build_dir()\nnettoyer le répertoire d'installation"]
    CLEAN -- Non --> RES["generate_resources()\npartition ui_resources"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` part de `DEFAULT_OFF_CMAKE_ARGS` (toutes les fonctionnalités optionnelles à OFF) et active sélectivement les drapeaux :

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

La fonction `check_variant()` exécute une passe de configuration CMake (`run_cmake_check`) sans compiler — utilisée en CI pour vérifier le sdkconfig et la logique CMake sans compilation complète.

---

## 9. Référence de configuration

### 9.1 Constantes d'affichage (`board_config.h`)

| Macro | Description |
|---|---|
| `BOARD_NAME_STR` | Nom de carte lisible par un humain |
| `BOARD_VERSION_STR` | Chaîne de version de la carte |
| `DISPLAY_WIDTH_PX` | Résolution horizontale |
| `DISPLAY_HEIGHT_PX` | Résolution verticale |
| `DISPLAY_BUFFER_LINES_NB` | Nombre de lignes de balayage par buffer de dessin LVGL |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = allouer deux buffers pour le chevauchement DMA |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = intervertir les octets du RGB565 avant le transfert SPI |
| `LVGL_TICK_PERIOD_MS` | Intervalle de tick LVGL en millisecondes |

### 9.2 Constantes tactiles

| Macro | Description |
|---|---|
| `TOUCH_I2C_PORT_IDX` | Index du périphérique I2C |
| `TOUCH_I2C_SDA_PIN` | GPIO SDA |
| `TOUCH_I2C_SCL_PIN` | GPIO SCL |
| `TOUCH_I2C_FREQ_HZ` | Horloge I2C (p. ex. 400000) |
| `TOUCH_RST_PIN` | GPIO de réinitialisation GT911 |
| `TOUCH_IRQ_PIN` | GPIO d'interruption GT911 |
| `TOUCH_SWAP_XY_FLAG` | Inverser les axes X/Y dans la configuration GT911 |
| `TOUCH_MIRROR_X_FLAG` | Inverser la coordonnée X |
| `TOUCH_MIRROR_Y_FLAG` | Inverser la coordonnée Y |

### 9.3 Gardes de fonctionnalités

| Définition de fonctionnalité | Effet lorsqu'elle est activée |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Compile l'affichage + le chemin d'initialisation LVGL |
| `ESP3D_TOUCH_FEATURE` | Compile l'initialisation GT911 + `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Compile l'appel de configuration du rétroéclairage |
| `ESP3D_SNAPSHOT_FEATURE` | Compile le bloc de capture de pixels dans `lvgl_flush_cb` |

### 9.4 Pilote GT911 (`touch_gt911_config_t`)

Voir [touch_drivers](touch_drivers.md) pour la documentation complète des champs.

Le BSP fournit une instance de configuration par défaut spécifique à la carte dans `touch_gt911_def.h`, référencée sous `touch_gt911_default_config`.

### 9.5 Pilote SPI ST7796 (`spi_st7796_config_t`)

Voir [display_drivers_spi](display_drivers_spi.md) pour la documentation complète des champs.

Le BSP fournit une instance de configuration par défaut spécifique à la carte dans `disp_st7796_spi_def.h`, référencée sous `st7796_default_config`.

### 9.6 Pilote de rétroéclairage (`backlight_config_t`)

Voir [display_drivers_spi](display_drivers_spi.md) pour la documentation complète des champs.

Le BSP fournit une instance de configuration par défaut spécifique à la carte dans `disp_backlight_def.h`, référencée sous `backlight_cfg`.

---

## 10. Intégration avec la couche applicative

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["Matériel prêt"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() sur le Core 1"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\ninit du thème, création de l'écran"]
```

La tâche UI acquiert `get_lvgl_lock()` autour de chaque appel à `lv_task_handler()`. Tout code sur le Core 0 qui doit appeler des API LVGL (p. ex. des observateurs de valeur) doit également acquérir le même verrou. Ce mutex unique protège l'ensemble du graphe d'appels LVGL.

Référez-vous à :
- `lvgl_system` — `esp3d_lvgl.cpp`, `lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`, gestion des écrans, système de thèmes
- [activity_manager](esp3d_activity_manager.md) — délai d'inactivité, politique de réveil

---

## 11. Modules associés

| Module | Documentation | Relation |
|---|---|---|
| Pilotes SPI ST7796 / ILI9341 | [display_drivers_spi](display_drivers_spi.md) | Pilote d'affichage matériel utilisé par ce BSP |
| Pilotes tactile GT911 / FT5x06 / XPT2046 | [touch_drivers](touch_drivers.md) | Pilote tactile matériel utilisé par ce BSP |
| Pilote de rétroéclairage | [display_drivers_spi](display_drivers_spi.md) | Contrôle du rétroéclairage PWM/GPIO |
| Pilote de bus I2C | [communication_bus_drivers](bus_drivers.md) | Bus I2C partagé pour GT911 |
| Gestionnaire d'activité | [activity_manager](esp3d_activity_manager.md) | Détection de réveil / d'inactivité |
| Noyau LVGL | `lvgl_system` | Moteur graphique intégré par ce BSP |
| Affichage LVGL | `lvgl_display` | Cycle de vie de `lv_display_t` |
| Périphérique d'entrée LVGL | [input_device](physical_input.md) | `lv_indev_t` et callback de lecture |
| Système d'événements LVGL | `lvgl_event_system` | `lv_event_register_id()` utilisé par `control_events_init()` |
| Noyau UI / UIManager | [ui_core](ui_core.md) | Utilise `get_lvgl_display()` et `get_lvgl_lock()` |
| Pibot Pendant v1.0 BSP | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | BSP de référence avec affichage SPI, encodeur + boutons |
| ESP32 3248S035R BSP | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | Carte similaire SPI + ST7796 avec tactile résistif (XPT2046) |
| ESP32S3 4827S043C BSP | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | Carte ESP32-S3 similaire avec affichage parallèle RGB et tactile FT5x06 |
| Documentation Factory | [docs/Factory](docs/Factory/) | Architecture de l'application Factory et bootloader OTA |
| Architecture des pilotes d'affichage | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Motifs de pilotes de panneau SPI vs RGB |

---

## a14 : `lv_conf.h` pour LVGL 9.6

`components/bsp/lv_conf.h` a été régénéré à partir du modèle LVGL 9.6.0 (`Configuration file for v9.6.0`), et les fichiers sdkconfig définissent `CONFIG_LV_CONF_SKIP=n` afin que ce fichier soit réellement utilisé (voir [Board_Support_Packages.md](Board_Support_Packages.md)). Les valeurs du projet sont conservées (`LV_MEM_SIZE` 48 KB, positions des moniteurs), `LV_USE_COLOR_FILTER` vaut 0 (les filtres de couleur ne sont pas utilisés : le retour visuel lors de l'appui est un style local plus sombre, voir [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` n'est plus défini dans le fichier : LVGL utilise `CONFIG_LV_COLOR_DEPTH`, ou 16 par défaut.
