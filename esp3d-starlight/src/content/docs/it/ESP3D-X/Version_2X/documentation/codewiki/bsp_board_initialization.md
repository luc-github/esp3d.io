---
title: "Inizializzazione della scheda BSP"
---

# Inizializzazione della scheda BSP

## Panoramica

Il modulo **Inizializzazione della scheda BSP** è il punto di ingresso dell'astrazione hardware per ogni scheda supportata nel firmware della pulsantiera ESP3D. Ogni scheda include il proprio `board_init.c` che implementa un'interfaccia C comune (`board_init.h`) che l'applicazione chiama una volta all'avvio tramite `ESP3DX::begin()`.

Il modulo è responsabile di:
- Accensione e configurazione del pannello display (SPI / I80 / RGB parallelo)
- Configurazione dei buffer di disegno LVGL, della pipeline di flush e del timer di tick
- Registrazione dei dispositivi di input touch, pulsanti, encoder, interruttori e potenziometri con LVGL
- Inizializzazione del gestore di attività (arbitraggio sveglia/sospensione dello schermo)
- Delega a `control_events_init()` per registrare gli eventi LVGL personalizzati specifici della scheda

Le schede che non hanno un display (ad es. `fysetc_wifi_pro`) implementano uno stub minimo che soddisfa comunque l'interfaccia.

---

## Schede supportate

| ID scheda | Display | Bus | IC touch | Input extra |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | Parallelo RGB | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | Espanditore I/O TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *(nessuno)* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | Pulsanti, encoder, interruttore a 4 posizioni, potenziometro, buzzer |

---

## Panoramica dell'architettura

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["Configurazione del pannello display\n(SPI / I80 / RGB)"]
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
        LVB["Allocazione del buffer di disegno\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant App as Applicazione
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as Pannello display
    participant Touch as IC touch
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: Configura (SPI/I80/RGB)
    Panel-->>BI: ESP_OK + handle del pannello
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(draw buf)
    LVGL->>LVGL: Registra flush_cb / timer del tick
    LVGL->>LVGL: lv_indev_create() per dispositivo
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## Varianti della pipeline di flush del display

In ogni scheda `lvgl_flush_cb()` invia una regione di pixel renderizzata al pannello usando una delle tre strategie di sincronizzazione, definite dal tipo di bus del display:

```mermaid
graph LR
    LVGL["Motore di rendering LVGL"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(on_color_trans_done ISR)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(I80 bus done ISR)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB parallel (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(VSYNC ISR)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## Diagramma d'interazione dei componenti

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"configura"| DISP_DRV["Driver display\n(SPI / I80 / RGB)"]
    BSP -->|"configura"| TOUCH_DRV["Controller touch\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"configura"| PHY_IN["Ingressi fisici\n(pulsanti / encoder / interruttore / potenziometro)"]
    BSP -->|"alimenta"| LVGL_INT["Integrazione LVGL\n(display + registrazione indev)"]
    BSP -->|"inizializza"| ACT_MGR["Activity Manager\n(arbitraggio wake/sleep)"]
    BSP -->|"delega"| CE["Control Events\n(board-specific LVGL events)"]
    BSP -->|"usa"| BUS_DRV["Bus Drivers\n(I2C / SPI)"]
    BSP -->|"usa"| IO_EXP["IO Expanders\n(TCA9554 on hmi43v3)"]
    BSP -->|"usa (PiBot)"| BUZZ["Buzzer"]

    LVGL_INT -->|"funziona su"| LVGL_CORE["LVGL (Core 1)"]
    DISP_DRV -->|"handle del pannello →"| LVGL_INT
    TOUCH_DRV -->|"dati touch →"| LVGL_INT
    PHY_IN -->|"eventi di input →"| LVGL_INT
```

---

## Documentazione dei sottomoduli

Il modulo `bsp_board_initialization` è documentato inoltre in quattro file di sottomodulo. Ogni file è autonomo e si concentra su un'area funzionale condivisa (o specializzata) tra le varianti della scheda.

| File del sottomodulo | Ambito | Schede coperte |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`, `increase_lvgl_tick()`, allocazione del buffer di disegno (DMA vs SPIRAM), registrazione display/indev LVGL, funzioni di accesso (`get_lvgl_display`, `get_lvgl_lock`, `get_touch_indev`) | Tutte le schede con display |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | `lvgl_flush_cb()` per tipo di bus, `notify_lvgl_flush_ready` (SPI), `i80_flush_ready_cb` (I80), `disp_on_vsync_event` + sincronizzazione a doppio semaforo (RGB), patch del pixel-clock `bsp_accessFs` / `bsp_releaseFs` | Tutte le schede con display |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`, macchina a stati di wake-up di `touch_read_cb()` (rilevamento delle transizioni, flag consumato-per-wakeup), mappatura delle coordinate native GT911 verso il pannello | Tutte le schede con touch |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()` (3 pulsanti, wake-up per singolo pulsante, `LV_EVENT_PRESSED/RELEASED`), `encoder_read_cb()` (velocità adattiva, normalizzazione a passi ±1), `switch_read_cb()` (4 posizioni, protezione da stato non valido), `potentiometer_read_cb()` (mappatura ADC→0–100, soglia adattiva, timeout di inattività) | solo `pibot_pendant_v1_0` |

---

## Scheda headless — fysetc_wifi_pro

La scheda `fysetc_wifi_pro` non ha display, né pannello touch, né controlli hardware. Il suo `board_init()` è uno stub minimale:

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

Questa scheda funge puramente da gateway di rete e SD; tutta l'interfaccia utente funziona tramite la WebUI servita dal livello [Rete, servizi web e discovery](Network_and_Web_Services.md).

---

## Relazioni con altri moduli

| Modulo correlato | Relazione |
|---|---|
| [BSP Control Events](bsp_control_events.md) | `control_events_init()` viene chiamato alla fine di `board_init()` per registrare gli eventi personalizzati LVGL specifici della scheda e i legami dei gruppi di dispositivi di input |
| [Display Drivers — SPI](display_drivers_spi.md) | `board_init` chiama `ili9341_spi_configure()` / `st7796_spi_configure()` per ottenere i handle del pannello e delle IO usati in `init_lvgl()` |
| [Display Drivers — I80](display_drivers_i80.md) | `board_init` chiama `disp_rm68120_configure()` / `disp_st7796_i80_configure()` e passa l'ISR `i80_flush_ready_cb` |
| [Display Drivers — RGB](display_drivers_rgb.md) | `board_init` chiama `disp_ek9716_configure()` e registra `disp_on_vsync_event` tramite `esp_lcd_rgb_panel_register_event_callbacks()` |
| [Touch Controllers](touch_controllers.md) | `init_touch_controller()` delega a `touch_gt911_configure()`, `touch_ft5x06_configure()` oppure `touch_ft6336u_configure()` |
| [IO Expanders](io_expanders.md) | `esp32s3_hmi43v3` chiama `io_tca9554_configure()` prima dell'inizializzazione del display o del touch per gestire il bus I2C condiviso |
| [Bus Drivers](bus_drivers.md) | Tutti i driver touch condividono un bus I2C inizializzato da `bus_i2c_init()` all'interno di `init_touch_controller()` |
| [Physical Inputs](physical_inputs.md) | La pulsantiera PiBot configura `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` dentro `board_init()` |
| [Buzzer](buzzer.md) | La pulsantiera PiBot chiama `buzzer_configure()` dentro `board_init()` |
| [UI Framework — display_core](ui_core.md) | Il task LVGL (`tft_ui_task`) recupera il handle del display e il lock restituiti da `get_lvgl_display()` / `get_lvgl_lock()` |
| [Core Platform — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` è la prima chiamata in ogni `board_init()`; `activity_process_event()` è usato in ogni callback di lettura degli input |

---

## Flag di funzionalità principali di build

| Flag | Effetto |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Protegge tutta l'inizializzazione del display e di LVGL; senza di esso `board_init()` chiama solo `activity_manager_init()` |
| `ESP3D_TOUCH_FEATURE` | Abilita `init_touch_controller()` e registra `touch_indev` in LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Abilita `backlight_configure()` e la parentesi di azzeramento/ripristino del valore predefinito attorno all'inizializzazione del display |
| `ESP3D_SNAPSHOT_FEATURE` | Abilita la cattura dei pixel in un file all'interno di `lvgl_flush_cb` (screenshot su SD) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Abilita `bsp_accessFs()` / `bsp_releaseFs()` per limitare il clock dei pixel RGB durante l'accesso SD |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Abilita `button_read_cb()` e `button_indev` (solo PiBot) |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Abilita `encoder_read_cb()` e `encoder_indev` (solo PiBot) |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Abilita `switch_read_cb()` e `switch_indev` (solo PiBot) |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Abilita `potentiometer_read_cb()` e `potentiometer_indev` (solo PiBot) |
| `ESP3D_BUZZER_FEATURE` | Abilita `buzzer_configure()` (solo PiBot) |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Assegna un secondo buffer di disegno per ridurre il tearing sulle schede SPI/I80 |
