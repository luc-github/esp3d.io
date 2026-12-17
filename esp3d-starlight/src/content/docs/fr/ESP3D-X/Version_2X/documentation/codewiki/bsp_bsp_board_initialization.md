---
title: "Module d'initialisation de la carte BSP"
---

# Module d'initialisation de la carte BSP

## Aperçu

Le module `bsp_bsp_board_initialization` est la **couche d'initialisation matérielle propre à chaque carte** pour le deuxième niveau de cartes prises en charge dans le firmware du boîtier de commande ESP32/ESP32-S3. Chaque variante de carte de ce module fournit une implémentation concrète de `board_init.c` qui amorce sa combinaison spécifique de contrôleur d'affichage, de contrôleur tactile, d'entrées physiques et du framework LVGL dans le bon ordre.

Ce module est un enfant du module plus large [`bsp`](bsp.md) et constitue le point d'intégration de plus bas niveau entre les pilotes matériels bruts et le système d'interface basé sur LVGL. Il gère la **minuterie de tick LVGL**, la **chaîne de vidage de l'affichage**, l'**enregistrement des périphériques d'entrée** et le **patch PCLK optionnel d'accès au système de fichiers** pour les cartes à panneau RGB.

---

## Cartes couvertes

| Carte | SoC | Écran | Bus | Tactile | Entrées supplémentaires |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | Parallèle RGB | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 (i80) | FT5x06 | Extenseur d'E/S TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 (i80) | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | WiFi+SD sans écran |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | Boutons, Encodeur, Interrupteur 4 positions, Potentiomètre, Buzzer |

---

## Architecture

### Position du module dans la hiérarchie BSP

```mermaid
graph TD
    HAL["Couche_Abstraction_Matérielle"]
    BSP["bsp (module parent)"]
    THIS["bsp_bsp_board_initialization\n(ce module)"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### Intégration dans le firmware

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["Plateforme principale\nESP3DX::begin()"]
    BOARD["board_init()\n(ce module)"]
    LVGL["Framework LVGL\ntft_ui_task - Cœur 1"]
    UI["Framework UI\nUIManager / Écrans"]
    HW["Pilotes matériels\nécran / tactile / entrées"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` est appelé tôt dans la séquence de démarrage du système. Il doit être terminé avant que `tft_ui_task` ne commence à exécuter LVGL sur le Core 1. Tous les appels LVGL après ce point doivent être protégés par le mutex `lvgl_api_lock` renvoyé par `get_lvgl_lock()`.

---

## Relations entre les composants par carte

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - panneau RGB"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - ISR VSYNC"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|sémaphore VSYNC| B1_FLUSH
        B1_FS -.->|bridage PCLK| B1_EK
    end

    subgraph spi_bzm ["esp32s3_bzm_tft35_gt911 - panneau SPI"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - ISR DMA"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA terminée| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - panneau i80 + expandeur d'E/S"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - ISR i80"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|transfert terminé| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + entrées physiques complètes"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - ISR DMA"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA terminée| P_LVGL
    end
```

---

## Flux d'initialisation

### `board_init()` — Séquence commune

```mermaid
flowchart TD
    START(["board_init() appelé"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\nsi ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\nhmi43v3 uniquement"]
    DISP["Configuration du pilote d'affichage\nspécifique à la carte"]
    TOUCH_INIT["init_touch_controller()\nsi ESP3D_TOUCH_FEATURE"]
    PHYS["Initialisation des entrées physiques\npibot uniquement : boutons / encodeur / interrupteur / potentiomètre / buzzer"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\nsi ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> Les étapes avec un fond beige sont conditionnelles selon les drapeaux de fonctionnalités au moment de la compilation (`ESP3D_BRIGHTNESS_CONTROL_FEATURE`, `ESP3D_TOUCH_FEATURE`, `ESP3D_HARDWARE_BUTTONS_FEATURE`, etc.). `fysetc_wifi_pro` ignore toutes les étapes d'affichage et d'entrée — son `board_init()` journalise l'état sans écran et retourne immédiatement.

### `init_lvgl()` — Séquence interne

```mermaid
flowchart TD
    START2(["init_lvgl() appelé"])
    LVINIT["lv_init()"]
    GET_HANDLE["Obtenir le handle panneau/IO\ndepuis le pilote d'affichage (getter spécifique à la carte)"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nSPIRAM pour RGB - DMA pour SPI et i80"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\nincrease_lvgl_tick à chaque LVGL_TICK_PERIOD_MS"]
    REG_CB["Enregistrer le callback de fin de pilote\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event (spécifique à la carte)"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - si ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["Enregistrer des indevs supplémentaires\nbouton / encodeur / interrupteur / potentiomètre\npibot_pendant_v1_0 uniquement"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## Chaîne de vidage de l'affichage par type de bus

Chaque type de bus utilise un mécanisme différent pour signaler à LVGL que les données de trame ont été consommées par le matériel.

### SPI — ILI9341 (pibot) et ST7796-SPI (bzm_tft35)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (cœur 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: Rendu terminé → appel de flush_cb
    FLUSH->>FLUSH: Capture des pixels pour l'instantané [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - DMA asynchrone
    Note over DRV,ISR: Le transfert DMA s'exécute en arrière-plan
    DRV-->>ISR: on_color_trans_done est déclenché
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Planifie le prochain rendu
```

### Intel 8080 / i80 — RM68120 (hmi43v3) et ST7796-i80 (zx3d50)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (cœur 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Bus i80
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: Rendu terminé → appel de flush_cb
    FLUSH->>FLUSH: Capture d'instantané des pixels [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: Transfert terminé - enregistré à la configuration
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Planifier le rendu suivant
```

### Parallèle RGB — EK9716 (8048s070c) — Sans déchirement grâce au VSYNC

```mermaid
sequenceDiagram
    participant LVGL as LVGL (cœur 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Panneau RGB
    participant VSYNC as disp_on_vsync_event() [ISR VSYNC]

    Note over LVGL,VSYNC: Deux sémaphores binaires : sem_gui_ready et sem_vsync_end

    LVGL->>FLUSH: Rendu terminé → appel de flush_cb
    FLUSH->>FLUSH: Capture de pixels instantanée [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY) - BLOQUE
    Note over DRV,VSYNC: L'interruption matérielle VSYNC se déclenche
    DRV-->>VSYNC: Rappel on_vsync
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Planifie le prochain rendu
```

> **Pourquoi une synchronisation VSYNC ?** Les panneaux RGB balayent en continu depuis un tampon de trame partagé dans la PSRAM. Sans cette synchronisation, l'écriture de nouvelles données de pixels entre en concurrence avec le balayage en cours et provoque un déchirement visible. Les deux sémaphores garantissent que les données de pixels ne sont écrites que pendant l'intervalle de blanking vertical. Voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour le modèle complet du pilote RGB.

---

## Entrée tactile et gestion du réveil

Toutes les cartes avec écran tactile implémentent le même **schéma de consommation du réveil** dans `touch_read_cb()`. Le premier événement tactile après un délai d'inactivité réveille l'affichage mais n'est **pas transmis à l'interface**, ce qui évite les activations accidentelles.

```mermaid
flowchart TD
    READ["Lire le pilote tactile\nGT911 / FT5x06 / FT6336U"]
    PRESSED{is_pressed?}

    FIRST{Premier appui ?\nnot last_pressed_state}
    WAKE_CHK["activity_process_event()\nretourne false = le système était endormi"]
    CONSUME["touch_consumed_for_wakeup = true\nRapport : STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\nRapport : STATE_PRESSED en x,y"]

    STILL_HELD{Toujours maintenu\net non consommé ?}
    HOLD_PRESS["Rapport : STATE_PRESSED"]
    HOLD_REL["Rapport : STATE_RELEASED"]

    WAS_PRESS{Appui déjà\nen cours ?}
    IGNORE_REL["Effacer l'indicateur consommé\nIgnorer le relâchement (cycle de réveil)"]
    NORM_REL["activity_process_event()\nRapport : STATE_RELEASED"]
    IDLE["Rapport : STATE_RELEASED"]

READ --> PRESSED
    PRESSED -->|oui| FIRST
    PRESSED -->|non| WAS_PRESS

    FIRST -->|oui - transition| WAKE_CHK
    WAKE_CHK -->|était endormi| CONSUME
    WAKE_CHK -->|était actif| NORM_PRESS

    FIRST -->|non - toujours maintenu| STILL_HELD
    STILL_HELD -->|non consommé| HOLD_PRESS
    STILL_HELD -->|consommé| HOLD_REL

    WAS_PRESS -->|oui - transition de relâchement| IGNORE_REL
    IGNORE_REL -->|était consommé| IGNORE_REL
    IGNORE_REL -->|était normal| NORM_REL
    WAS_PRESS -->|non| IDLE
```

La fonction `activity_process_event()` est fournie par le composant `activity_manager`. Voir [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) pour la structure `control_event_t` et l'enregistrement des événements.

---

## Callbacks d'entrée physiques (PiBot Pendant v1.0 uniquement)

La carte `pibot_pendant_v1_0` est la variante la plus riche en entrées. Elle enregistre cinq périphériques d'entrée LVGL en plus du tactile, tous émettant des événements personnalisés vers l'écran LVGL actif.

### Carte des périphériques d'entrée

```mermaid
graph LR
    subgraph indevs ["Périphériques d’entrée LVGL - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\nsondage : 10 ms"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 boutons physiques"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\nBasé sur PCNT"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\nrotatif 4 positions"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC 12 bits"]
    end

    FT6["Pilote FT6336U"] --> TD
    PHY_BTN["Pilote phy_buttons"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["Pilote phy_switch"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|événements personnalisés sur l’écran actif| SCR["lv_screen_active()"]
```

Les événements des boutons et des interrupteurs transportent une charge utile `control_event_t` avec `family_id` (BUTTONS / ENCODER / SWITCH / POTENTIOMETER), `btn_id` et `steps`. Les événements du codeur sont émis en `LV_EVENT_KEY` avec `LV_KEY_LEFT` / `LV_KEY_RIGHT`. Les événements du potentiomètre utilisent `LV_EVENT_POTENTIOMETER_CHANGED` avec `steps` = valeur mappée 0–100.

### Logique de vitesse adaptative du codeur

Le callback du codeur met en œuvre une limitation de débit multi-niveaux afin d'éviter le débordement d'événements LVGL tout en restant réactif aux rotations rapides :

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"clicks == 0?"}
    SKIP["data->state = RELEASED - return"]
    WAKE2{"activity_process_event() renvoie false ?"}
    CONSUME2["Consommé pour le réveil - retour"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"seuil de time_since_last"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["très rapide\nmin_interval = 10 ms"]
    GATE{"time_since_last ≥ min_interval ?"}
    EMIT["Envoi de LV_EVENT_KEY par clic\nmax 5 événements par appel\nstep = ±1, key = LEFT ou RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|oui| SKIP
    NO_CHG -->|non| WAKE2
    WAKE2 -->|endormi| CONSUME2
    WAKE2 -->|actif| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|trop tôt| SKIP
    GATE -->|prêt| EMIT
```

### Logique de seuil adaptatif du potentiomètre

Le callback du potentiomètre utilise un seuil adaptatif pour distinguer un vrai mouvement de l'utilisateur du bruit de l'ADC, en particulier après une période d'inactivité :

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{temps depuis la dernière\nactivité réelle > INACTIVITY_THRESHOLD ?}
    TH_WAKE["seuil = POT_WAKE_THRESHOLD_MAPPED\nélevé - filtre le bruit après une inactivité"]
    DIR_CHG2{Direction\nchangée ?}
    TH_DIR["seuil = 1\nultra-sensible sur inversion de direction"]
    DESCEND{delta < 0 ?}
    TH_DESC["seuil = 2\nplus sensible à la descente"]
    TH_NORM["seuil = 3\nnormal à la montée"]
    GATE2{"abs(delta) ≥ seuil ?"}
    EMIT2["Mettre à jour last_activity_time\nactivity_process_event()\nEnvoyer LV_EVENT_POTENTIOMETER_CHANGED\nsteps = mapped_value (0-100)"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|oui| TH_WAKE
    INACT -->|non| DIR_CHG2
    DIR_CHG2 -->|oui| TH_DIR
    DIR_CHG2 -->|non| DESCEND
    DESCEND -->|oui| TH_DESC
    DESCEND -->|non| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|oui| EMIT2
    GATE2 -->|non| IDLE2
```

---

## Correctif PCLK pour l'accès au système de fichiers (cartes RGB)

Sur les cartes utilisant un panneau parallèle RGB (`esp32s3_8048s070c` et similaires), l'horloge de pixels de l'affichage et le bus SPI/SDIO servant à l'accès à la carte SD se disputent le bus PSRAM de l'ESP32-S3. Un accès concurrent provoque une contention de bande passante et une corruption potentielle des données.

Le couple `bsp_accessFs()` / `bsp_releaseFs()` (compilé lorsque `ESP3D_PATCH_FS_ACCESS_RELEASE` est défini) réduit temporairement l'horloge de pixels de l'affichage avant tout accès au système de fichiers, puis la restaure :

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as Pilote de panneau RGB

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: Lecture/écriture SD ou Flash
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

Le délai après chaque changement de PCLK permet au panneau RGB de se stabiliser. Les deux fonctions vérifient que le handle `disp_panel` n'est pas NULL et renvoient `ESP_OK` immédiatement si l'affichage n'a pas été initialisé.

Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) (§ Serial CNC + WiFi remote — fragmentation playbook) pour une analyse complète de la contention du bus PSRAM.

---

## Intégration de la fonctionnalité Snapshot

Toutes les cartes avec affichage incluent de manière conditionnelle la logique de capture de pixels à l'intérieur de `lvgl_flush_cb()` lorsque `ESP3D_SNAPSHOT_FEATURE` est activé. Pendant une capture, le callback de flush :

1. Vérifie `g_snapshot.ongoing` (défini par le déclencheur de snapshot).
2. Prend `g_snapshot.mutex` de manière **non bloquante** (`xSemaphoreTake(..., 0)`).
3. Écrit les données de pixels de `px_map` vers `g_snapshot.file` par **blocs de 120 octets** — une taille choisie pour tenir dans la pile limitée et le tas fragmenté de l'ESP32.
4. Incrémente `g_snapshot.captured_pixels` ; efface `g_snapshot.ongoing` lorsque `captured_pixels >= expected_pixels`.
5. Libère le mutex, puis poursuit le chemin de rafraîchissement normal de l'affichage.

Cela s'exécute **dans le callback de flush LVGL sur le cœur 1** et ne doit pas bloquer sur le mutex. Si le mutex est détenu par une autre tâche (par ex. la séquence de fermeture du snapshot), le flush ignore simplement l'écriture pour cette trame. Voir `esp3d_snapshot.h` dans le module [`display_core`](ui_core.md) pour la structure `g_snapshot`.

---

## API publique

Le `board_init.c` de chaque carte exporte les symboles suivants via `board_init.h` :

| Fonction | Retour | Description |
|---|---|---|
| `board_init()` | `esp_err_t` | Initialisation complète du matériel + LVGL. Doit être terminée avant le démarrage de `tft_ui_task`. |
| `board_get_name()` | `const char *` | Nom de carte lisible par un humain, issu de `BOARD_NAME_STR`. |
| `board_get_version()` | `const char *` | Chaîne de version de la carte, issue de `BOARD_VERSION_STR`. |
| `get_lvgl_display()` | `lv_display_t *` | Handle d'affichage LVGL. Renvoie `NULL` lorsque la fonctionnalité d'affichage est désactivée. |
| `get_lvgl_lock()` | `_lock_t *` | Mutex des API LVGL. Doit être détenu par tout appelant des API LVGL autre que le cœur 1. |
| `get_touch_indev()` | `lv_indev_t *` | Périphérique d'entrée tactile (`ESP3D_TOUCH_FEATURE`). |
| `get_button_indev()` | `lv_indev_t *` | Périphérique d'entrée boutons — pibot uniquement (`ESP3D_HARDWARE_BUTTONS_FEATURE`). |
| `get_encoder_indev()` | `lv_indev_t *` | Périphérique d'entrée codeur — pibot uniquement (`ESP3D_HARDWARE_ENCODER_FEATURE`). |
| `get_switch_indev()` | `lv_indev_t *` | Périphérique à 4 positions — pibot uniquement (`ESP3D_HARDWARE_SWITCH_FEATURE`). |
| `get_potentiometer_indev()` | `lv_indev_t *` | Périphérique potentiomètre — pibot uniquement (`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`). |
| `bsp_accessFs()` | `esp_err_t` | Réduit le PCLK de l'affichage avant l'accès au FS — cartes RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |
| `bsp_releaseFs()` | `esp_err_t` | Restaure le PCLK de l'affichage après l'accès au FS — cartes RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |

---

## Référence des drapeaux de fonctionnalité

| Drapeau | Effet sur board_init |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Conditionne l'ensemble du chemin d'initialisation affichage + LVGL. |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Active la configuration du rétroéclairage et les appels initiaux de mise en noir/restauration. |
| `ESP3D_TOUCH_FEATURE` | Active l'initialisation du driver tactile et l'enregistrement LVGL de `touch_indev`. |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Active le driver GPIO à 3 boutons et `button_indev`. |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Active le codeur rotatif basé PCNT et `encoder_indev`. |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Active le driver d'interrupteur à 4 positions et `switch_indev`. |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Active le driver ADC du potentiomètre et `potentiometer_indev`. |
| `ESP3D_BUZZER_FEATURE` | Active l'initialisation du driver PWM du buzzer. |
| `ESP3D_SNAPSHOT_FEATURE` | Compile le chemin de capture de pixels à l'intérieur de `lvgl_flush_cb()`. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Compile la réduction de PCLK de `bsp_accessFs()` / `bsp_releaseFs()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloue un second buffer de dessin (`lvgl_buf2`) en plus de `lvgl_buf1`. |
| `DISPLAY_SWAP_COLOR_FLAG` | Appelle `lv_draw_sw_rgb565_swap()` dans le callback de flush avant l'envoi des pixels. |

---

## Stratégie d'allocation mémoire

Les allocations de buffers de dessin respectent strictement les contraintes mémoire de l'ESP32. Le drapeau de capacité doit correspondre à ce que le moteur DMA de l'affichage exige :

| Type de bus | Cartes | Capacité d'allocation | Justification |
|---|---|---|---|
| Parallèle RGB | 8048s070c | `MALLOC_CAP_SPIRAM` | Buffer trop volumineux pour la RAM interne ; le moteur RGB lit directement depuis la PSRAM |
| SPI | bzm_tft35, pibot | `MALLOC_CAP_DMA` | Le moteur DMA SPI nécessite une SRAM interne capable de DMA |
| Intel 8080 (i80) | hmi43v3, zx3d50 | `MALLOC_CAP_DMA` | Le moteur DMA i80 nécessite une SRAM interne capable de DMA |

En cas d'échec d'allocation, `board_init()` renvoie immédiatement `ESP_ERR_NO_MEM`. Il n'y a aucune solution de repli — un échec d'allocation du buffer d'affichage est considéré comme non récupérable. Si le mode double buffer est activé et que la seconde allocation échoue, le premier buffer est libéré avant le retour.

Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour l'analyse de la fragmentation du tas et les recommandations de dimensionnement des buffers.

---

## Contraintes de threading LVGL

> ⚠️ **Critique :** LVGL est monothread et s'exécute exclusivement sur le **cœur 1** dans `tft_ui_task`. Voir [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

Les règles suivantes s'appliquent à tous les callbacks enregistrés par ce module :

- **`touch_read_cb`, `button_read_cb`, `encoder_read_cb`, `switch_read_cb`, `potentiometer_read_cb`** — appelés par la tâche LVGL sur le cœur 1. Ils ne doivent pas bloquer. Les calculs lourds ou les transactions I2C/SPI doivent être déportés.
- **`increase_lvgl_tick`** — appelé depuis une tâche de timer ESP de haute priorité. Il se contente d'appeler `lv_tick_inc()`, documenté comme sûr en ISR.
- **`notify_lvgl_flush_ready`** (ISR DMA SPI), **`i80_flush_ready_cb`** (ISR i80), **`disp_on_vsync_event`** (ISR VSYNC) — appelés depuis un contexte ISR. Ils ne peuvent appeler que des fonctions sûres en ISR : `lv_display_flush_ready()` ou les variantes FreeRTOS `FromISR`. N'appelez jamais les API LVGL standard depuis ces callbacks.
- Toute tâche **autre que le cœur 1** qui doit appeler les API LVGL (par ex. déclencher un rafraîchissement d'écran) doit acquérir le mutex renvoyé par `get_lvgl_lock()` avant de le faire et le libérer immédiatement après.

---

## Modules et documentation associés

| Référence | Description |
|---|---|
| [`bsp.md`](bsp.md) | Module BSP parent — cartes de premier niveau (esp32_2432s028r, esp32_3248s035*, esp32s3_4827s043c, esp32s3_8048s043/050/touch_lcd_7) |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | Définition de `control_event_t` et `control_events_init()` — types d'événements LVGL personnalisés |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Pilots de panneaux SPI ILI9341 et ST7796 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Pilots de bus parallèle RM68120 et ST7796-i80 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Pilote de panneau RGB parallèle EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Pilots tactiles GT911, FT5x06, FT6336U |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Pilots phy_buttons, phy_encoder, phy_switch, phy_potentiometer |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Initialisation des bus I2C et SPI logiciel |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Pilots d'extendeurs d'E/S TCA9554 et CH422G |
| [`bsp_buzzer.md`](bsp_buzzer.md) | Pilote PWM du buzzer |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`, tâche UI LVGL (`tft_ui_task`), UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture des pilotes SPI vs RGB, calcul de rotation, sémantique de PCLK |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Modèle de threads du cœur LVGL 1, cycle de vie des écrans |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentation du tas, contention du bus PSRAM, guide de dimensionnement des tampons |
