---
title: "Pacchetti di supporto delle schede"
---

# Pacchetti di supporto delle schede

## Panoramica

Il super-modulo **Board Support Packages** raggruppa tutto ciò che si trova sotto `boards/`: gli adattamenti per singola scheda che permettono a un unico codebase firmware di funzionare su 18 target hardware diversi, dai bridge WiFi-seriale headless e dai display di stato da 1,47" alle pulsantiera complete con touchscreen.

Ogni directory di scheda segue una struttura comune a tre livelli:

- **`components/bsp/`** — l'astrazione hardware consumata dal firmware principale: `board_init.c` / `board_config.h` implementano un'interfaccia C comune (configurazione del pannello display, configurazione di LVGL, registrazione degli input touch/pulsante/encoder, gestione della retroilluminazione e dell'attività) così che il livello applicativo non tocchi mai l'hardware direttamente.
- **`Factory/`** — un'applicazione di recupero autonoma flashata in una partizione `factory` dedicata. Può avviare le partizioni OTA, flashare il firmware `esp3dfw.bin` e `ui_resources.bin` da una scheda SD e ripristinare `otadata`, così un aggiornamento fallito esegue sempre un rollback in sicurezza. È volutamente minimale (driver C autonomi, nessun LVGL, nessun framework esp3d).
- **`build_scripts/`** — strumenti Python (`build_one.py`, `variants.py`, `common.py`) che assemblano le varianti di firmware per ogni scheda (dimensione della flash, opzioni di trasporto) e producono pacchetti flashabili.

> **Super-moduli correlati:**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — i driver condivisi per display/touch/input che i BSP configurano
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) — strumenti di tutto il repository (gli script di build delle schede seguono gli stessi pattern)

---

## Panoramica dell'architettura

```mermaid
flowchart TD
    APP["Firmware principale\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - interfaccia C comune"]
    HAL["Hardware Peripheral Drivers\n(display / touch / input / bus)"]
    FACT["Factory recovery app\n(partizione factory)"]
    BL["Bootloader personalizzato\n(backup otadata → voce di recupero)"]
    BUILD["build_scripts\nBuilder di varianti Python"]

    APP --> BSP --> HAL
    BL -->|"pulsante di recupero premuto all'avvio"| FACT
    FACT -->|"flash di esp3dfw.bin / ui_resources.bin da SD"| APP
    BUILD -.->|"assembla e impacchetta"| APP
    BUILD -.-> FACT
```

### Schede supportate

**Pulsantiera complete (display + touch + controlli fisici)**

| Scheda | Display | Bus | Touch | Input extra |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 pulsanti, encoder rotativo, switch a 4 posizioni, potenziometro, buzzer |

**Schede con display + touch (input solo touch)**

| Scheda | Display | Bus | Touch |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | capacitivo |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 resistivo |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 capacitivo |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 resistivo |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB parallelo | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB parallelo | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB parallelo | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB parallelo | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB parallelo | capacitivo (SD CS tramite espander CH422G) |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06 (+ espander IO TCA9554) |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**Piccoli display di stato (livello Small UI, ESP32-S3, flash da 16 MB + PSRAM)**

| Scheda | Display | Touch | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320, SPI | AXS5106L | Dashboard di sola lettura base (`UI_TIER=SMALL`, vedi [UI_Framework_&_Screens](UI_Framework_and_Screens.md)) |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320, SPI | nessuno (tasto BOOT = tasto pagina) | Stessa dashboard base |

Entrambe le schede: scheda SD su SDIO a 4 bit, USB nativa con il client device USB CDC ([usb_cdc_device](usb_cdc_device.md), `sdkconfig.usb_cdc_device`), una variante di build (`16mb_wifi_fluidnc`), nessuna factory app. Un'opzione `BOARD_DISPLAY_TEST` esegue un test di avvio hardware del LCD (e del touch) da `board_init()` invece dell'UI.

**Bridge headless (nessun display, nessun LVGL)**

| Scheda | Ruolo |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | Bridge WiFi-seriale minimale tra un controller CNC (UART) e un'interfaccia web remota |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3, flash da 16 MB / PSRAM da 8 MB) | Bridge CNC WiFi con streaming della fotocamera opzionale, USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | Modulo bridge WiFi; il BSP è uno stub minimale che soddisfa l'interfaccia comune |

---

## Il pattern Factory / Recovery

Tutte le schede con display includono uno stack di recupero con due varianti di complessità crescente:

1. **Factory app semplice** (maggior parte delle schede): un menu autonomo guidato dal touch (o dai pulsanti) che flasha il firmware e le risorse UI dalla scheda SD e gestisce la selezione della partizione OTA — vedi ad esempio [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md).
2. **Bootloader personalizzato + factory app** ([pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)): tenere premuto un pulsante all'avvio fa sì che il bootloader esegua il backup di `otadata` su un settore flash grezzo, lo cancelli e salti alla partizione factory; la factory app ripristina `otadata` all'uscita, quindi un'interruzione di corrente durante il recupero non può mai rendere il dispositivo inutilizzabile.

Le schede con display RGB parallelo necessitano inoltre di protezioni `bsp_accessFs` / `bsp_releaseFs` per arbitrare l'accesso alla scheda SD rispetto al display sul bus condiviso; le schede con display SPI (ad es. pibot) no.

Le due schede da 1,47" non hanno una factory app (`FACTORY_VARIANTS = {}` nel loro `variants.py`).

Layout da 8 MB di PiBot dalla versione a14: due slot OTA da 3 MB (`app0` 0x20000, `app1` 0x320000), `ui_resources` da 256 KB a 0x620000, `flashfs` a 0x660000; l'immagine factory viene flashata a 0x780000 (vedi [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)).

---

## Sistema di build

Ogni scheda include un pacchetto `build_scripts/` (`build_one.py`, `common.py`, `variants.py`) che guida `idf.py` attraverso la matrice di varianti della scheda — dimensione della flash (4/8/16 MB), trasporto (seriale, seriale BT, BLE) e firmware di destinazione (FluidNC / grblHAL / grbl) — e poi assembla i pacchetti flashabili. La logica condivisa (pulizia delle directory di build, report sulle dimensioni, mappe di flash, directory dell'installer) risiede nel `common.py` di ogni scheda, rispecchiando gli strumenti di tutto il repository documentati in [tools_build_scripts](tools_build_scripts.md).

---

## Modifiche di configurazione trasversali alle schede (a14)

- **LVGL 9.6**: il suo Kconfig imposta `LV_CONF_SKIP` a `y` come valore predefinito, il che ignorerebbe il `components/bsp/lv_conf.h` ottimizzato di ogni scheda (`LV_MEM_SIZE`, insieme di funzionalità dimensionato sul budget di DRAM della scheda) e tornerebbe ai valori predefiniti molto più grandi di LVGL. Il `sdkconfig.*` principale di ogni scheda con display imposta `CONFIG_LV_CONF_SKIP=n` (le schede headless non hanno LVGL).
- **Stack del task di eventi di sistema** aumentato da 2048 a 3072 byte nei file `sdkconfig` WiFi (PiBot, dlc32_max_lcd).
- **`postbuild.cmake` della factory**: `app` dipende ora dalla sub-build `bootloader`, perché lo step di post-build copia `bootloader.bin` e una build pulita potrebbe eseguire prima la copia e fallire.

---

## Mappa dei moduli

- **Piccoli display di stato:** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **Bridge headless:** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **Schede con display ESP32:** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **Schede con display ESP32-S3:** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0:** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Factory app (per scheda):** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## Documenti di design (repository)

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
