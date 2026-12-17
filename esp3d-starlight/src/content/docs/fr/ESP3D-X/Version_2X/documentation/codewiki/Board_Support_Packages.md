---
title: "Paquets de support de carte"
---

# Paquets de support de carte

## Présentation générale

Le super-module des **paquets de support de carte** regroupe tout ce qui se trouve sous `boards/` — les adaptations par carte qui permettent à une seule base de code firmware de fonctionner sur 18 cibles matérielles différentes, des passerelles WiFi-série sans écran et des écrans d'état 1,47" aux boîtiers de commande tactiles complets.

Chaque répertoire de carte suit une structure commune à trois couches :

- **`components/bsp/`** — l'abstraction matérielle consommée par le firmware principal : `board_init.c` / `board_config.h` implémentent une interface C commune (configuration du panneau d'affichage, configuration de LVGL, enregistrement des entrées tactile/boutons/encodeur, gestion du rétroéclairage et de l'activité) afin que la couche applicative ne touche jamais directement au matériel.
- **`Factory/`** — une application de récupération autonome gravée dans une partition `factory` dédiée. Elle peut démarrer sur les partitions OTA, graver le firmware `esp3dfw.bin` et `ui_resources.bin` depuis une carte SD, et restaurer `otadata` pour qu'une mise à jour échouée revienne toujours en arrière sans risque. Elle est volontairement minimale (pilotes C autonomes, pas de LVGL, pas de framework esp3d).
- **`build_scripts/`** — des outils Python (`build_one.py`, `variants.py`, `common.py`) qui assemblent les variantes de firmware par carte (taille de flash, options de transport) et produisent des paquets gravables.

> **Super-modules associés :**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — les pilotes partagés d'affichage/tactile/entrées que configurent les BSP
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) — les outils à l'échelle du dépôt (les scripts de build des cartes suivent les mêmes schémas)

---

## Vue d'ensemble de l'architecture

```mermaid
flowchart TD
    APP["Firmware principal\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - interface C commune"]
    HAL["Pilotes périphériques matériels\n(affichage / tactile / saisie / bus)"]
    FACT["App de récupération d'usine\n(partition d'usine)"]
    BL["Bootloader personnalisé\n(sauvegarde otadata → entrée de récupération)"]
    BUILD["build_scripts\nGénérateur de variantes Python"]

    APP --> BSP --> HAL
    BL -->|"bouton de récupération maintenu au démarrage"| FACT
    FACT -->|"flasher esp3dfw.bin / ui_resources.bin depuis la SD"| APP
    BUILD -.->|"assembler & empaqueter"| APP
    BUILD -.-> FACT
```

### Cartes prises en charge

**Boîtiers de commande complets (écran + tactile + commandes physiques)**

| Carte | Écran | Bus | Tactile | Entrées supplémentaires |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 boutons, encodeur rotatif, commutateur 4 positions, potentiomètre, buzzer |

**Cartes écran + tactile (entrée uniquement tactile)**

| Carte | Écran | Bus | Tactile |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | capacitif |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 résistif |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 capacitif |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 résistif |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB parallèle | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB parallèle | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB parallèle | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB parallèle | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB parallèle | capacitif (SD CS via extenseur CH422G) |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06 (+ extenseur d'E/S TCA9554) |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**Petits écrans d'état (niveau Small UI, ESP32-S3, 16 MB de flash + PSRAM)**

| Carte | Écran | Tactile | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320, SPI | AXS5106L | Tableau de bord basique en lecture seule (`UI_TIER=SMALL`, voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md)) |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320, SPI | aucun (touche BOOT = bouton de page) | Même tableau de bord basique |

Les deux cartes : carte SD en SDIO 4 bits, USB natif avec le client de périphérique USB CDC ([usb_cdc_device](usb_cdc_device.md), `sdkconfig.usb_cdc_device`), une seule variante de build (`16mb_wifi_fluidnc`), aucune application factory. Une option `BOARD_DISPLAY_TEST` exécute un test de mise en route du matériel de l'écran LCD (et du tactile) depuis `board_init()` au lieu de l'interface.

**Passerelles sans écran (pas d'affichage, pas de LVGL)**

| Carte | Rôle |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | Passerelle WiFi-série minimale entre un contrôleur CNC (UART) et une interface web distante |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3, 16 MB de flash / 8 MB de PSRAM) | Passerelle CNC WiFi avec diffusion vidéo de caméra en option, USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | Module passerelle WiFi ; le BSP est un stub minimal qui satisfait l'interface commune |

---

## Le motif Factory / Recovery

Toutes les cartes avec écran livrent une pile de récupération avec deux variantes de complexité croissante :

1. **Application factory simple** (la plupart des cartes) : un menu autonome piloté par le tactile (ou par les boutons) qui grave le firmware et les ressources d'interface depuis la carte SD et gère la sélection de partition OTA — voir par exemple [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md).
2. **Bootloader personnalisé + application factory** ([pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)) : maintenir un bouton enfoncé au démarrage amène le bootloader à copier `otadata` dans un secteur brut de la flash, à l'effacer, puis à sauter vers la partition factory ; l'application factory restaure `otadata` à la sortie, de sorte qu'une coupure d'alimentation en pleine récupération ne peut jamais rendre l'appareil inutilisable.

Les cartes à écran RGB parallèle nécessitent en plus des gardes `bsp_accessFs` / `bsp_releaseFs` pour arbitrer l'accès à la carte SD par rapport à l'accès à l'écran sur le bus partagé ; les cartes à écran SPI (p. ex. pibot) n'en ont pas besoin.

Les deux cartes 1,47" n'ont pas d'application factory (`FACTORY_VARIANTS = {}` dans leur `variants.py`).

Disposition 8 MB de PiBot depuis a14 : deux slots OTA de 3 MB (`app0` 0x20000, `app1` 0x320000), `ui_resources` 256 KB à 0x620000, `flashfs` 0x660000 ; l'image factory est gravée à 0x780000 (voir [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)).

---

## Système de build

Chaque carte embarque un paquet `build_scripts/` (`build_one.py`, `common.py`, `variants.py`) qui pilote `idf.py` à travers la matrice de variantes de la carte — taille de flash (4/8/16 MB), transport (série, série BT, BLE) et firmware cible (FluidNC / grblHAL / grbl) — puis assemble les paquets gravables. La logique partagée (nettoyage des répertoires de build, rapports de taille, cartes de flash, répertoires d'installation) se trouve dans le `common.py` de chaque carte, à l'image des outils à l'échelle du dépôt documentés dans [tools_build_scripts](tools_build_scripts.md).

---

## Changements de configuration inter-cartes (a14)

- **LVGL 9.6** : ses valeurs Kconfig par défaut règlent `LV_CONF_SKIP` sur `y`, ce qui ignorerait le `components/bsp/lv_conf.h` ajusté de chaque carte (`LV_MEM_SIZE`, ensemble de fonctionnalités dimensionné selon le budget DRAM de la carte) et reviendrait aux valeurs par défaut bien plus importantes de LVGL. Le `sdkconfig.*` principal de chaque carte avec écran règle `CONFIG_LV_CONF_SKIP=n` (les cartes sans écran n'ont pas de LVGL).
- **Pile de la tâche d'événements système** portée de 2048 à 3072 octets dans les fichiers `sdkconfig` WiFi (PiBot, dlc32_max_lcd).
- **`postbuild.cmake` de la factory** : `app` dépend désormais du sous-build `bootloader`, car l'étape post-build copie `bootloader.bin` et un build propre pourrait exécuter la copie en premier et échouer.

---

## Cartographie des modules

- **Petits écrans d'état :** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **Passerelles sans écran :** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **Cartes d'affichage ESP32 :** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **Cartes d'affichage ESP32-S3 :** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0 :** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Applications factory (par carte) :** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## Documents de conception (dépôt)

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
