---
title: "BSP — Board Support Package"
---

# BSP — Board Support Package

## Aperçu

Le BSP (Board Support Package) est la **couche d'abstraction matérielle** du firmware du boîtier de commande Pibot CNC. Il fait le lien entre la couche applicative (interface LVGL, écrans CNC) et le matériel physique de chaque variante de carte prise en charge. Chaque cible de carte dispose de son propre composant BSP qui implémente un contrat d'initialisation unique et uniforme (`board_init()`), rendant le reste du firmware indépendant de la carte.

Le BSP prend en charge :
- Initialisation du contrôleur d'affichage et intégration à LVGL (callback de flush, minuterie de tick, échange d'octets des couleurs)
- Initialisation du contrôleur tactile et connexion à l'appareil d'entrée LVGL
- Commandes physiques : encodeur rotatif, boutons-poussoirs, interrupteur à 4 positions, potentiomètre
- Contrôle du rétroéclairage (PWM)
- Pilote de buzzer et séquenceur de tonalités
- Puces d'extendeurs d'E/S (extendeurs GPIO connectés en I²C)
- Bus de communication (I²C, SPI logiciel) partagés entre plusieurs périphériques
- Pile hôte série USB OTG (adaptateurs Virtual COM Port)
- Lecture de capteurs analogiques (ADC)
- Identifiants d'événements LVGL personnalisés pour les commandes matérielles
- Capture d'instantané d'écran (vidage des pixels dans un fichier pendant le flush LVGL)
- Intégration au gestionnaire d'activité (réveil de l'affichage au premier toucher/entrée)

---

## Cartes prises en charge

| Carte | MCU | Écran | Interface | Circuit tactile | Entrées supplémentaires |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SPI logiciel) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (SPI partagé) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | Extenseur CH422G (SD-CS) |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | Sans écran (WiFi+SD uniquement) |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SPI logiciel) | Encodeur, boutons, interrupteur, potentiomètre, buzzer |

---

## Aperçu de l'architecture

```mermaid
graph TD
    APP["Couche applicative\n(IHMs LVGL / Écrans CNC)"]

    subgraph BSP["BSP - Package de support de carte"]
        BI["board_init()"]
        LVGL_INT["Intégration LVGL\n(flush_cb / tick / indev)"]
        CE["Événements de contrôle\n(IDs d’événements LVGL personnalisés)"]
        AM["Gestionnaire d’activités\n(réveil de l’affichage)"]

        subgraph DISP["Pilotes d’affichage"]
            SPI_D["SPI : ILI9341 / ST7796"]
            I80_D["I80 : RM68120 / ST7796-i80"]
            RGB_D["RGB : ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["Contrôleurs tactiles"]
            T1["GT911 (I²C)"]
            T2["FT5x06 / FT6336U (I²C)"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["Entrées physiques (pibot)"]
            ENC["Encodeur rotatif (PCNT)"]
            BTN["Boutons (GPIO)"]
            SW["Commutateur 4 positions"]
            POT["Potentiomètre (ADC)"]
        end

        subgraph BUS["Bus"]
            I2C["Bus I²C"]
            SWSPI["Bus SPI logiciel"]
        end

        subgraph IO["Extensions d’E/S"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["Buzzer / Séquenceur de tonalités"]
        USB_S["Hôte série USB\n(CH9102 / PL2303 / STM32)"]
        SENSOR["Capteur analogique (ADC)"]
        SNAP["Capture instantanée (relevé de pixels)"]
        BL["Rétroéclairage (PWM)"]
    end

    APP -- "get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()" --> BSP
    BI --> BL
    BI --> DISP
    BI --> TOUCH
    BI --> PHY
    BI --> LVGL_INT
    BI --> CE
    BI --> AM
    TOUCH --> BUS
    IO --> BUS
    LVGL_INT --> SNAP
```

---

## Séquence d'initialisation

Chaque `board_init()` suit cette séquence ordonnée, avec des étapes facultatives protégées par des drapeaux de fonctionnalités CMake :

```mermaid
sequenceDiagram
    participant APP as Application
    participant BI as board_init()
    participant BL as Rétroéclairage
    participant DISP as Pilote d'affichage
    participant TOUCH as Contrôleur tactile
    participant PHY as Entrées physiques
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: pibot_pendant_v1_0 uniquement
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: enregistrer flush_cb / minuterie tick / indev
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(% par défaut)
    BI-->>APP: ESP_OK
```

---

## Architecture de l'interface d'affichage

Trois types de bus d'affichage distincts sont utilisés, chacun avec une stratégie de flush LVGL différente :

### Affichages SPI (cartes ESP32)

Cartes : `dlc32_max_lcd`, `esp32_2432s028r`, `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

Le transfert SPI est **asynchrone via DMA**. `notify_lvgl_flush_ready` est enregistré comme callback `on_color_trans_done` de l'IO du panneau et est déclenché depuis l'interruption SPI pour signaler à LVGL que le frame buffer est libre.

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as panneau esp_lcd (SPI)

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: capture facultative d'un instantané
    flush_cb-->>flush_cb: inversion facultative des octets RGB565
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: Transfert DMA (asynchrone)
    LCD_PANEL-->>flush_cb: ISR on_color_trans_done
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Affichages Intel 8080 (I80) (ESP32-S3)

Cartes : `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796-i80)

Utilise le pilote de bus parallèle I80 d'ESP-IDF. Un `i80_flush_ready_cb` dédié est enregistré à la place du callback de fin de transfert SPI. Le flush se termine de manière synchrone avant que LVGL ne soit notifié. Voir [display_drivers_i80.md](display_drivers_i80.md) pour l'API spécifique au panneau.

### Affichages parallèles RGB (ESP32-S3)

Cartes : `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`

Les panneaux RGB diffusent en continu depuis un frame buffer partagé. Le déchirement est empêché en synchronisant le flush LVGL avec le signal VSYNC du panneau à l'aide de deux sémaphores binaires :

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event (ISR)
    participant RGB as Panneau RGB DMA

    LVGL->>flush_cb: rendu terminé → appel de flush_cb
    flush_cb-->>flush_cb: instantané / inversion d'octets
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: l'impulsion VSYNC du panneau se déclenche
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) débloque
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **Conflit RGB + carte SD (`ESP3D_PATCH_FS_ACCESS_RELEASE`) :** Sur les cartes où les broches de données SPI chevauchent le chemin de l'horloge de pixels RGB, accéder à la carte SD alors que le panneau RGB fonctionne à pleine vitesse provoque des parasites ou une corruption de données. Le BSP expose `bsp_accessFs()` et `bsp_releaseFs()` pour abaisser temporairement la fréquence de l'horloge de pixels (`DISPLAY_PATCH_FS_FREQ_HZ`) pendant les opérations SD. Voir [display_drivers_rgb.md](display_drivers_rgb.md).

---

## Mécanisme de réveil tactile

Toutes les implémentations `touch_read_cb` partagent le même protocole de réveil du gestionnaire d'activité : **le premier événement d'appui survenu après une période d'inactivité de l'affichage est consommé silencieusement** — il réveille l'écran mais n'est pas transmis à LVGL, ce qui évite les actions accidentelles dans l'interface au réveil.

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n(l'écran était inactif)
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n(il était en veille)
    FirstPress --> NormalPress: activity_process_event() == true\n(déjà actif)
    WakeUpConsumed --> Released: doigt levé\n(événement supprimé pour LVGL)
    NormalPress --> Released: doigt levé\n(événement transmis à LVGL)
    Released --> NormalPress: touch_data.is_pressed\n(écran déjà actif)
```

---

## Fonctionnalité d'instantané d'écran

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `lvgl_flush_cb` intercepte le buffer de pixels à chaque flush et l'écrit dans un fichier par blocs de 120 octets. La structure `snapshot_state_t` coordonne l'accès entre la tâche LVGL (écriture) et toute tâche qui initie un instantané :

```c
typedef struct {
    FILE*             file;              // Open output file
    volatile bool     error;            // Write error flag
    uint32_t          expected_pixels;  // Full-frame pixel count
    volatile uint32_t captured_pixels;  // Pixels flushed so far
    SemaphoreHandle_t mutex;            // Guards concurrent flush access
    volatile bool     initialized;      // Snapshot system ready
    volatile bool     ongoing;          // Capture in progress
} snapshot_state_t;
```

L'instantané est considéré comme terminé lorsque `captured_pixels >= expected_pixels`.

---

## Documentation des sous-modules

| Sous-module | Description | Fichier |
|---|---|---|
| **Initialisation de la carte** | `board_init()` propre à chaque carte, allocation du buffer LVGL, stratégies de flush | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **Événements de commande** | Enregistrement de codes d'événement LVGL personnalisés pour les interrupteurs et les potentiomètres | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **Pilotes d'affichage SPI** | Pilotes de panneaux SPI ILI9341 et ST7796 + contrôleur de rétroéclairage PWM | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Pilotes d'affichage Intel 8080** | Pilotes de panneaux bus parallèle RM68120 et ST7796-i80 | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **Pilotes d'affichage RGB** | Configuration des panneaux parallèles RGB ILI9485, ST7262, EK9716 | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **Contrôleurs tactiles** | Pilotes des circuits tactiles GT911, FT5x06, FT6336U, XPT2046 | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **Extendeurs d'E/S** | Extendeurs GPIO I²C CH422G et TCA9554 | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **Pilotes de bus** | Pilotes du bus I²C partagé et du bus SPI logiciel (bit-bang) | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **Entrées physiques** | Encodeur rotatif (PCNT), boutons-poussoirs, interrupteur à 4 positions, potentiomètre | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Hôte série USB** | Pile hôte USB OTG et implémentations VCP CH9102 / PL2303 / STM32 | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **Buzzer** | Pilote de buzzer PWM et tâche FreeRTOS de séquenceur de tonalités | [bsp_buzzer.md](bsp_buzzer.md) |
| **Capteur analogique** | Pilote de capteur analogique basé sur l'ADC | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## Relation avec les autres modules

- **[Framework UI](ui_core.md)** (`ESP3DXUi` / `tft_ui_task`) : appelle `get_lvgl_display()`, `get_lvgl_lock()` et `get_touch_indev()` une fois `board_init()` terminé pour piloter la boucle d'événements LVGL sur le Core 1.
- **[Plateforme centrale](esp3d_core.md)** (`esp3d_lvgl.cpp`) : utilise `lv_timer_pause_all()` / `lv_timer_resume_all()` et intègre le hook de désinitialisation du snapshot.
- **[Système de fichiers](filesystem.md)** (`ESP3DFlash`, `ESP3DSd`) : appelle `bsp_accessFs()` / `bsp_releaseFs()` sur les cartes sujettes à une contention d'horloge pixel / bus SPI (écran RGB + carte SD).
- **[Module sonore](buzzer.md)** (`main/modules/buzzer/esp3d_sound.h`) : le `ESP3DSound` de niveau application (`esp3d_sound`) pilote le driver buzzer du BSP dans `hardware/common/drivers/buzzer/` par l'intermédiaire de son backend de tonalités.
- **[Activity Manager](esp3d_core.md)** : initialisé par `board_init()` et consulté à chaque événement tactile ou d'entrée physique pour gérer l'état veille/réveil de l'écran.
