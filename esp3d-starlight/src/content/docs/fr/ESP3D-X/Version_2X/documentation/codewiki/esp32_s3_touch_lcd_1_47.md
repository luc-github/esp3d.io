---
title: "ESP32-S3-Touch-LCD-1.47 — Package de support de carte"
---

# ESP32-S3-Touch-LCD-1.47 — Package de support de carte

Le BSP **ESP32_S3_TOUCH_LCD_1_47** cible la Waveshare ESP32-S3-Touch-LCD-1.47 : un ESP32-S3R8 (PSRAM octal 8 MB) avec 16 MB de flash, un panneau IPS 1.47" 172 × 320 piloté par un contrôleur **JD9853** en SPI, un contrôleur tactile capacitif **AXS5106L** en I²C, un emplacement de carte TF câblé en mode SDIO 4 bits et un connecteur USB-C natif (GPIO19/20).

Elle fait partie des deux cartes à **petit écran d'état** (avec sa sœur [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)). Elles n'exécutent pas l'interface du boîtier de commande : avec `UI_TIER=SMALL`, le firmware construit le tableau de bord autonome en lecture seule de `main/display/small_ui/` (voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md)). Le lien CNC est UART0 ; le WiFi porte les services distants (WebUI, mDNS, SSDP) ; le port USB natif est un **périphérique** USB (client de commandes USB CDC, voir [usb_cdc_device](usb_cdc_device.md)).

Le BSP se trouve sous `boards/ESP32_S3_TOUCH_LCD_1_47/`. Il utilise les pilotes partagés `disp_jd9853` ([display_spi_drivers](display_spi_drivers.md)) et `touch_axs5106` ([touch_drivers](touch_drivers.md)).

---

## Table des matières

1. [Spécifications matérielles](#1-spécifications-matérielles)
2. [Structure des composants du BSP](#2-structure-des-composants-du-bsp)
3. [Configuration de build (`board_config.cmake`)](#3-configuration-de-build-board_configcmake)
4. [Initialisation de la carte](#4-initialisation-de-la-carte)
5. [Écran et LVGL](#5-écran-et-lvgl)
6. [Tactile](#6-tactile)
7. [Test de démarrage de l'écran (`BOARD_DISPLAY_TEST`)](#7-test-de-démarrage-de-lécran-board_display_test)
8. [Répartition des tâches FreeRTOS](#8-répartition-des-tâches-freertos)
9. [Répartition des partitions de flash](#9-répartition-des-partitions-de-flash)
10. [Fichiers sdkconfig](#10-fichiers-sdkconfig)
11. [Scripts de build et variante](#11-scripts-de-build-et-variante)
12. [Différences avec l'ESP32-S3-LCD-1.47B](#12-différences-avec-lesp32-s3-lcd-147b)

---

## 1. Spécifications matérielles

| Élément | Valeur |
|---|---|
| SoC | ESP32-S3R8 (double cœur, 240 MHz, PSRAM octal 8 MB sur GPIO35-37) |
| Flash | 16 MB (`MEMORY_16_MB` est obligatoire : sinon `board_config.cmake` s'arrête avec une erreur fatale) |
| Écran | IPS 1.47" 172 × 320, JD9853, SPI (portrait), inversion des couleurs ON, zone visible à la colonne 34 de la RAM du contrôleur de 240 colonnes |
| Tactile | AXS5106L, adresse I²C `0x63`, nouvelle API `driver/i2c_master.h` |
| Carte SD | Emplacement TF, SDIO 4 bits (slot SDMMC 1), 20 MHz, aucune broche de détection de carte |
| USB | USB-C natif sur GPIO19 (D-) / GPIO20 (D+), rôle périphérique USB uniquement (pas d'hôte USB OTG) |
| Lien CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps (également la console principale) |
| Boutons | BOOT (GPIO0, utilisé comme bouton de changement de page du tableau de bord une fois le démarrage terminé) et RESET |
| Buzzer, encodeur, interrupteur, potentiomètre | aucun |
| Application factory | aucune |

Sources citées dans `board_config.h` : la définition des broches Waveshare et l'environnement PlatformIO ESP3D 3.x `waveshare_s3_touch_lcd147`. Les broches LCD, les couleurs, l'inversion, le décalage de colonne, l'alignement vertical, le câblage du tactile et le mapping tactile en mode portrait ont été confirmés sur le matériel le 2026-10-31 avec le test de démarrage.

### Brochage GPIO

| Fonction | GPIO | Remarques |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | pas de MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| Rétroéclairage LCD | 46 | actif à l'état haut, GPIO simple (on/off) |
| Tactile SDA / SCL | 42 / 41 | Port I²C 0, 400 kHz, pull-up internes |
| Tactile RST / INT | 47 / 48 | INT n'est pas utilisé (interrogation) |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| Bouton de page | 0 | Touche BOOT, actif à l'état bas, pull-up externe |
| USB D- / D+ | 19 / 20 | réservé, ne jamais réutiliser |

---

## 2. Structure des composants du BSP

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

`board_init.h` expose l'interface BSP commune : `board_init()`, `board_get_name()` (`"ESP32-S3-Touch-LCD-1.47"`), `board_get_version()` (`"v1.0"`) et, dans les builds de l'interface compacte, `get_lvgl_display()` / `get_lvgl_lock()` utilisés par `main/display/small_ui/`.

---

## 3. Configuration de build (`board_config.cmake`)

Active lorsque l'option racine `ESP32_S3_TOUCH_LCD_1_47` est à ON :

| Réglage | Valeur | Pourquoi |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | l'USB-C est sur les broches natives et elles sont libres : opt-in vérifié par `cmake/sanity_check.cmake` |
| `EXTRA_COMPONENT_DIRS` | `+ hardware/drivers_usb_device` quand `USB_CDC_DEVICE_SERVICE=ON` | Composant de pilote TinyUSB |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi` (+ `sdkconfig.usb_cdc_device`) | appliqué uniquement lors de la première configuration (aucun `build/sdkconfig` encore) : basculer `USB_CDC_DEVICE_SERVICE` nécessite un répertoire de build propre |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`, `UI_TIER=SMALL` | tableau de bord du niveau d'interface compacte |
| idem, avec `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | le test pilote l'écran et le tactile sans LVGL ; `-DBOARD_DISPLAY_TEST=1` est ajouté |
| `BUZZER_SERVICE` | `OFF` | pas de buzzer |
| `USB_SERIAL_SERVICE` | `OFF` | l'USB-C est relié à un PC : pas d'hôte USB |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | aucune commande physique (le bouton de page est lu par l'interface compacte elle-même) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | reste en WiFi STA lorsque la connexion échoue (pas de repli en AP) |

---

## 4. Initialisation de la carte

`board_init()` choisit l'un des trois chemins à la compilation et renvoie toujours `ESP_OK` : un échec de l'écran ne doit jamais arrêter le reste du firmware (WiFi, lien CNC et USB doivent continuer à fonctionner).

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|oui| TEST["display_test_start()\nTâche de test LCD + tactile, sans LVGL"]
    T -->|non| S{"ESP3D_UI_SMALL?"}
    S -->|oui| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|non| HL["headless : journalisation seule"]
    UI -->|"échec"| NOUI["L'UI reste désactivée\nget_lvgl_display() renvoie NULL"]
    TEST --> OK["return ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. Écran et LVGL

`init_display_and_lvgl()` (builds de l'interface compacte uniquement) :

1. `jd9853_spi_configure()` avec `SPI2_HOST`, 40 MHz (`LCD_SPI_CLOCK_HZ`, valeur conservatrice : la démo Waveshare fonctionne à 80 MHz), DMA automatique, rétroéclairage GPIO46 actif à l'état haut, `SPI_JD9853_ORIENTATION_PORTRAIT`, `invert_colors = true`, `col_offset = 34`, ordre RGB. `max_transfer_sz` = un buffer LVGL.
2. `lv_init()`, `lv_display_create(172, 320)`.
3. **Un seul** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` de `2 × 172 × 20 × 2` octets (2 × 6880 octets), réparti en deux buffers de rendu partiels (`LCD_BUFFER_LINES_NB = 20`). En cas d'échec, la quantité totale libre et le plus grand bloc libre sont journalisés et l'écran est supprimé.
4. Callback de flush : `lv_draw_sw_rgb565_swap()` (le RGB565 passe avec le MSB en premier sur le SPI) puis `esp_lcd_panel_draw_bitmap()`. Le callback SPI `on_color_trans_done` appelle `lv_display_flush_ready()`.
5. Tick périodique `esp_timer` de `LVGL_TICK_PERIOD_MS` (20 ms).
6. Tactile (section 6). Un échec du tactile conserve l'écran (« display only »).

La tâche LVGL elle-même (`tftUI`, cœur 1) et les pages du tableau de bord appartiennent à `main/display/small_ui/` (`ESP3DSmallUi`). L'interface compacte lit la touche BOOT (`UI_PAGE_BUTTON_PIN`, GPIO0) pour changer de page.

`components/bsp/lv_conf.h` est la configuration du niveau d'interface compacte (polices Montserrat intégrées, `LV_MEM_SIZE` réduit) ; `CONFIG_LV_CONF_SKIP=n` dans le sdkconfig la maintient active avec LVGL 9.6.

---

## 6. Tactile

`init_touch()` crée lui-même le bus I²C avec la nouvelle API (`i2c_new_master_bus()`, port 0, SDA 42, SCL 41, pull-up internes, filtre anti-glitch 7) et transmet le handle à `touch_axs5106_configure()` :

| Champ | Valeur |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT` (`0x63`) |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false` (mapping portrait confirmé sur le matériel : X miroité uniquement) |
| `x_max` / `y_max` | 172 / 320 |

En cas de succès, un périphérique d'entrée pointeur LVGL est enregistré (`touch_read_cb()` → `touch_axs5106_read()`, en interrogation, broche INT non utilisée). Le tableau de bord actuel est en lecture seule et ne comporte aucun widget tactile : le périphérique pointeur est prêt pour un usage futur.

Comme cette carte utilise la nouvelle API maître I²C, aucun composant ancien `driver/i2c.h` ne doit être lié dans le même firmware (voir [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)).

---

## 7. Test de démarrage de l'écran (`BOARD_DISPLAY_TEST`)

Un test matériel des pilotes de l'écran et du tactile, exécuté depuis `board_init()` sans LVGL (`OPTION(BOARD_DISPLAY_TEST)` racine ; il n'a plus de variante de build depuis la validation matérielle). Les buffers sont en RAM interne statique (buffer de remplissage de `172 × 20` pixels, buffer de points de 4 × 4) ; les couleurs sont permutées octet par octet comme dans le chemin LVGL.

| Étape | Écran | Vérifications |
|---|---|---|
| 1 | Rouge, vert, bleu, blanc plein écran (1 s chacun) | couleurs, inversion |
| 2 | Noir, bords blancs à gauche et à droite, bande rouge de 10 lignes en haut, bande bleue de 10 lignes en bas | décalage de colonne de 34 px, décalage vertical (une ligne recadrée de la couleur de l'autre bande). Les coins arrondis de la vitre masquent les pixels des coins : normal |
| 3 | Carré central de 30 × 30, vert si le contrôleur tactile a répondu, rouge sinon | câblage du tactile |
| 4 | Chaque toucher dessine un point blanc de 4 × 4 | mapping tactile par rapport à l'écran |

La tâche de test (`disp_test`, 3072 octets, priorité 1) attend 50 ms avant de remplir à nouveau le buffer de remplissage partagé, car les transferts sont mis en file de manière asynchrone (un écran complet à 40 MHz prend environ 25 ms).

---

## 8. Répartition des tâches FreeRTOS

D'après `components/bsp/tasks_def.h` :

| Tâche | Stack (octets) | Priorité | Cœur |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI` (tâche LVGL de l'interface compacte) | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task` (UART0) | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task` (client de commandes USB CDC) | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| Tâches socket / WebSocket (si activées) | 4096 / 8192 | 5 | 0 |
| Serveur HTTP | 8192 | (ESP-IDF) | |

Autres valeurs : `STREAM_CHUNK_SIZE` 8192 (PSRAM 8 MB), `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512, lecture/écriture de l'upload HTTP 4096 (PSRAM). La tâche TinyUSB s'exécute sur le cœur 0 (`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`).

---

## 9. Répartition des partitions de flash

`partitions_16mb.csv`, table des partitions à `0xC000` (`CONFIG_PARTITION_TABLE_OFFSET=0xC000`, zone de bootloader de 48 KB) :

| Nom | Type | Offset | Taille |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

La ligne `factory` (`0xFA0000`, 384 KB) est commentée : il n'y a pas d'application factory sur cette carte. Aucune partition `ui_resources` : l'interface compacte n'utilise que les polices et les symboles intégrés à LVGL.

---

## 10. Fichiers sdkconfig

**`sdkconfig.16mb.psram.wifi`** (valeurs par défaut principales) :

- Flash 16 MB QIO, CPU à 240 MHz, `-Os`, exceptions C++.
- PSRAM 8 MB octal à 80 MHz, malloc depuis la PSRAM (interne en dessous de 4096 octets), tampons WiFi / lwIP dans la PSRAM. `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` ne sont pas définis (contrainte de compatibilité IRAM 16 KB).
- ISR dans l'IRAM : UART conservé ; SPI master / esclave, verrou de bus SPI et ISR GPTimer sortis de l'IRAM (le bus SPI du LCD fonctionne sans eux, validé par le test de mise en route).
- `CONFIG_LV_CONF_SKIP=n` (utilise le `lv_conf.h` de la carte).
- Serveur HTTPS et support WebSocket, `HTTPD_MAX_REQ_HDR_LEN` 1024.
- Console sur UART0, console secondaire sur USB-Serial-JTAG (programmation / surveillance via USB tant que TinyUSB n'est pas installé).
- `LWIP_SNTP_MAX_SERVERS=3`, `FATFS_LFN_STACK`, `FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4` (hôte gcode), niveau de log NONE par défaut avec VERBOSE compilé.

**`sdkconfig.usb_cdc_device`** (ajouté lorsque `USB_CDC_DEVICE_SERVICE=ON`) :

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` : une fois que TinyUSB possède le PHY USB, la sortie USB-Serial-JTAG n'irait nulle part. La console ne va jamais vers un port CDC TinyUSB.
- TinyUSB : `CDC_COUNT=2` (CDC #0 commandes, CDC #1 journaux), tampons RX / TX de 512 octets, chaînes `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`, VID Espressif et PID TinyUSB par défaut, tâche sur le cœur 0.

Lorsque TinyUSB est installé, le réarmement automatique d'esptool via USB disparaît : la programmation nécessite BOOT + RESET (voir [usb_cdc_device](usb_cdc_device.md)).

---

## 11. Scripts de build et variante

`build_scripts/` suit la structure des autres cartes (`build_one.py`, `common.py`, `variants.py`, voir par exemple [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)). `common.py` nomme la configuration de build `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`.

| Variante | Répertoire de build | Options activées |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`, `MEMORY_16_MB`, `PSRAM_8_MB`, `TARGET_FW_FLUIDNC`, `SERIAL_SERVICE`, `USB_CDC_DEVICE_SERVICE`, `WIFI_SERVICE`, `DISABLE_SERIAL_AUTHENTICATION`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `WEB_SERVICES`, `WEBUI_SERVER`, `UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}` : aucune build d'usine.

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. Différences avec l'ESP32-S3-LCD-1.47B

| | ESP32-S3-Touch-LCD-1.47 (cette carte) | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| Contrôleur LCD | JD9853 (`disp_jd9853`, pilote de panneau propre) | ST7789 (`disp_st7789`, pilote de panneau ESP-IDF) |
| Tactile | AXS5106L | aucun |
| Broches LCD (SCLK/MOSI/CS/DC/RST/BL) | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| Broches SD (CMD/CLK/D0-D3) | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| Nom d'hôte | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

Tout le reste (SoC, flash, partitions, UART, bouton de page, câblage LVGL, tâches, variante, périphérique USB CDC) est identique.

---

## Documentation associée

- [Board_Support_Packages](Board_Support_Packages.md) — toutes les cartes
- [display_spi_drivers](display_spi_drivers.md) — pilote JD9853
- [touch_drivers](touch_drivers.md) — pilote AXS5106L
- [usb_cdc_device](usb_cdc_device.md) — client et pilote USB CDC device natif
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — palier UI Small
- [Architecture des pilotes d'affichage](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Stratégie du tableau de bord d'affichage et des paliers UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [Étude du client USB CDC device](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [Migration vers la nouvelle API I²C](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Contraintes de mémoire](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
