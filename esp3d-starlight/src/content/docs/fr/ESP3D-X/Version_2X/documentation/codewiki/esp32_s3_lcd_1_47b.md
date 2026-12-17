---
title: "ESP32-S3-LCD-1.47B — Package de support de carte"
---

# ESP32-S3-LCD-1.47B — Package de support de carte

Le BSP **ESP32_S3_LCD_1_47B** cible la Waveshare ESP32-S3-LCD-1.47B : un ESP32-S3R8 (8 Mo de PSRAM octal) avec une flash W25Q128 de 16 Mo, une dalle IPS de 1,47" 172 × 320 pilotée par un contrôleur **ST7789** en SPI, **pas de tactile**, un emplacement de carte TF câblé en mode SDIO 4 bits et un connecteur USB-C natif (GPIO19/20).

C'est la version sans tactile de l'[ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) et elle partage toute son architecture logicielle : tableau de bord du niveau d'interface Small (`UI_TIER=SMALL`, `main/display/small_ui/`), lien CNC sur UART0, WiFi pour les services distants, USB natif en rôle device (client de commandes USB CDC, voir [usb_cdc_device](usb_cdc_device.md)). Cette page liste ce qui diffère ; les parties communes (câblage LVGL, tâches, partitions, sdkconfig, variante) sont décrites sur la page de la carte sœur.

Le BSP se trouve sous `boards/ESP32_S3_LCD_1_47B/`. Il utilise le pilote partagé `disp_st7789` ([display_spi_drivers](display_spi_drivers.md)).

---

## 1. Spécifications matérielles

| Élément | Valeur |
|---|---|
| SoC | ESP32-S3R8 (8 Mo de PSRAM octal sur GPIO35-37) |
| Flash | W25Q128, 16 Mo (`MEMORY_16_MB` obligatoire) |
| Écran | IPS 1,47" 172 × 320, ST7789, SPI (portrait), inversion des couleurs ON, zone visible à la colonne 34. La ligne 0 est du côté opposé au connecteur USB-C |
| Tactile | aucun |
| Carte SD | emplacement TF, SDIO 4 bits (slot SDMMC 1), 20 MHz (montage et listage confirmées sur le matériel le 2026-11-04 ; fréquences plus élevées non testées) |
| USB | USB-C natif sur GPIO19/20. VBUS alimente VSYS via la diode D1 : la carte ne peut pas alimenter un périphérique USB, donc pas de rôle hôte USB |
| Lien CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps |
| Boutons | BOOT (GPIO0, bouton de page du tableau de bord) et RESET |
| Non utilisé sur la carte | LED RGB (GPIO38) |
| Application usine | aucune |

**Sources des broches.** `board_config.h` a été écrit à partir du schéma Waveshare (`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`, qui ne nomme pas le contrôleur LCD) et du pinmap de la carte de l'utilisateur (2026-10-31). Les deux concordent pour les lignes de données / de contrôle du LCD et la carte SD, mais le rétroéclairage est en **GPIO48**, et non le GPIO46 du schéma (GPIO46 ne l'allume pas). Le schéma correspond peut-être à une autre révision, ses autres éléments (IMU QMI8658 sur GPIO47/48, ADC de batterie) ne sont donc pas fiables et ne sont pas utilisés. Les broches, les couleurs, l'inversion, le décalage de 34 px et le rétroéclairage ont été confirmés sur le matériel avec le test de mise en route du 2026-11-04.

### Brochage GPIO

| Fonction | GPIO | Remarques |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | pas de MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| Rétroéclairage LCD | 48 | actif haut, compatible PWM (piloté comme une simple GPIO) |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| Bouton de page | 0 | touche BOOT, actif bas |
| USB D- / D+ | 19 / 20 | réservé, ne jamais réutiliser |

---

## 2. Structure des composants du BSP

Mêmes fichiers que sur la carte sœur (voir [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-structure-des-composants-du-bsp)). Différences :

- `components/bsp/CMakeLists.txt` requiert `disp_st7789` (pas de `touch_axs5106`, pas de `esp_driver_i2c`).
- `board_config.h` ne contient aucune constante `TOUCH_*`.
- `board_get_name()` renvoie `"ESP32-S3-LCD-1.47B"`, `board_get_version()` `"v1.0"`.

---

## 3. Configuration de build (`board_config.cmake`)

Identique à la carte sœur, sauf :

| Réglage | Valeur |
|---|---|
| Option racine | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON` (`UI_TIER=SMALL`), `OFF` avec `BOARD_DISPLAY_TEST` |
| `TFT_TOUCH_SERVICE` | toujours `OFF` (pas de tactile) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`, `USB_SERIAL_SERVICE=OFF` (VBUS ne peut pas être alimenté), `BUZZER_SERVICE=OFF`, aucune commande matérielle, `ESP3D_FALLBACK_MODE="1"`, les valeurs par défaut de sdkconfig sont appliquées uniquement lors de la première configuration.

---

## 4. Initialisation de la carte et LVGL

`board_init()` a les trois mêmes chemins (test d'affichage / petite interface / headless) et renvoie toujours `ESP_OK`. `init_display_and_lvgl()` suit la séquence de la carte sœur, sans la partie tactile :

1. `st7789_spi_configure()` : `SPI2_HOST`, 40 MHz, DMA automatique, rétroéclairage GPIO48 actif haut, `SPI_ST7789_ORIENTATION_PORTRAIT`, `invert_colors = true` (dalle IPS : le ST7789 a besoin de l'inversion ON pour de vraies couleurs), `col_offset = 34`, ordre RGB.
2. `lv_init()`, `lv_display_create(172, 320)`, une allocation DMA interne divisée en deux tampons partiels de 20 lignes (2 × 6880 octets), permutation d'octets RGB565 dans le callback de flush, `on_color_trans_done` → `lv_display_flush_ready()`, tick `esp_timer` de 20 ms.

Aucun périphérique d'entrée LVGL n'est enregistré : le tableau de bord est piloté uniquement par la touche BOOT (`UI_PAGE_BUTTON_PIN`, lue par `main/display/small_ui/`).

---

## 5. Test de mise en route de l'affichage (`BOARD_DISPLAY_TEST`)

Même principe que sur la carte sœur, partie affichage uniquement :

1. Rouge, vert, bleu, blanc plein écran (1 s chacun) : couleurs et inversion.
2. Noir, bords gauche/droit en blanc, bande rouge de 10 lignes en haut, bande bleue de 10 lignes en bas : décalage de 34 px et alignement vertical.

La tâche se supprime ensuite (pas de boucle tactile). Le test n'a plus de variante de build depuis la validation matérielle (2026-11-04).

---

## 6. Tâches, partitions, sdkconfig, variante

- **Tâches** (`tasks_def.h`) : mêmes valeurs que sur la carte sœur (`tftUI` 8192 / priorité 15 / cœur 1, client USB CDC 4096 / 5 / cœur 0, UART RX 4096 / 10 / cœur 0...).
- **Partitions** (`partitions_16mb.csv`) : identiques : `nvs`, `otadata`, `app0` / `app1` de 5,5 Mo chacune, `flashfs` de 4,5 Mo, ligne factory commentée, table à `0xC000`.
- **`sdkconfig.16mb.psram.wifi`** : identique, à part le chemin du fichier de partitions et le commentaire de la console (USB-Serial-JTAG comme console secondaire tant que TinyUSB n'est pas installé).
- **`sdkconfig.usb_cdc_device`** : identique (console secondaire NONE, TinyUSB avec 2 ports CDC).
- **Variante** (`build_scripts/variants.py`) : `16mb_wifi_fluidnc`, répertoire de build `build/s3_lcd_147b_16mb_wifi_fluidnc`, même jeu d'options que la carte sœur avec `ESP32_S3_LCD_1_47B=ON`. `common.py` nomme la configuration de build `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`. `FACTORY_VARIANTS = {}`.

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## Documentation associée

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — carte sœur (architecture partagée, description complète)
- [Board_Support_Packages](Board_Support_Packages.md) — toutes les cartes
- [display_spi_drivers](display_spi_drivers.md) — wrapper ST7789
- [usb_cdc_device](usb_cdc_device.md) — client device USB CDC natif et son pilote
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — niveau d'interface Small
- [Architecture du pilote d'affichage](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Stratégie du tableau de bord d'affichage et des niveaux d'interface](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
