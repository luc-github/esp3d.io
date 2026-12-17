---
title: "ESP32S3 8048 Touch LCD 7 — Package de support de la carte (BSP)"
---

# ESP32S3 8048 Touch LCD 7 — Package de support de la carte (BSP)

Le module `esp32s3_8048_touch_lcd_7_bsp` est la couche d'abstraction matérielle de la carte **ESP32-S3 8048 Touch LCD 7"** — une carte d'affichage tactile capacitif 7 pouces 800 × 480 pilotée par un contrôleur compatible ST7262 via une interface parallèle RGB 16 bits. Il initialise tous les périphériques matériels requis par le firmware du boîtier de commande, relie LVGL au panneau RGB et au contrôleur tactile GT911, gère l'extenseur d'E/S I²C CH422G qui fournit la ligne de sélection de carte (CS) de la carte SD, met en œuvre un correctif de limitation de l'horloge de pixels pour un accès sécurisé au système de fichiers, et enregistre des événements de contrôle LVGL personnalisés propres à la carte, consommés par la couche UI.

Cette carte se distingue de ses homologues 4,3 pouces et 5 pouces par son **panneau d'affichage 7 pouces**, son **extenseur d'E/S CH422G pour le routage du CS de la SD** (aucun GPIO direct disponible) et le bus I²C partagé qui transporte à la fois le trafic tactile et celui de l'extenseur. Le module de carte parent est documenté dans [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md).

---

## Table des matières

1. [Aperçu du module](#1-aperçu-du-module)
2. [Spécifications matérielles](#2-spécifications-matérielles)
3. [Architecture](#3-architecture)
4. [Détail des composants](#4-détail-des-composants)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [En-têtes de configuration](#44-en-têtes-de-configuration)
5. [Flux d'initialisation](#5-flux-dinitialisation)
6. [Sous-système d'affichage](#6-sous-système-daffichage)
   - [Pipeline parallèle RGB](#61-chaîne-parallèle-rgb)
   - [Synchronisation VSYNC](#62-synchronisation-vsync)
   - [Tampons de dessin LVGL](#63-tampons-de-dessin-lvgl)
   - [Support des instantanés](#64-support-de-la-capture)
7. [Sous-système tactile](#7-sous-système-tactile)
   - [Configuration GT911](#71-configuration-du-gt911)
   - [Rappel tactile et gestionnaire d'activité](#72-callback-tactile-et-activity-manager)
8. [Intégration de la carte SD et de l'extenseur d'E/S](#8-intégration-de-la-carte-sd-et-de-lextenseur-des)
9. [Correctif d'horloge de pixels pour l'accès au système de fichiers](#9-correctif-de-lhorloge-de-pixels-lors-des-accès-au-système-de-fichiers)
10. [Événements de contrôle personnalisés](#10-événements-de-contrôle-personnalisés)
11. [API publique](#11-api-publique)
12. [Drapeaux de fonctionnalités de compilation](#12-drapeaux-de-fonctionnalités-de-compilation)
13. [Modules homologues et références](#13-modules-voisins-et-références)

---

## 1. Aperçu du module

| Élément | Valeur |
|------|-------|
| **Nom de la carte** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **Affichage** | ST7262, parallèle RGB565 16 bits, 800 × 480 px, 7 pouces |
| **Tactile** | Goodix GT911, capacitif, I²C |
| **Extenseur d'E/S** | CH422G (I²C, bus partagé avec le tactile) — CS de la carte SD |
| **Stockage** | Carte SD via SPI2_HOST, CS activé via EXIO3 du CH422G |
| **Commandes physiques** | Aucune (encodeur, boutons, interrupteur, potentiomètre sont NC) |
| **Répertoire source** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **Fichiers source principaux** | `board_init.c`, `control_types.c` |
| **Fichiers d'en-tête principaux** | `board_init.h`, `board_config.h`, `control_event.h`, `control_types.h`, `tasks_def.h`, `disp_st7262_def.h`, `touch_gt911_def.h`, `disp_backlight_def.h` |

Le BSP est le **seul** endroit du firmware où se trouvent les détails d'E/S matériels de cette carte. Le reste du firmware (UI, hôte GCode, transports de communication) est indépendant du matériel et adresse la carte exclusivement par l'API publique exposée par `board_init.h` et les handles LVGL renvoyés par ce module.

---

## 2. Spécifications matérielles

### Affichage

| Paramètre | Valeur |
|-----------|-------|
| Contrôleur | ST7262 (RGB parallèle) |
| Interface | parallèle RGB565 16 bits (pas de SPI) |
| Taille physique | 7 pouces |
| Résolution | 800 × 480 px |
| Horloge de pixels (normale) | `DISPLAY_PCLK_FREQ_HZ` (définie dans `board_config.h`) |
| Horloge de pixels (accès FS) | `DISPLAY_PATCH_FS_FREQ_HZ` (réduite pour la sécurité SD/flash) |
| Format de couleur | RGB565 |
| Échange d'octets | Contrôlé par `DISPLAY_SWAP_COLOR_FLAG` |
| Emplacement du frame buffer | PSRAM (`fb_in_psram = true`) |
| Tampon de dessin LVGL | Simple ou double, alloué en SPIRAM (`MALLOC_CAP_SPIRAM`) |
| Mode de rendu LVGL | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### Rétroéclairage

| Paramètre | Valeur |
|-----------|-------|
| Commande | PWM (LEDC) |
| Niveau par défaut | `BACKLIGHT_DEFAULT_LEVEL_PCT` (défini dans `board_config.h`) |

### Contrôleur tactile

| Paramètre | Valeur |
|-----------|-------|
| Contrôleur | GT911 (capacitif) |
| Interface | I²C |
| Bus partagé | Oui — même bus I²C que l'extenseur CH422G |
| Intervalle de lecture | 10 ms (période du timer indev LVGL) |
| Mappage des coordonnées | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### Extenseur d'E/S (CH422G)

| Paramètre | Valeur |
|-----------|-------|
| Interface | I²C (partagé avec le GT911) |
| Rôle | Routage du CS de la carte SD (EXIO3) — aucun GPIO direct disponible |
| Sortie initiale | `0x2E & ~(1<<3)` = `0x26` — EXIO3 LOW, CS activé |
| Basculement du CS nécessaire | Non — SPI2_HOST ne sert que la carte SD |

### Carte SD

| Paramètre | Valeur |
|-----------|-------|
| Hôte SPI | SPI2_HOST |
| Signal CS | CH422G EXIO3 (actif à l'état bas, activé une seule fois à l'initialisation) |
| CLK / MOSI / MISO | GPIO direct (défini dans `board_config.h`) |

### Commandes physiques

Tous les GPIO des commandes physiques sont réglés sur `GPIO_NUM_NC`. Cette carte ne comporte aucun bouton, encodeur, interrupteur, buzzer ni potentiomètre physique. Le framework d'événements de contrôle est conservé afin que les couches UI supérieures (partagées entre toutes les cartes) se compilent et fonctionnent sans modification.

---

## 3. Architecture

### Relations de haut niveau entre les modules

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["Pilotes_Périphériques_Matériels"]
        D_ST["disp_st7262\n(pilote panneau RGB)"]
        D_BL["disp_backlight\n(rétroéclairage PWM)"]
        T_GT["touch_gt911\n(tactile I2C)"]
        B_I2C["bus_i2c\n(bus I2C partagé)"]
        IO_CH["io_ch422g\n(extenseur E/S I2C)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["pilote I2C"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["Plateforme_Coeur"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot (facultatif)"]
    end

    subgraph UI["Framework_IU"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|configure| D_ST
    BI -->|configure| D_BL
    BI -->|utilise| B_I2C
    BI -->|configure| IO_CH
    BI -->|configure| T_GT
    BI -->|enregistre le callback VSYNC| LCD
    BI -->|crée la minuterie de tick| TIMER
    BI -->|alloue les tampons depuis| SPIRAM
    BI -->|appelle| AM
    BI -->|journalise via| LOG
    BI -->|hook de snapshot dans flush| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|crée lv_display_t| LVGL
    BI -->|crée lv_indev_t| LVGL
    CT -->|enregistre les événements personnalisés| LVGL
    UIManager -->|acquiert le verrou, appelle lv_timer_handler| LVGL
    UIManager -->|appelle board_init| BI
```

### Flux de données interne du BSP

```mermaid
graph LR
    subgraph ISR["Contexte ISR (VSYNC)"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["Tâche LVGL - Cœur 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores["Sémaphores"]
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "Prend sem_gui_ready\nDonne sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "Donne sem_gui_ready" --> SEM_GUI
    FLUSH -- "Attend sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[Panneau RGB DMA]
    TICK -- "lv_tick_inc toutes les LVGL_TICK_PERIOD_MS" --> LVGL_CORE[Minuteur cœur LVGL]
    TOUCH -- "touch_gt911_read" --> GT911[Pilote GT911]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. Détail des composants

### 4.1 `board_init.c`

Le fichier source central d'initialisation. Il contient toutes les variables d'état internes et toutes les fonctions de rappel nécessaires pour piloter LVGL sur cette carte.

#### État au niveau du module

| Variable | Type | Rôle |
|----------|------|---------|
| `lvgl_api_lock` | `_lock_t` | Mutex protégeant les appels à l'API LVGL contre les accès concurrents |
| `lvgl_display` | `lv_display_t *` | Handle d'affichage LVGL |
| `lvgl_buf1` | `lv_color16_t *` | Tampon de dessin LVGL principal (SPIRAM) |
| `lvgl_buf2` | `lv_color16_t *` | Tampon de dessin secondaire (SPIRAM, mode double tampon uniquement) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Timer périodique pilotant `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Handle de périphérique d'entrée LVGL pour le GT911 |
| `disp_panel` | `esp_lcd_panel_handle_t` | Handle du panneau RGB ESP-LCD |
| `sem_vsync_end` | `SemaphoreHandle_t` | Sémaphore binaire : l'ISR VSYNC libère le pipeline de flush |
| `sem_gui_ready` | `SemaphoreHandle_t` | Sémaphore binaire : le flush signale sa disponibilité à l'ISR VSYNC |

#### Fonctions

| Fonction | Portée | Description |
|----------|-------|-------------|
| `board_init()` | Publique | Point d'entrée principal : initialise le gestionnaire d'activité, le rétroéclairage, le ST7262, le bus I²C, le CH422G, le GT911, LVGL et les événements de contrôle |
| `init_lvgl()` | Statique | Crée l'affichage LVGL, alloue les tampons de dessin en SPIRAM, enregistre le rappel de flush, démarre le timer de tick et crée l'`indev` tactile |
| `init_touch_controller()` | Statique | Initialise le bus I²C partagé, configure éventuellement le CH422G (CS SD), puis configure le GT911 |
| `lvgl_flush_cb()` | Statique | Rappel de flush LVGL : écriture optionnelle de l'instantané → échange de couleurs → synchronisation VSYNC → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | Statique (ISR) | ISR VSYNC du panneau RGB — se synchronise avec `lvgl_flush_cb` grâce à la paire de sémaphores |
| `touch_read_cb()` | Statique | Rappel de lecture `indev` LVGL — lit le GT911, mappe les coordonnées et gère la suppression des touches de réveil |
| `increase_lvgl_tick()` | Statique | Rappel `esp_timer` — appelle `lv_tick_inc(LVGL_TICK_PERIOD_MS)` |
| `bsp_accessFs()` | Publique (conditionnelle) | Réduit l'horloge de pixels à `DISPLAY_PATCH_FS_FREQ_HZ` avant les E/S flash/SD |
| `bsp_releaseFs()` | Publique (conditionnelle) | Rétablit l'horloge de pixels à `DISPLAY_PCLK_FREQ_HZ` après les E/S flash/SD |
| `get_lvgl_display()` | Publique | Renvoie le handle `lvgl_display` pour usage par `ESP3DXUi` |
| `get_lvgl_lock()` | Publique | Renvoie `&lvgl_api_lock` pour un accès LVGL sûr entre threads |
| `get_touch_indev()` | Publique | Renvoie le handle `touch_indev` |
| `board_get_name()` | Publique | Renvoie la chaîne de nom de la carte (`BOARD_NAME_STR`) |
| `board_get_version()` | Publique | Renvoie la chaîne de version de la carte (`BOARD_VERSION_STR`) |

### 4.2 `control_event.h`

Définit la structure `control_event_t` — la charge utile commune acheminée par le système d'événements LVGL pour tous les événements d'entrée matériels.

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

Comme tous les GPIO des commandes physiques sont `GPIO_NUM_NC` sur cette carte, les événements `control_event_t` correspondant à `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_ENCODER` et `CONTROL_FAMILY_POTENTIOMETER` ne sont générés que par des commandes virtuelles émulées dans la couche UI supérieure.

### 4.3 `control_types.c`

Déclare et enregistre trois codes d'événement LVGL personnalisés en plus de l'ensemble intégré. Ils se voient attribuer des identifiants réels par `lv_event_register_id()` dans `control_events_init()`, que `board_init()` appelle à la fin de sa séquence — après l'exécution de `lv_init()`.

| Événement | Rôle |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Interrupteur physique 4 positions déplacé vers une nouvelle position |
| `LV_EVENT_SWITCH_RELEASED` | Interrupteur physique 4 positions relâché |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valeur du potentiomètre analogique modifiée |

Les trois sont initialisés à la valeur sentinelle `LV_EVENT_ALL` et ne reçoivent des ID valides qu'après l'exécution de `control_events_init()`. Le code qui envoie ou reçoit ces événements ne doit pas être appelé avant la fin de `board_init()`.

### 4.4 En-têtes de configuration

Toutes les constantes matériel sont regroupées dans des en-têtes dédiés `*_def.h` afin que `board_init.c` reste exempt de nombres magiques.

| En-tête | Contenu |
|--------|---------|
| `board_config.h` | Toutes les affectations GPIO, fréquences d'horloge de pixels, résolution de l'affichage, broches I²C et fréquence, broches SD — la table de broches de référence unique pour cette carte |
| `tasks_def.h` | Tailles de pile des tâches FreeRTOS, affinités de cœur, priorités, `LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | `disp_st7262_config_t` complet câblé depuis `board_config.h`, y compris les paramètres de synchronisation RGB |
| `touch_gt911_def.h` | `touch_gt911_config_t` complet câblé depuis `board_config.h`, y compris les drapeaux d'échange/miroir des axes |
| `disp_backlight_def.h` | `backlight_config_t` câblé depuis `board_config.h`, minuterie/canal/fréquence/résolution PWM |

---

## 5. Flux d'initialisation

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as backlight
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← écran éteint pendant l'initialisation

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: poignée disp_panel

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 LOW : SD CS activé
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: enregistrement du callback disp_on_vsync_event
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb, période de 10 ms
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← écran allumé
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: IDs d'événements enregistrés
    BSP-->>App: ESP_OK
```

---

## 6. Sous-système d'affichage

### 6.1 Chaîne parallèle RGB

Le panneau ST7262 est piloté via l'interface parallèle RGB de l'ESP32-S3. Contrairement aux panneaux SPI où la transmission des pixels est entièrement contrôlée par logiciel, le moteur DMA RGB lit en continu les données de pixels depuis un framebuffer. La chaîne du BSP, de LVGL vers le panneau, est la suivante :

```mermaid
flowchart TD
    A["LVGL affiche une zone partielle\n(Cœur 1 - tâche LVGL)"]
    B["lvgl_flush_cb() est appelé\navec le rect de zone + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE?"}
    D["Écrit les pixels dans le fichier d'instantané\n(morceaux de 120 octets via fwrite)"]
    E{"DISPLAY_SWAP_COLOR_FLAG?"}
    F["lv_draw_sw_rgb565_swap()\néchange l'ordre des octets R/B en place"]
    G["xSemaphoreGive(sem_gui_ready)\nsignalise la disponibilité à l'ISR VSYNC"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\nbloque jusqu'au déclenchement de la VSYNC"]
    I["esp_lcd_panel_draw_bitmap()\nenvoie le tampon au DMA du panneau"]
    J["lv_display_flush_ready()\nprévient LVGL - rendu de la zone suivante"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- oui --> D --> E
    C -- non  --> E
    E -- oui --> F --> G
    E -- non  --> G
    G --> H
    K -.->|débloque à une limite VSYNC sûre| H
    H --> I --> J
```

### 6.2 Synchronisation VSYNC

Les panneaux RGB de l'ESP32-S3 diffusent les données de pixels depuis un seul framebuffer partagé. Si LVGL écrit de nouveaux pixels pendant qu'une ligne de balayage est en cours de sortie, des déchirements sont visibles. Le BSP évite ce phénomène grâce à une paire de sémaphores binaires :

| Sémaphore | Direction | Rôle |
|-----------|-----------|------|
| `sem_gui_ready` | flush → ISR | Indique que le tampon LVGL contient de nouvelles données prêtes pour le transfert DMA |
| `sem_vsync_end` | ISR → flush | Indique que la fenêtre de blanking VSYNC s'est ouverte — le transfert est sûr |

`lvgl_flush_cb` libère `sem_gui_ready`, puis se bloque sur `sem_vsync_end`. L'ISR VSYNC (`disp_on_vsync_event`) prend `sem_gui_ready` et libère `sem_vsync_end`, débloquant le flush exactement au niveau de la fenêtre de blanking. Ainsi, chaque transfert DMA démarre sur une limite de ligne de balayage.

> **Contrainte ISR :** `disp_on_vsync_event` s'exécute en contexte d'interruption. Il utilise `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR` et renvoie le drapeau `high_task_awoken` afin que FreeRTOS puisse réordonnancer l'exécution si une tâche de priorité supérieure a été débloquée.

### 6.3 Tampons de dessin LVGL

Les deux tampons de dessin sont alloués en SPIRAM (`MALLOC_CAP_SPIRAM`) afin de préserver la DRAM interne, limitée, pour les piles FreeRTOS et le tas d'objets LVGL.

| Drapeau de compilation | Nombre de tampons | Comportement |
|------------|-------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | Tampon unique — plus simple, utilisation plus faible de la PSRAM |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | Double tampon — LVGL peut rendre la zone suivante pendant que le DMA est actif |

Les deux tampons utilisent `LV_DISPLAY_RENDER_MODE_PARTIAL`. LVGL divise l'affichage en bandes horizontales et appelle `lvgl_flush_cb` une fois par bande.

### 6.4 Support de la capture

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `lvgl_flush_cb` écrit les données de pixels dans un fichier ouvert (`g_snapshot.file`) pour chaque bande rendue, constituant une capture RGB565 brute plein écran. La capture utilise des blocs de 120 octets afin de respecter les contraintes DMA et de pile de l'ESP32-S3. La capture est marquée comme terminée lorsque `captured_pixels >= expected_pixels`.

---

## 7. Sous-système tactile

### 7.1 Configuration du GT911

Le GT911 est initialisé via `touch_gt911_configure()` en utilisant la configuration spécifique à la carte contenue dans `touch_gt911_def.h`. La plage de coordonnées native du GT911 peut différer de celle du panneau 800 × 480 ; `touch_read_cb` normalise au moment de la lecture :

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

La période de la minuterie de lecture indev de LVGL est réglée sur **10 ms** pour un suivi tactile réactif.

### 7.2 Callback tactile et Activity Manager

```mermaid
flowchart TD
    T1["Le timer indev LVGL se déclenche (10 ms)"]
    T2["touch_read_cb() est appelé"]
    T3["touch_gt911_read() → touch_data"]
    T4{"est pressé ?"}
    T5{"première pression (last_pressed_state == false) ?"}
    T6["activity_process_event()"]
    T7{"L'écran était inactif ?\n(retourne false s'il se réveille)"}
    T8["Marque touch_consumed_for_wakeup = true\nEnvoie RELEASED à LVGL\n(la touche de réveil est supprimée)"]
    T9["Mémorise x/y mappés\nEnvoie PRESSED à LVGL"]
    T10{"touch_consumed_for_wakeup ?"}
    T11["Envoie RELEASED (glissement ignoré\npendant le cycle de réveil)"]
    T12["Met à jour x/y, envoie PRESSED\n(glissement en cours)"]
    T13["Relâchement : activity_process_event()\nEnvoie RELEASED à LVGL"]
    T14["Relâchement : fin du cycle de réveil\nRéinitialise touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- non --> T13 & T14
    T4 -- oui --> T5
    T5 -- oui (nouvelle pression) --> T6
    T5 -- non (maintenu) --> T10
    T6 --> T7
    T7 -- oui (réveil de l'écran) --> T8
    T7 -- non (écran actif) --> T9
    T10 -- oui --> T11
    T10 -- non --> T12
```

**Isolation du réveil :** Le premier toucher après une période d'inactivité réveille l'écran mais n'est pas transmis aux widgets LVGL. Le drapeau `touch_consumed_for_wakeup` empêche le geste ayant réveillé l'écran de déclencher accidentellement un bouton ou un élément de menu. Les événements tactiles suivants au sein du même cycle appui-relâchement sont également supprimés jusqu'au lever du doigt.

---

## 8. Intégration de la carte SD et de l'extenseur d'E/S

Le chip-select de la carte SD (`SD_CS`) n'est relié à aucune GPIO directe de l'ESP32-S3 sur cette carte ; il est câblé sur **EXIO3** de l'extenseur d'E/S CH422G en I²C. L'extenseur est initialisé dans `init_touch_controller()` lorsque `ESP3D_SD_CARD_FEATURE` est activé, en partageant le bus I²C qui vient d'être ouvert pour le GT911.

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as Carte SD (SPI)

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK  ← le bus partagé est prêt

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW  →  SD CS activé (carte sélectionnée)
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: La carte SD est sélectionnée en permanence via EXIO3
    Note over SD: SPI2_HOST n'a aucun autre périphérique - le CS n'a jamais besoin de basculer
```

### Table de sortie du CH422G

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **Important :** Cette constante doit être identique entre `board_init.c` et le `main.c` de l'application d'usine. Toute divergence laissera la carte SD désélectionnée et les montages SD échoueront.

---

## 9. Correctif de l'horloge de pixels lors des accès au système de fichiers

Sur les cartes équipées d'affichages parallèles RGB, le DMA SPI SD/flash simultané au signal d'horloge de pixels RGB peut provoquer des interférences électriques qui corrompent le framebuffer RGB ou produisent des erreurs SPI. Le BSP met en œuvre un bridage de l'horloge de pixels commandé par `ESP3D_PATCH_FS_ACCESS_RELEASE`.

```mermaid
sequenceDiagram
    participant FS  as Couche système de fichiers\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← le panneau se resynchronise à une horloge plus basse
    BSP-->>FS: ESP_OK

    FS->>FS: Lecture ou écriture SD / flash

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← le panneau se resynchronise à l'horloge normale
    BSP-->>FS: ESP_OK
```

Les deux fonctions se protègent contre un pointeur de panneau `NULL` — elles renvoient `ESP_OK` immédiatement si l'affichage n'a pas été initialisé, afin que la couche système de fichiers puisse les appeler sans condition.

> Voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour l'architecture du pilote RGB sous-jacent et une explication complète de la justification du correctif d'horloge FS.

---

## 10. Événements de contrôle personnalisés

`control_types.c` enregistre trois codes d'événement LVGL personnalisés au niveau de la carte. Ils permettent à l'application supérieure de diffuser des événements d'entrée matériel via l'API LVGL standard `lv_event_send()` / `lv_obj_add_event_cb()`, y compris pour des types d'entrée qui n'ont aucun équivalent intégré à LVGL.

| Variable globale | Rôle |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Diffusé lorsqu'un interrupteur 4 positions passe à une nouvelle position |
| `LV_EVENT_SWITCH_RELEASED` | Diffusé lorsque l'interrupteur est relâché |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Diffusé lorsqu'une valeur de potentiomètre analogique change |

Les trois sont initialisés à `LV_EVENT_ALL` (sentinelle invalide) au niveau du fichier et reçoivent des ID valides de `lv_event_register_id()` lorsque `control_events_init()` est appelée. Cette fonction est appelée en fin de `board_init()`, après l'exécution de `lv_init()` dans `init_lvgl()`.

Comme cette carte ne possède aucun interrupteur physique, aucun encodeur ni aucun potentiomètre, ces événements sont définis pour la compatibilité d'API avec le code de couche supérieure partagé et ne seront générés par aucune interruption matérielle.

---

## 11. API publique

Tous les symboles ci-dessous sont déclarés dans `board_init.h`.

### `board_init()`

```c
esp_err_t board_init(void);
```

Initialisation de la carte de premier niveau. Orchestre l'ensemble de l'amorçage matériel dans l'ordre des dépendances. Doit être appelée une seule fois avant toute utilisation d'une API LVGL ou matérielle.

Renvoie `ESP_OK` en cas de succès, ou le code d'erreur du premier sous-système en échec.

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

Réduit la fréquence de l'horloge de pixels RGB à `DISPLAY_PATCH_FS_FREQ_HZ` et attend `DISPLAY_PATCH_FS_DELAY_MS` avant une opération de système de fichiers. Appelée par `ESP3DFlash::accessFS()` et `ESP3DSd::accessFS()`.

Compilée uniquement lorsque `ESP3D_PATCH_FS_ACCESS_RELEASE` est activé. Renvoie `ESP_OK` immédiatement si `disp_panel` vaut `NULL`.

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

Restaure l'horloge de pixels RGB à `DISPLAY_PCLK_FREQ_HZ` une fois l'opération de système de fichiers terminée. Doit être associée à chaque appel de `bsp_accessFs()`.

Compilée uniquement lorsque `ESP3D_PATCH_FS_ACCESS_RELEASE` est activé.

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

Renvoie le handle d'affichage LVGL créé lors de `board_init()`. Utilisé par `tft_ui_task` dans [UI Framework](UI_Framework_and_Screens.md). Renvoie `NULL` lorsque `ESP3D_DISPLAY_FEATURE` est désactivé.

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

Renvoie un pointeur vers le mutex de l'API LVGL. La tâche UI acquiert ce verrou autour de tous les appels d'API `lv_*` afin de se protéger des accès concurrents provenant d'autres tâches. Renvoie `NULL` lorsque `ESP3D_DISPLAY_FEATURE` est désactivé.

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

Renvoie le handle du périphérique d'entrée tactile LVGL. Compilée uniquement lorsque `ESP3D_TOUCH_FEATURE` est activé.

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

Renvoient les chaînes d'identification de la carte définies dans `board_config.h`. Utilisées dans la sortie des journaux et les écrans d'informations système.

---

### `control_events_init()`

```c
void control_events_init(void);
```

Enregistre les trois ID d'événements LVGL personnalisés. Appelée automatiquement par `board_init()` — ne pas appeler directement.

---

## 12. Drapeaux de fonctionnalités de compilation

| Drapeau | Effet lorsqu'il est activé |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | Active l'ensemble de la chaîne affichage + LVGL |
| `ESP3D_TOUCH_FEATURE` | Active l'initialisation du GT911, l'enregistrement `lv_indev` et `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Active le contrôle PWM du rétroéclairage via `disp_backlight` |
| `ESP3D_SD_CARD_FEATURE` | Active l'initialisation du CH422G et l'activation de la CS SD (EXIO3 à l'état bas) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Active la réduction de la fréquence de l'horloge de pixels pendant les E/S du système de fichiers |
| `ESP3D_SNAPSHOT_FEATURE` | Active la capture des pixels pendant le flush vers un fichier SD |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloue un second tampon de dessin dans la SPIRAM pour LVGL |
| `DISPLAY_SWAP_COLOR_FLAG` | Ajoute une passe d'inversion d'octets RGB565 dans `lvgl_flush_cb` |

---

## 13. Modules voisins et références

### Autres sous-modules BSP de cette carte

| Sous-module | Documentation | Rôle |
|------------|--------------|---------|
| Factory App | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | Partition de récupération : flashage OTA, mise à jour des ressources UI, menu navigable au tactile |
| Scripts de build | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | Matrice des variantes, automatisation de la compilation, génération des ressources |

### Modules BSP associés (même chaîne RGB)

| Carte | Affichage | Dalle | CH422G | Patch FS | Doc |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **Oui** | Oui | *(ce document)* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | Oui | Oui | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | Oui | Oui | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | Oui | Oui | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | Non | Oui | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **Différence clé avec `esp32s3_8048s043c/050c/070c` :** Ces cartes acheminent la CS SD via une GPIO directe. Cette carte l'achemine via l'EXIO3 du CH422G, ce qui impose d'initialiser l'extenseur I²C avant tout accès à la SD et de maintenir la CS activée pendant toute la durée de vie de l'application.

### Consommateurs amont

| Consommateur | Utilise depuis ce BSP |
|----------|-------------------|
| [UI Framework](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` |
| [Storage Layer](Storage_and_Configuration.md) — `ESP3DFlash`, `ESP3DSd` | `bsp_accessFs()`, `bsp_releaseFs()` |
| [Core Platform](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`, `board_get_name()`, `board_get_version()` |

### Références croisées

- **Pilotes matériels** consommés par ce BSP : [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **Architecture des pilotes d'affichage** (RGB parallèle, orientation, justification du patch FS) : [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Contraintes LVGL et modèle de tâche UI** : [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Contraintes de mémoire** (utilisation de la SPIRAM, budget DRAM) : [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14 : `lv_conf.h` pour LVGL 9.6

`components/bsp/lv_conf.h` a été regénéré à partir du modèle LVGL 9.6.0 (`Configuration file for v9.6.0`), et les fichiers sdkconfig définissent `CONFIG_LV_CONF_SKIP=n` afin que ce fichier soit réellement utilisé (voir [Board_Support_Packages.md](Board_Support_Packages.md)). Les valeurs du projet sont conservées (`LV_MEM_SIZE` 48 KB, positions des moniteurs), `LV_USE_COLOR_FILTER` vaut 0 (les filtres de couleur ne sont pas utilisés : le retour visuel lors de l'appui est un style local plus sombre, voir [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` n'est plus défini dans le fichier : LVGL prend `CONFIG_LV_COLOR_DEPTH`, ou 16 par défaut.
