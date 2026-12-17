---
title: "Initialisation de la carte BSP"
---

# Initialisation de la carte BSP

## Aperçu

Le module **BSP Board Initialization** est le point d'entrée de l'abstraction matérielle pour toutes les cartes prises en charge dans le firmware du boîtier de commande ESP3D. Chaque carte fournit son propre `board_init.c` qui implémente une interface C commune (`board_init.h`) appelée une seule fois au démarrage par l'application via `ESP3DX::begin()`.

Le module est chargé de :
- Alimenter et configurer le panneau d'affichage (SPI / I80 / RGB parallèle)
- Mettre en place les tampons de dessin LVGL, le pipeline de vidage et la minuterie de tick
- Enregistrer auprès de LVGL les périphériques d'entrée tactiles, boutons, encodeurs, commutateurs et potentiomètres
- Initialiser le gestionnaire d'activité (arbitrage réveil/mise en veille de l'écran)
- Déléguer à `control_events_init()` l'enregistrement des événements LVGL personnalisés propres à la carte

Les cartes qui n'ont pas d'écran (par ex. `fysetc_wifi_pro`) implémentent un stub minimal qui satisfait néanmoins l'interface.

---

## Cartes prises en charge

| ID de la carte | Écran | Bus | CI tactile | Entrées supplémentaires |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | RGB parallèle | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | Extenseur E/S TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *(aucun)* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | Boutons, encodeur, commutateur 4 positions, potentiomètre, buzzer |

---

## Aperçu de l'architecture

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["Configuration du panneau d'affichage\n(SPI / I80 / RGB)"]
    TC["init_touch_controller()"]
    LVGL["init_lvgl()"]
    CE["control_events_init()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)"]

    APP --> BI
    BI --> AM
    BI --> BL
    BI --> DISP
    BI --> TC
    BI --> LVGL
    LVGL --> CE
    BI --> BL_ON

    subgraph "init_lvgl()"
        LVI["lv_init()"]
        LVD["lv_display_create()"]
        LVB["Allocation du ou des tampons de dessin\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## Séquence d'initialisation

```mermaid
sequenceDiagram
    participant App as Application
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as Display Panel
    participant Touch as Touch IC
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: configure (SPI/I80/RGB)
    Panel-->>BI: ESP_OK + panel handle
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(draw buf)
    LVGL->>LVGL: register flush_cb / tick timer
    LVGL->>LVGL: lv_indev_create() per device
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## Variantes du pipeline de vidage de l'affichage

Le `lvgl_flush_cb()` de chaque carte transmet une région de pixels rendue au panneau au moyen d'une des trois stratégies de synchronisation, déterminée par le type de bus d'affichage :

```mermaid
graph LR
    LVGL["Moteur de rendu LVGL"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(ISR on_color_trans_done)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(ISR fin de bus I80)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB parallèle (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(ISR VSYNC)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## Diagramme d'interaction des composants

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"configure"| DISP_DRV["Pilotes d'affichage\n(SPI / I80 / RGB)"]
    BSP -->|"configure"| TOUCH_DRV["Contrôleurs tactiles\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"configure"| PHY_IN["Entrées physiques\n(boutons / encodeur / interrupteur / potentiomètre)"]
    BSP -->|"fournit"| LVGL_INT["Intégration LVGL\n(enregistrement affichage + indev)"]
    BSP -->|"initialise"| ACT_MGR["Gestionnaire d'activité\n(arbitrage veille/réveil)"]
    BSP -->|"délègue"| CE["Événements de contrôle\n(événements LVGL propres à la carte)"]
    BSP -->|"utilise"| BUS_DRV["Pilotes de bus\n(I2C / SPI)"]
    BSP -->|"utilise"| IO_EXP["Expanders d'E/S\n(TCA9554 sur hmi43v3)"]
    BSP -->|"utilise (PiBot)"| BUZZ["Buzzer"]

    LVGL_INT -->|"fonctionne sur"| LVGL_CORE["LVGL (Cœur 1)"]
    DISP_DRV -->|"poignée du panneau →"| LVGL_INT
    TOUCH_DRV -->|"données tactiles →"| LVGL_INT
    PHY_IN -->|"événements d'entrée →"| LVGL_INT
```

---

## Documentation des sous-modules

Le module `bsp_board_initialization` est documenté plus en détail dans quatre fichiers de sous-modules. Chaque fichier est autonome et se concentre sur un domaine fonctionnel partagé (ou spécialisé) selon les variantes de carte.

| Fichier de sous-module | Périmètre | Cartes couvertes |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`, `increase_lvgl_tick()`, allocation des tampons de dessin (DMA vs SPIRAM), enregistrement display/indev de LVGL, fonctions d'accès (`get_lvgl_display`, `get_lvgl_lock`, `get_touch_indev`) | Toutes les cartes avec écran |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | `lvgl_flush_cb()` par type de bus, `notify_lvgl_flush_ready` (SPI), `i80_flush_ready_cb` (I80), `disp_on_vsync_event` + synchronisation par double sémaphore (RGB), correctif d'horloge de pixels `bsp_accessFs` / `bsp_releaseFs` | Toutes les cartes avec écran |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`, machine à états de réveil `touch_read_cb()` (détection de transition, indicateur de consommation pour le réveil), mappage des coordonnées natives GT911 vers le panneau | Toutes les cartes tactiles |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()` (3 boutons, réveil par bouton, `LV_EVENT_PRESSED/RELEASED`), `encoder_read_cb()` (vitesse adaptative, normalisation des pas de ±1), `switch_read_cb()` (4 positions, garde d'état invalide), `potentiometer_read_cb()` (mappage ADC→0–100, seuil adaptatif, délai d'inactivité) | `pibot_pendant_v1_0` uniquement |

---

## Carte sans écran — fysetc_wifi_pro

La carte `fysetc_wifi_pro` n'a pas d'écran, pas de panneau tactile et pas de commandes matérielles. Son `board_init()` est un stub minimal :

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

Cette carte agit uniquement comme passerelle réseau et SD ; toute l'interface s'exécute via la WebUI servie par la couche [Réseau, services web et découverte](Network_and_Web_Services.md).

---

## Relations avec les autres modules

| Module lié | Relation |
|---|---|
| [Événements de contrôle BSP](bsp_control_events.md) | `control_events_init()` est appelé à la fin de `board_init()` pour enregistrer les événements LVGL personnalisés propres à la carte et les liaisons de groupes de périphériques d'entrée |
| [Pilotes d'affichage — SPI](display_drivers_spi.md) | `board_init` appelle `ili9341_spi_configure()` / `st7796_spi_configure()` pour obtenir les poignées du panneau et les poignées E/S utilisées dans `init_lvgl()` |
| [Pilotes d'affichage — I80](display_drivers_i80.md) | `board_init` appelle `disp_rm68120_configure()` / `disp_st7796_i80_configure()` et transmet l'ISR `i80_flush_ready_cb` |
| [Pilotes d'affichage — RGB](display_drivers_rgb.md) | `board_init` appelle `disp_ek9716_configure()` et enregistre `disp_on_vsync_event` via `esp_lcd_rgb_panel_register_event_callbacks()` |
| [Contrôleurs tactiles](touch_controllers.md) | `init_touch_controller()` délègue à `touch_gt911_configure()`, `touch_ft5x06_configure()` ou `touch_ft6336u_configure()` |
| [Extenseurs E/S](io_expanders.md) | `esp32s3_hmi43v3` appelle `io_tca9554_configure()` avant l'initialisation de l'affichage ou du tactile pour autoriser l'accès au bus I2C partagé |
| [Pilotes de bus](bus_drivers.md) | Tous les pilotes tactiles partagent un bus I2C initialisé par `bus_i2c_init()` dans `init_touch_controller()` |
| [Entrées physiques](physical_inputs.md) | Le boîtier de commande PiBot configure `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` dans `board_init()` |
| [Buzzer](buzzer.md) | Le boîtier de commande PiBot appelle `buzzer_configure()` dans `board_init()` |
| [Framework UI — display_core](ui_core.md) | La tâche LVGL (`tft_ui_task`) récupère la poignée d'affichage et le verrou renvoyés par `get_lvgl_display()` / `get_lvgl_lock()` |
| [Plateforme centrale — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` est le premier appel de chaque `board_init()` ; `activity_process_event()` est utilisé dans chaque callback de lecture d'entrée |

---

## Principaux drapeaux de fonctionnalités de compilation

| Drapeau | Effet |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Protège toute l'initialisation de l'affichage et de LVGL ; sans lui, `board_init()` n'appelle que `activity_manager_init()` |
| `ESP3D_TOUCH_FEATURE` | Active `init_touch_controller()` et enregistre `touch_indev` dans LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Active `backlight_configure()` et le passage à 0 / au niveau par défaut qui encadrent l'initialisation de l'affichage |
| `ESP3D_SNAPSHOT_FEATURE` | Active la capture de pixels dans un fichier depuis `lvgl_flush_cb` (capture d'écran vers la SD) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Active `bsp_accessFs()` / `bsp_releaseFs()` pour limiter l'horloge de pixels RGB pendant l'accès à la SD |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Active `button_read_cb()` et `button_indev` (PiBot uniquement) |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Active `encoder_read_cb()` et `encoder_indev` (PiBot uniquement) |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Active `switch_read_cb()` et `switch_indev` (PiBot uniquement) |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Active `potentiometer_read_cb()` et `potentiometer_indev` (PiBot uniquement) |
| `ESP3D_BUZZER_FEATURE` | Active `buzzer_configure()` (PiBot uniquement) |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloue un second tampon de dessin pour réduire le tearing sur les cartes SPI/I80 |
