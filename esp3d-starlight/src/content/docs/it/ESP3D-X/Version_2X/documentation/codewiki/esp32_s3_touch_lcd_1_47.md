---
title: "ESP32-S3-Touch-LCD-1.47 — Pacchetto di supporto della scheda"
---

# ESP32-S3-Touch-LCD-1.47 — Pacchetto di supporto della scheda

Il BSP **ESP32_S3_TOUCH_LCD_1_47** è destinato al Waveshare ESP32-S3-Touch-LCD-1.47: un ESP32-S3R8 (PSRAM octal da 8 MB) con 16 MB di flash, un pannello IPS da 1.47" 172 × 320 controllato da un controller **JD9853** via SPI, un controller touch capacitivo **AXS5106L** via I²C, uno slot per scheda TF cablato in modalità SDIO a 4 bit e un connettore USB-C nativo (GPIO19/20).

È una delle due schede di **piccolo display di stato** (insieme alla sorella [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)). Non eseguono l'interfaccia della pulsantiera: con `UI_TIER=SMALL` il firmware compila la dashboard autocontenuta in sola lettura di `main/display/small_ui/` (vedi [UI_Framework_&_Screens](UI_Framework_and_Screens.md)). Il link CNC è UART0; il WiFi trasporta i servizi remoti (WebUI, mDNS, SSDP); la porta USB nativa è un **device** USB (client di comandi USB CDC, vedi [usb_cdc_device](usb_cdc_device.md)).

Il BSP si trova in `boards/ESP32_S3_TOUCH_LCD_1_47/`. Usa i driver condivisi `disp_jd9853` ([display_spi_drivers](display_spi_drivers.md)) e `touch_axs5106` ([touch_drivers](touch_drivers.md)).

---

## Indice

1. [Specifiche hardware](#1-specifiche-hardware)
2. [Struttura dei componenti del BSP](#2-struttura-dei-componenti-del-bsp)
3. [Configurazione della build (`board_config.cmake`)](#3-configurazione-della-build-board_configcmake)
4. [Inizializzazione della scheda](#4-inizializzazione-della-scheda)
5. [Display e LVGL](#5-display-e-lvgl)
6. [Touch](#6-touch)
7. [Test di avvio del display (`BOARD_DISPLAY_TEST`)](#7-test-di-avvio-del-display-board_display_test)
8. [Struttura dei task FreeRTOS](#8-struttura-dei-task-freertos)
9. [Struttura delle partizioni flash](#9-struttura-delle-partizioni-flash)
10. [File sdkconfig](#10-file-sdkconfig)
11. [Script di build e variante](#11-script-di-build-e-variante)
12. [Differenze rispetto a ESP32-S3-LCD-1.47B](#12-differenze-rispetto-a-esp32-s3-lcd-147b)

---

## 1. Specifiche hardware

| Voce | Valore |
|---|---|
| SoC | ESP32-S3R8 (dual core, 240 MHz, PSRAM octal da 8 MB su GPIO35-37) |
| Flash | 16 MB (`MEMORY_16_MB` è obbligatorio: in caso contrario `board_config.cmake` si arresta con un errore fatale) |
| Display | 1.47" IPS 172 × 320, JD9853, SPI (verticale), inversione colori ON, area visibile alla colonna 34 della RAM del controller da 240 colonne |
| Touch | AXS5106L, indirizzo I²C `0x63`, nuova API `driver/i2c_master.h` |
| Scheda SD | Slot TF, SDIO a 4 bit (slot SDMMC 1), 20 MHz, nessun pin di rilevamento scheda |
| USB | USB-C nativo su GPIO19 (D-) / GPIO20 (D+), solo ruolo device USB (nessun host USB OTG) |
| Link CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps (anche la console principale) |
| Pulsanti | BOOT (GPIO0, usato come pulsante pagina della dashboard una volta avviato) e RESET |
| Buzzer, encoder, interruttore, potenziometro | nessuno |
| App di fabbrica | nessuna |

Sorgenti citate in `board_config.h`: la definizione dei pin Waveshare e l'ambiente PlatformIO di ESP3D 3.x `waveshare_s3_touch_lcd147`. I pin del LCD, i colori, l'inversione, l'offset di colonna, l'allineamento verticale, il cablaggio del touch e la mappatura touch in verticale sono stati confermati sull'hardware il 2026-10-31 con il test di avvio.

### Pinout GPIO

| Funzione | GPIO | Note |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | nessun MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| Retroilluminazione LCD | 46 | attiva alta, GPIO semplice (on/off) |
| Touch SDA / SCL | 42 / 41 | porta I²C 0, 400 kHz, pull-up interni |
| Touch RST / INT | 47 / 48 | INT non usato (polling) |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| Pulsante pagina | 0 | tasto BOOT, attivo basso, pull-up esterno |
| USB D- / D+ | 19 / 20 | riservati, non riutilizzare |

---

## 2. Struttura dei componenti del BSP

```
boards/ESP32_S3_TOUCH_LCD_1_47/
├── board_config.cmake            # Board selection, forced options, sdkconfig defaults
├── flash_params.json             # esptool parameters (esp32s3, dio, 80m)
├── partitions_16mb.csv           # Dual OTA + flashfs (no factory)
├── sdkconfig.16mb.psram.wifi     # Main sdkconfig defaults
├── sdkconfig.usb_cdc_device      # Added when USB_CDC_DEVICE_SERVICE=ON
├── build_scripts/
│   ├── build_one.py              # CLI: build one variant
│   ├── common.py                 # Build pipeline (same layout as the other boards)
│   └── variants.py               # Variant matrix (one variant)
└── components/bsp/
    ├── CMakeLists.txt            # REQUIRES disp_jd9853, touch_axs5106, lvgl, esp_driver_i2c...
    ├── board_config.h            # Pins, LCD geometry, SD, UART, touch constants
    ├── board_init.c / .h         # board_init(), LVGL setup, bring-up test
    ├── lv_conf.h                 # LVGL 9.6 configuration of the small UI tier
    ├── sd_def.h                  # esp3dSdConfig (SDIO 4-bit)
    ├── serial_def.h              # extern esp3dSerialConfig
    └── tasks_def.h               # Task stacks, priorities, cores, buffer sizes
```

`board_init.h` espone l'interfaccia BSP comune: `board_init()`, `board_get_name()` (`"ESP32-S3-Touch-LCD-1.47"`), `board_get_version()` (`"v1.0"`) e, nelle build con UI piccola, `get_lvgl_display()` / `get_lvgl_lock()` usate da `main/display/small_ui/`.

---

## 3. Configurazione della build (`board_config.cmake`)

Attiva quando l'opzione radice `ESP32_S3_TOUCH_LCD_1_47` è ON:

| Impostazione | Valore | Motivo |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | l'USB-C è sui pin nativi e questi sono liberi: opzione attivata esplicitamente e verificata da `cmake/sanity_check.cmake` |
| `EXTRA_COMPONENT_DIRS` | `+ hardware/drivers_usb_device` quando `USB_CDC_DEVICE_SERVICE=ON` | componente driver TinyUSB |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi` (+ `sdkconfig.usb_cdc_device`) | applicato solo alla prima configurazione (non esiste ancora `build/sdkconfig`): cambiare `USB_CDC_DEVICE_SERVICE` richiede una directory di build pulita |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`, `UI_TIER=SMALL` | dashboard del livello UI piccola |
| idem, con `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | il test gestisce il LCD e il touch senza LVGL; viene aggiunto `-DBOARD_DISPLAY_TEST=1` |
| `BUZZER_SERVICE` | `OFF` | nessun buzzer |
| `USB_SERIAL_SERVICE` | `OFF` | l'USB-C va a un PC: nessun host USB |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | nessun controllo fisico (il pulsante pagina è letto dalla stessa UI piccola) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | resta in WiFi STA quando la connessione fallisce (nessun fallback AP) |

---

## 4. Inizializzazione della scheda

`board_init()` sceglie uno di tre percorsi in fase di compilazione e restituisce sempre `ESP_OK`: un errore del display non deve mai fermare il resto del firmware (WiFi, link CNC e USB devono continuare a funzionare).

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|sì| TEST["display_test_start()\ntask di test LCD + touch, senza LVGL"]
    T -->|no| S{"ESP3D_UI_SMALL?"}
    S -->|sì| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|no| HL["headless: solo log"]
    UI -->|"fallimento"| NOUI["UI resta disattivata\nget_lvgl_display() restituisce NULL"]
    TEST --> OK["restituisce ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. Display e LVGL

`init_display_and_lvgl()` (solo nelle build con UI piccola):

1. `jd9853_spi_configure()` con `SPI2_HOST`, 40 MHz (`LCD_SPI_CLOCK_HZ`, valore conservativo: la demo Waveshare funziona a 80 MHz), DMA automatico, retroilluminazione GPIO46 attiva alta, `SPI_JD9853_ORIENTATION_PORTRAIT`, `invert_colors = true`, `col_offset = 34`, ordine RGB. `max_transfer_sz` = un buffer LVGL.
2. `lv_init()`, `lv_display_create(172, 320)`.
3. **Un** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` di `2 × 172 × 20 × 2` byte (2 × 6880 byte), diviso in due buffer di rendering parziale (`LCD_BUFFER_LINES_NB = 20`). In caso di errore vengono registrati il totale libero e il blocco libero più grande e il display viene eliminato.
4. Callback di flush: `lv_draw_sw_rgb565_swap()` (RGB565 passa MSB per primo su SPI) e poi `esp_lcd_panel_draw_bitmap()`. La callback SPI `on_color_trans_done` chiama `lv_display_flush_ready()`.
5. Tick periodico `esp_timer` di `LVGL_TICK_PERIOD_MS` (20 ms).
6. Touch (sezione 6). Un errore del touch mantiene il display ("display only").

Il task LVGL stesso (`tftUI`, core 1) e le pagine della dashboard appartengono a `main/display/small_ui/` (`ESP3DSmallUi`). La UI piccola legge il tasto BOOT (`UI_PAGE_BUTTON_PIN`, GPIO0) per cambiare pagina.

`components/bsp/lv_conf.h` è la configurazione del livello UI piccola (font Montserrat integrati, `LV_MEM_SIZE` ridotta); `CONFIG_LV_CONF_SKIP=n` nello sdkconfig la mantiene in effetto con LVGL 9.6.

---

## 6. Touch

`init_touch()` crea esso stesso il bus I²C con la nuova API (`i2c_new_master_bus()`, porta 0, SDA 42, SCL 41, pull-up interni, filtro glitch 7) e passa l'handle a `touch_axs5106_configure()`:

| Campo | Valore |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT` (`0x63`) |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false` (mappatura in verticale confermata sull'hardware: solo X specchiato) |
| `x_max` / `y_max` | 172 / 320 |

In caso di successo viene registrato un dispositivo di puntamento LVGL (`touch_read_cb()` → `touch_axs5106_read()`, polling, pin INT non usato). La dashboard attuale è in sola lettura e non ha widget touch: il dispositivo di puntamento è pronto per usi futuri.

Poiché questa scheda usa la nuova API master I²C, nessun componente precedente `driver/i2c.h` può essere collegato nello stesso firmware (vedi [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)).

---

## 7. Test di avvio del display (`BOARD_DISPLAY_TEST`)

Un test hardware dei driver del LCD e del touch, eseguito da `board_init()` senza LVGL (opzione radice `OPTION(BOARD_DISPLAY_TEST)`; non ha più una variante di build da quando è stata completata la validazione hardware). I buffer sono in RAM interna statica (buffer di riempimento `172 × 20` pixel, buffer di punti 4 × 4); i colori sono byte-swapped come nel percorso LVGL.

| Passo | Schermata | Verifiche |
|---|---|---|
| 1 | Rosso, verde, blu, bianco a schermo intero (1 s ciascuno) | colori, inversione |
| 2 | Bordo nero, bordi bianchi a sinistra/destra, banda rossa di 10 righe in alto, banda blu di 10 righe in basso | offset di colonna di 34 px, offset verticale (una riga a capo del colore dell'altra banda). Gli angoli arrotondati del vetro nascondono i pixel agli angoli: è normale |
| 3 | Quadrato centrale 30 × 30, verde se il controller touch ha risposto, rosso altrimenti | cablaggio del touch |
| 4 | Ogni tocco disegna un punto bianco 4 × 4 | mappatura del touch rispetto al display |

Il task di test (`disp_test`, 3072 byte, priorità 1) attende 50 ms prima di riempire di nuovo il buffer condiviso, perché i trasferimenti vengono messi in coda in modo asincrono (una schermata intera a 40 MHz richiede circa 25 ms).

---

## 8. Struttura dei task FreeRTOS

Da `components/bsp/tasks_def.h`:

| Task | Stack (byte) | Priorità | Core |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI` (task LVGL della UI piccola) | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task` (UART0) | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task` (client di comandi USB CDC) | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| Task socket / WebSocket (se abilitati) | 4096 / 8192 | 5 | 0 |
| Server HTTP | 8192 | (ESP-IDF) | |

Altri valori: `STREAM_CHUNK_SIZE` 8192 (PSRAM da 8 MB), `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512, lettura/scrittura dell'upload HTTP 4096 (PSRAM). Il task TinyUSB esegue sul core 0 (`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`).

---

## 9. Struttura delle partizioni flash

`partitions_16mb.csv`, tabella delle partizioni a `0xC000` (`CONFIG_PARTITION_TABLE_OFFSET=0xC000`, area bootloader di 48 KB):

| Nome | Tipo | Offset | Dimensione |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

La riga `factory` (`0xFA0000`, 384 KB) è commentata: su questa scheda non c'è app di fabbrica. Nessuna partizione `ui_resources`: la UI piccola usa solo i font e i simboli integrati in LVGL.

---

## 10. File sdkconfig

**`sdkconfig.16mb.psram.wifi`** (valori predefiniti principali):

- Flash 16 MB QIO, CPU a 240 MHz, `-Os`, eccezioni C++.
- PSRAM 8 MB octal a 80 MHz, malloc dalla PSRAM (interna sotto i 4096 byte), buffer WiFi / lwIP nella PSRAM. `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` non sono impostati (vincolo di compatibilità IRAM a 16 KB).
- ISR in IRAM: UART mantenuta; SPI master / slave, lock del bus SPI e ISR GPTimer spostati fuori dall'IRAM (il bus SPI del LCD funziona anche senza, verificato con il test di bring-up).
- `CONFIG_LV_CONF_SKIP=n` (usa il `lv_conf.h` della scheda).
- Server HTTPS e supporto WebSocket, `HTTPD_MAX_REQ_HDR_LEN` 1024.
- Console su UART0, console secondaria su USB-Serial-JTAG (flash / monitoraggio via USB quando TinyUSB non è installato).
- `LWIP_SNTP_MAX_SERVERS=3`, `FATFS_LFN_STACK`, `FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4` (host gcode), livello di log NONE come predefinito con VERBOSE compilato.

**`sdkconfig.usb_cdc_device`** (aggiunto quando `USB_CDC_DEVICE_SERVICE=ON`):

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`: quando TinyUSB possiede il PHY USB, l'output di USB-Serial-JTAG non avrebbe alcuna destinazione. La console non passa mai a una porta CDC di TinyUSB.
- TinyUSB: `CDC_COUNT=2` (CDC #0 comandi, CDC #1 log), buffer RX / TX di 512 byte, stringhe `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`, VID Espressif e PID TinyUSB predefiniti, task sul core 0.

Con TinyUSB installato, l'auto-reset di esptool via USB non è più disponibile: il flash richiede BOOT + RESET (vedi [usb_cdc_device](usb_cdc_device.md)).

---

## 11. Script di build e variante

`build_scripts/` segue la struttura delle altre schede (`build_one.py`, `common.py`, `variants.py`, vedi ad esempio [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)). `common.py` chiama la configurazione di build `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`.

| Variante | Directory di build | Opzioni attivate |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`, `MEMORY_16_MB`, `PSRAM_8_MB`, `TARGET_FW_FLUIDNC`, `SERIAL_SERVICE`, `USB_CDC_DEVICE_SERVICE`, `WIFI_SERVICE`, `DISABLE_SERIAL_AUTHENTICATION`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `WEB_SERVICES`, `WEBUI_SERVER`, `UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`: nessuna build di fabbrica.

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. Differenze rispetto a ESP32-S3-LCD-1.47B

| | ESP32-S3-Touch-LCD-1.47 (questa scheda) | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| Controller LCD | JD9853 (`disp_jd9853`, driver del pannello proprio) | ST7789 (`disp_st7789`, driver del pannello ESP-IDF) |
| Touch | AXS5106L | nessuno |
| Pin LCD (SCLK/MOSI/CS/DC/RST/BL) | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| Pin SD (CMD/CLK/D0-D3) | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| Nome host | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

Tutto il resto (SoC, flash, partizioni, UART, pulsante pagina, collegamenti LVGL, task, variante, dispositivo USB CDC) è uguale.

---

## Documentazione correlata

- [Board_Support_Packages](Board_Support_Packages.md) — tutte le schede
- [display_spi_drivers](display_spi_drivers.md) — driver JD9853
- [touch_drivers](touch_drivers.md) — driver AXS5106L
- [usb_cdc_device](usb_cdc_device.md) — client e driver USB CDC device nativo
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — Livello UI piccolo
- [Architettura dei driver display](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Strategia della dashboard display e dei livelli UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [Studio del client USB CDC device](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [Migrazione della nuova API I²C](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Vincoli di memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
