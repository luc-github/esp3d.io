---
title: "ESP32-S3-LCD-1.47B — Board Support Package"
---

# ESP32-S3-LCD-1.47B — Board Support Package

Il BSP **ESP32_S3_LCD_1_47B** è destinato alla Waveshare ESP32-S3-LCD-1.47B: una scheda con ESP32-S3R8 (PSRAM octal da 8 MB), flash W25Q128 da 16 MB, un pannello IPS da 1.47" 172 × 320 controllato da un controller **ST7789** via SPI, **senza touch**, uno slot per scheda TF collegato in modalità SDIO a 4 bit e un connettore USB-C nativo (GPIO19/20).

È la variante senza touch della [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) e condivide con essa tutta la struttura software: dashboard del livello UI small (`UI_TIER=SMALL`, `main/display/small_ui/`), collegamento CNC su UART0, WiFi per i servizi remoti, USB nativo in ruolo device (client di comandi USB CDC, vedi [usb_cdc_device](usb_cdc_device.md)). Questa pagina elenca le differenze; le parti condivise (collegamenti LVGL, task, partizioni, sdkconfig, variante) sono descritte nella pagina della scheda gemella.

Il BSP si trova in `boards/ESP32_S3_LCD_1_47B/`. Usa il driver condiviso `disp_st7789` ([display_spi_drivers](display_spi_drivers.md)).

---

## 1. Specifiche hardware

| Voce | Valore |
|---|---|
| SoC | ESP32-S3R8 (PSRAM octal da 8 MB su GPIO35-37) |
| Flash | W25Q128, 16 MB (`MEMORY_16_MB` obbligatorio) |
| Display | 1.47" IPS 172 × 320, ST7789, SPI (verticale), inversione colori ON, area visibile alla colonna 34. La riga 0 è il lato opposto al connettore USB-C |
| Touch | nessuno |
| Scheda SD | Slot TF, SDIO a 4 bit (slot SDMMC 1), 20 MHz (montaggio ed elenco confermati sull'hardware il 2026-11-04; frequenze più elevate non testate) |
| USB | USB-C nativo su GPIO19/20. VBUS alimenta VSYS attraverso il diodo D1: la scheda non può alimentare un dispositivo USB, quindi non esiste il ruolo USB host |
| Collegamento CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps |
| Pulsanti | BOOT (GPIO0, pulsante della pagina della dashboard) e RESET |
| Non utilizzato sulla scheda | LED RGB (GPIO38) |
| App di fabbrica | nessuna |

**Origine dei pin.** `board_config.h` è stato scritto a partire dallo schema elettrico Waveshare (`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`, che non indica il nome del controller LCD) e dalla mappa dei pin della scheda fornita dall'utente (2026-10-31). Entrambi concordano sulle linee di dati/controllo del LCD e sulla scheda SD, ma la retroilluminazione è su **GPIO48**, non sul GPIO46 dello schema (GPIO46 non la accende). Lo schema potrebbe riferirsi a un'altra revisione, quindi le sue altre parti (IMU QMI8658 su GPIO47/48, ADC della batteria) non sono affidabili e non vengono usate. Pin, colori, inversione, offset di 34 px e retroilluminazione sono stati confermati sull'hardware con il test di avvio del 2026-11-04.

### Pinout GPIO

| Funzione | GPIO | Note |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | nessun MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| Retroilluminazione LCD | 48 | attiva ad alto livello, compatibile PWM (usata come GPIO semplice) |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| Pulsante pagina | 0 | tasto BOOT, attivo a livello basso |
| USB D- / D+ | 19 / 20 | riservati, non riutilizzare |

---

## 2. Struttura dei componenti del BSP

Stessi file della scheda gemella (vedi [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)). Differenze:

- `components/bsp/CMakeLists.txt` richiede `disp_st7789` (niente `touch_axs5106`, niente `esp_driver_i2c`).
- `board_config.h` non ha costanti `TOUCH_*`.
- `board_get_name()` restituisce `"ESP32-S3-LCD-1.47B"`, `board_get_version()` `"v1.0"`.

---

## 3. Configurazione della build (`board_config.cmake`)

Uguale a quella della scheda gemella, tranne:

| Impostazione | Valore |
|---|---|
| Opzione radice | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON` (`UI_TIER=SMALL`), `OFF` con `BOARD_DISPLAY_TEST` |
| `TFT_TOUCH_SERVICE` | sempre `OFF` (nessun touch) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`, `USB_SERIAL_SERVICE=OFF` (VBUS non può essere alimentato), `BUZZER_SERVICE=OFF`, nessun controllo hardware, `ESP3D_FALLBACK_MODE="1"`, i valori predefiniti di sdkconfig vengono applicati solo alla prima configurazione.

---

## 4. Inizializzazione della scheda e LVGL

`board_init()` ha gli stessi tre percorsi (test del display / UI small / headless) e restituisce sempre `ESP_OK`. `init_display_and_lvgl()` è la sequenza della scheda gemella senza la parte touch:

1. `st7789_spi_configure()`: `SPI2_HOST`, 40 MHz, DMA automatico, retroilluminazione GPIO48 attiva ad alto livello, `SPI_ST7789_ORIENTATION_PORTRAIT`, `invert_colors = true` (pannello IPS: il ST7789 richiede l'inversione ON per colori reali), `col_offset = 34`, ordine RGB.
2. `lv_init()`, `lv_display_create(172, 320)`, una allocazione DMA interna divisa in due buffer parziali da 20 righe (2 × 6880 byte), byte swap RGB565 nella callback di flush, `on_color_trans_done` → `lv_display_flush_ready()`, tick `esp_timer` di 20 ms.

Nessun dispositivo di input LVGL viene registrato: la dashboard è gestita solo dal tasto BOOT (`UI_PAGE_BUTTON_PIN`, letto da `main/display/small_ui/`).

---

## 5. Test di avvio del display (`BOARD_DISPLAY_TEST`)

Stesso schema della scheda gemella, solo la parte display:

1. Rosso, verde, blu e bianco a schermo intero (1 s ciascuno): colori e inversione.
2. Nero, bordi bianchi a sinistra/destra, banda rossa di 10 righe in alto, banda blu di 10 righe in basso: offset di 34 px e allineamento verticale.

Il task si elimina quindi da solo (nessun loop touch). Dal momento della convalida dell'hardware (2026-11-04) il test non ha più una variante di build.

---

## 6. Task, partizioni, sdkconfig, variante

- **Task** (`tasks_def.h`): stessi valori della scheda gemella (`tftUI` 8192 / priorità 15 / core 1, client USB CDC 4096 / 5 / core 0, UART RX 4096 / 10 / core 0...).
- **Partizioni** (`partitions_16mb.csv`): identiche: `nvs`, `otadata`, `app0` / `app1` da 5,5 MB ciascuna, `flashfs` da 4,5 MB, riga factory commentata, tabella a `0xC000`.
- **`sdkconfig.16mb.psram.wifi`**: identico, tranne il percorso del file delle partizioni e il commento sulla console (USB-Serial-JTAG come console secondaria finché TinyUSB non è installato).
- **`sdkconfig.usb_cdc_device`**: identico (console secondaria NONE, TinyUSB 2 porte CDC).
- **Variante** (`build_scripts/variants.py`): `16mb_wifi_fluidnc`, directory di build `build/s3_lcd_147b_16mb_wifi_fluidnc`, stesso insieme di opzioni della scheda gemella con `ESP32_S3_LCD_1_47B=ON`. `common.py` chiama la configurazione di build `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`. `FACTORY_VARIANTS = {}`.

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## Documentazione correlata

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — scheda gemella (struttura condivisa, descrizione completa)
- [Board_Support_Packages](Board_Support_Packages.md) — tutte le schede
- [display_spi_drivers](display_spi_drivers.md) — wrapper ST7789
- [usb_cdc_device](usb_cdc_device.md) — client e driver USB CDC device nativo
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — livello UI Small
- [Architettura dei driver del display](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Dashboard del display e strategia dei livelli UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
