---
title: "BSP — Board Support Package"
---

# BSP — Board Support Package

## Panoramica

Il BSP (Board Support Package) è il **livello di astrazione hardware** del firmware della pulsantiera CNC Pibot. Colma il divario tra il livello applicativo (interfaccia LVGL, schermate CNC) e l'hardware fisico di ogni variante di scheda supportata. Ogni target di scheda ha il proprio componente BSP che implementa un unico contratto di inizializzazione uniforme (`board_init()`), rendendo il resto del firmware indipendente dalla scheda.

Il BSP si occupa di:
- Inizializzazione del controller del display e integrazione con LVGL (callback di flush, timer di tick, color-swap)
- Inizializzazione del controller touchscreen e collegamento del dispositivo di input LVGL
- Controlli fisici: encoder rotativo, pulsanti, interruttore a 4 posizioni, potenziometro
- Controllo della retroilluminazione (PWM)
- Driver del buzzer e sequenziatore di toni
- Chip espanditori IO (espanditori GPIO collegati via I²C)
- Bus di comunicazione (I²C, SPI software) condivisi tra più periferiche
- Stack host seriale USB OTG (adattatori Virtual COM Port)
- Lettura dei sensori analogici (ADC)
- ID di evento LVGL personalizzati per i controlli hardware
- Cattura di istantanee dello schermo (dump dei pixel su file durante il flush di LVGL)
- Integrazione con l'activity manager (risveglio del display al primo touch/input)

---

## Schede supportate

| Scheda | MCU | Display | Interfaccia | Touch IC | Ingressi extra |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SW SPI) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (SPI condiviso) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | Expander CH422G (SD-CS) |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | Headless (solo WiFi+SD) |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SW SPI) | Encoder, Pulsanti, Interruttore, Potenziometro, Buzzer |

---

## Panoramica dell'architettura

```mermaid
graph TD
    APP["Livello applicativo\n(UI LVGL / schermate CNC)"]

    subgraph BSP["BSP - Package di supporto alla scheda"]
        BI["board_init()"]
        LVGL_INT["Integrazione LVGL\n(flush_cb / tick / indev)"]
        CE["Eventi di controllo\n(ID evento LVGL personalizzati)"]
        AM["Gestore attività\n(ripristino del display)"]

        subgraph DISP["Driver del display"]
            SPI_D["SPI: ILI9341 / ST7796"]
            I80_D["I80: RM68120 / ST7796-i80"]
            RGB_D["RGB: ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["Controller touch"]
            T1["GT911 (I²C)"]
            T2["FT5x06 / FT6336U (I²C)"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["Ingressi fisici (pibot)"]
            ENC["Encoder rotativo (PCNT)"]
            BTN["Pulsanti (GPIO)"]
            SW["Interruttore a 4 posizioni"]
            POT["Potenziometro (ADC)"]
        end

        subgraph BUS["Bus"]
            I2C["Bus I²C"]
            SWSPI["Bus SPI software"]
        end

        subgraph IO["Espansori IO"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["Buzzer / Sequenza di toni"]
        USB_S["Host seriale USB\n(CH9102 / PL2303 / STM32)"]
        SENSOR["Sensore analogico (ADC)"]
        SNAP["Istantanea (dump dei pixel)"]
        BL["Retroilluminazione (PWM)"]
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

## Sequenza di inizializzazione

Ogni `board_init()` segue questa sequenza ordinata, con passaggi opzionali protetti dai flag delle funzionalità CMake:

```mermaid
sequenceDiagram
    participant APP as Applicazione
    participant BI as board_init()
    participant BL as Retroilluminazione
    participant DISP as Driver del display
    participant TOUCH as Controller touch
    participant PHY as Ingressi fisici
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: solo pibot_pendant_v1_0
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: registra flush_cb / timer tick / indev
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(default %)
    BI-->>APP: ESP_OK
```

---

## Architettura dell'interfaccia del display

Sono utilizzati tre tipi distinti di bus display, ciascuno con una propria strategia di flush LVGL:

### Display SPI (schede ESP32)

Schede: `dlc32_max_lcd`, `esp32_2432s028r`, `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

Il trasferimento SPI è **asincrono tramite DMA**. `notify_lvgl_flush_ready` viene registrato come callback `on_color_trans_done` dell'IO del pannello e viene attivato dall'interruzione SPI per segnalare a LVGL che il frame buffer è libero.

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as pannello esp_lcd (SPI)

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: cattura istantanea opzionale
    flush_cb-->>flush_cb: byte-swap RGB565 opzionale
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: trasferimento DMA (asincrono)
    LCD_PANEL-->>flush_cb: ISR di on_color_trans_done
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Display Intel 8080 (I80) (ESP32-S3)

Schede: `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796-i80)

Utilizza il driver del bus parallelo I80 di ESP-IDF. Viene registrata una `i80_flush_ready_cb` dedicata al posto della callback di fine trasferimento SPI. Il flush si completa in modo sincrono prima che LVGL venga avvisato. Consulta [display_drivers_i80.md](display_drivers_i80.md) per l'API specifica del pannello.

### Display paralleli RGB (ESP32-S3)

Schede: `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`

I pannelli RGB trasmettono in modo continuo da un frame buffer condiviso. Lo strappo dell'immagine viene evitato sincronizzando il flush di LVGL con il segnale VSYNC del pannello tramite due semafori binari:

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event (ISR)
    participant RGB as DMA del pannello RGB

    LVGL->>flush_cb: render completato → chiama flush_cb
    flush_cb-->>flush_cb: snapshot / byte-swap
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: impulso VSYNC del pannello generato
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) si sblocca
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **Conflitto RGB + scheda SD (`ESP3D_PATCH_FS_ACCESS_RELEASE`):** sulle schede in cui i pin dati SPI si sovrappongono al percorso del clock dei pixel RGB, accedere alla scheda SD mentre il pannello RGB funziona alla massima velocità causa glitch o corruzione dei dati. Il BSP espone `bsp_accessFs()` e `bsp_releaseFs()` per abbassare temporaneamente la frequenza del clock dei pixel (`DISPLAY_PATCH_FS_FREQ_HZ`) durante le operazioni sulla scheda SD. Vedi [display_drivers_rgb.md](display_drivers_rgb.md).

---

## Pattern di risveglio touch

Tutte le implementazioni di `touch_read_cb` condividono lo stesso protocollo di risveglio dell'activity-manager: **il primo evento di pressione successivo a un periodo di inattività del display viene consumato silenziosamente** — sveglia lo schermo ma non viene inoltrato a LVGL, impedendo azioni accidentali dell'interfaccia al risveglio.

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n(schermo inattivo)
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n(era in sonno)
    FirstPress --> NormalPress: activity_process_event() == true\n(già attivo)
    WakeUpConsumed --> Released: dito sollevato\n(evento soppresso per LVGL)
    NormalPress --> Released: dito sollevato\n(evento inoltrato a LVGL)
    Released --> NormalPress: touch_data.is_pressed\n(schermo già attivo)
```

---

## Funzione snapshot dello schermo

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, `lvgl_flush_cb` intercetta il buffer dei pixel a ogni flush e lo scrive su un file in blocchi di 120 byte. La struttura `snapshot_state_t` coordina l'accesso tra il task LVGL (scrittura) e qualsiasi task che avvia uno snapshot:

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

Lo snapshot è considerato completo quando `captured_pixels >= expected_pixels`.

---

## Documentazione dei sottomoduli

| Sottomodulo | Descrizione | File |
|---|---|---|
| **Inizializzazione della scheda** | `board_init()` per scheda, allocazione del buffer LVGL, strategie di flush | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **Eventi di controllo** | Registrazione di codici evento LVGL personalizzati per interruttori e potentiometri | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **Driver display SPI** | Driver dei pannelli SPI ILI9341 e ST7796 + controller PWM della retroilluminazione | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Driver display Intel 8080** | Driver dei pannelli a bus parallelo RM68120 e ST7796-i80 | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **Driver display RGB** | Configurazione dei pannelli paralleli RGB ILI9485, ST7262, EK9716 | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **Controller touch** | Driver dei circuiti integrati touch GT911, FT5x06, FT6336U, XPT2046 | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **Espanditori IO** | Espanditori GPIO I²C CH422G e TCA9554 | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **Driver di bus** | Driver del bus I²C condiviso e del bus SPI software (bit-banging) | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **Ingressi fisici** | Encoder rotativo (PCNT), pulsanti, interruttore a 4 posizioni, potentiometro | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Host seriale USB** | Stack host USB OTG e implementazioni CH9102 / PL2303 / STM32 VCP | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **Buzzer** | Driver del buzzer PWM e task FreeRTOS per la sequenza di toni | [bsp_buzzer.md](bsp_buzzer.md) |
| **Sensore analogico** | Driver del sensore analogico basato su ADC | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## Relazione con gli altri moduli

- **[Framework UI](ui_core.md)** (`ESP3DXUi` / `tft_ui_task`): chiama `get_lvgl_display()`, `get_lvgl_lock()` e `get_touch_indev()` al termine di `board_init()` per guidare il ciclo eventi LVGL sul Core 1.
- **[Piattaforma core](esp3d_core.md)** (`esp3d_lvgl.cpp`): usa `lv_timer_pause_all()` / `lv_timer_resume_all()` e integra la hook di deinit dello snapshot.
- **[Filesystem](filesystem.md)** (`ESP3DFlash`, `ESP3DSd`): chiama `bsp_accessFs()` / `bsp_releaseFs()` sulle schede con contesa del clock dei pixel / del bus SPI (display RGB + scheda SD).
- **[Modulo audio](buzzer.md)** (`main/modules/buzzer/esp3d_sound.h`): il `ESP3DSound` (`esp3d_sound`) di livello applicativo guida il driver del buzzer BSP in `hardware/common/drivers/buzzer/` tramite il suo backend dei toni.
- **[Gestore attività](esp3d_core.md)**: inizializzato da `board_init()` e consultato a ogni evento touch o di ingresso fisico per gestire lo stato di inattività/risveglio dello schermo.
