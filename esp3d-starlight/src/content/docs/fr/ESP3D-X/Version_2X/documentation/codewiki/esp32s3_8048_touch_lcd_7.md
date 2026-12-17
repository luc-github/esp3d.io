---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8048_touch_lcd_7

## Introduction

Le module `esp32s3_8048_touch_lcd_7` est le Board Support Package (BSP) d'une carte LCD tactile capacitive de 7 pouces 800×480 basée sur ESP32-S3. Il fournit toute l'initialisation au niveau matériel et les outils de récupération nécessaires pour exécuter le firmware du boîtier de commande ESP3D-TFT sur cette variante matérielle spécifique.

Contrairement aux cartes qui utilisent des écrans SPI, cette carte pilote son panneau via une **interface RGB parallèle** (compatible ST7262), ce qui impose un chemin dédié de synchronisation VSYNC pour empêcher le tearing de l'affichage. La carte route également le chip-select de la carte SD via un **extenseur d'E/S I2C CH422G** plutôt que par un GPIO direct, et ne comporte **aucun bouton physique, aucun encodeur rotatif ni aucun buzzer** — l'interaction utilisateur dans l'application de récupération d'usine est gérée entièrement par le tactile capacitif.

Le module est composé de trois sous-modules :

| Sous-module | Chemin | Rôle |
|---|---|---|
| [Composant BSP](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | Init matériel : écran RGB, tactile GT911, intégration LVGL, correctif de l'horloge de pixels pour l'accès au FS |
| [Application d'usine](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | Partition de récupération : flashage OTA, mise à jour des ressources UI, menu navigable au tactile |
| [Scripts de build](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | Matrice de variantes, automatisation du build, génération des ressources, packaging de l'installateur |

---

## Aperçu du matériel

| Propriété | Valeur |
|---|---|
| SoC | ESP32-S3 |
| Flash | 8 MB |
| PSRAM | Oui (SPIRAM, utilisée pour les tampons de dessin LVGL) |
| Écran | 7 pouces, 800×480, RGB parallèle (ST7262) |
| Tactile | GT911 capacitif, I2C |
| Extenseur d'E/S | CH422G (I2C) — CS de la carte SD + lignes de réinitialisation LCD/tactile |
| Carte SD | SPI (chip-select via CH422G EXIO3) |
| Boutons physiques | Aucun (GPIO_NUM_NC pour toutes les broches BTN/ENCODER/BUZZER) |
| Déclenchement de la récupération | Logiciel uniquement — commande `[ESP444]FACTORY` depuis le firmware principal |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["Composant BSP\n(board_init.c)"]
        FACTORY["Application usine\n(main.c)"]
        BUILD["Scripts de compilation\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["Écran LCD RGB 7 pouces\n800x480 ST7262"]
        TOUCH["GT911\nTactile I2C"]
        EXPANDER["CH422G\nExtension E/S I2C"]
        SD["Carte SD\n(SPI via CH422G CS)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(Cœur 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["Firmware principal\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"Activation CS EXIO3"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"Flush synchronisé VSYNC"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## Description des sous-modules

### Composant BSP — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

Le BSP est la couche d'abstraction matérielle consommée par le firmware principal. Son point d'entrée est `board_init()`, qui orchestre :

1. **Initialisation de l'affichage** via `disp_st7262_configure()` — configure le panneau RGB parallèle et renvoie un `esp_lcd_panel_handle_t`.
2. **Synchronisation VSYNC** — enregistre `disp_on_vsync_event()` sur le pilote du panneau RGB ; `lvgl_flush_cb` utilise une paire de sémaphores binaires (`sem_gui_ready` / `sem_vsync_end`) pour garantir que chaque trame LVGL est transférée pendant la fenêtre de blanking sûre.
3. **Contrôleur tactile** — `init_touch_controller()` initialise le bus I2C partagé, configure l'extenseur d'E/S CH422G (en activant SD_CS), puis configure le GT911. `touch_read_cb` mappe les coordonnées brutes du GT911 vers les coordonnées d'affichage LVGL à l'aide de `touch_gt911_get_x_max()`/`get_y_max()`, car la résolution déclarée par le GT911 diffère des 800×480 physiques du panneau.
4. **Initialisation LVGL** — `init_lvgl()` alloue les tampons de dessin depuis la SPIRAM, enregistre le callback de flush et démarre le timer de tick.
5. **Correctif de l'horloge de pixels pour l'accès au FS** — `bsp_accessFs()` / `bsp_releaseFs()` réduisent l'horloge de pixels RGB pendant l'accès à la SD/flash afin d'empêcher une contention du bus mémoire qui pourrait corrompre le framebuffer RGB.
6. **Événements de contrôle** — enregistre des identifiants d'événements LVGL personnalisés via `control_events_init()`.

Différence clé avec les cartes à écran SPI : le pilote RGB possède un balayage DMA continu, le callback de flush ne peut donc pas écrire les pixels à n'importe quel moment — il doit attendre le VSYNC.

---

### Application d'usine — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

La partition d'usine/de récupération s'exécute lorsque le firmware principal émet une commande `[ESP444]FACTORY`. Comme cette carte n'a pas de bouton de boot matériel, **il n'y a pas de hook de bootloader personnalisé** — le firmware principal sauvegarde `otadata` dans un secteur de flash réservé (à `0xB000`) avant de basculer la partition de boot vers l'usine ; l'application d'usine la restaure au démarrage via `restore_otadata_from_backup()`.

L'application d'usine implémente un **menu navigable au tactile** avec des boutons virtuels à l'écran (Haut ↑ / Bas ↓ / OK ✓) dessinés à l'aide d'une couche graphique bare-metal (`gfx.c` au-dessus de `st7262.c`). La navigation fonctionne aussi via l'encodeur rotatif et les boutons physiques, mais ceux-ci sont câblés sur `GPIO_NUM_NC` sur cette carte — le code reste portable pour les variantes matérielles qui intègrent ces composants.

Actions de récupération :
- **Boot app0 / app1** — définit la partition de boot OTA et redémarre.
- **SD → app0 / app1** — transfère `esp3dfw.bin` depuis la carte SD vers la flash à l'aide de `esp_ota_begin/write/end`.
- **SD → resources** — efface puis écrit `ui_resources.bin` dans la partition `ui_resources`.

Une **fonctionnalité de snapshot** optionnelle (`ENABLE_SNAPSHOT`) capture les données brutes du framebuffer RGB565 vers la carte SD pour le débogage visuel.

---

### Scripts de build — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

Les scripts de build définissent la matrice complète des variantes de cette carte et orchestrent l'ensemble du pipeline de build :

- **`variants.py`** — définit `VARIANTS` (firmware régulier) et `FACTORY_VARIANTS` (partition de récupération), chacun spécifiant les drapeaux CMake, le répertoire de travail et le chemin de sortie du build. La carte ne supporte que la flash 8 MB ; les transports incluent WiFi + socket-client et série (pas de Bluetooth — pas de BT sûr pour la PSRAM sur cette variante).
- **`common.py`** — implémente `build_variant()` qui : génère les ressources UI (`generate_resources.py`), exécute `idf.py build`, copie les artefacts d'usine (bootloader, table de partition), copie `ui_resources_*.bin` vers le répertoire de l'installateur, package le `ui_resources_kit` destiné à l'utilisateur et génère la carte de flashage.
- **`build_one.py`** — point d'entrée CLI pour builder une variante nommée unique.

Le correctif d'horloge de pixels `bsp_accessFs` / `bsp_releaseFs` et l'absence de hook de bootloader personnalisé se reflètent dans les drapeaux CMake : `ENABLE_CUSTOM_BOOT_LOADER` est à **OFF** pour cette carte.

---

## Diagramme d'interaction des composants

```mermaid
sequenceDiagram
    participant MainFW as Firmware principal
    participant BSP as board_init.c
    participant ST7262 as Écran RGB
    participant I2C as Bus I2C
    participant GT911 as Tactile GT911
    participant CH422G as Extenseur CH422G
    participant LVGL as Moteur LVGL
    participant SD as Carte SD

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [met SD_CS à l'état actif]
    CH422G-->>SD: CS bas - SD sélectionné
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: enregistre le callback VSYNC

    loop À chaque frame LVGL
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [ISR]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop Toutes les 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: valeurs brutes (x, y)
        BSP->>BSP: remise à l'échelle vers les coordonnées d'affichage
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [E/S FS]
    BSP->>ST7262: set_pclk(LOW) + délai
    MainFW->>SD: lecture/écriture
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## Décisions de conception clés

### Interface RGB parallèle + synchronisation VSYNC

Le panneau ST7262 utilise une interface RGB parallèle pilotée par le périphérique LCD de l'ESP32-S3 en mode DMA continu. Contrairement aux panneaux SPI où la transmission est entièrement contrôlée par logiciel, le DMA RGB fonctionne de manière indépendante. Écrire les pixels au mauvais moment par rapport au balayage provoque un tearing visible. Le BSP utilise une paire de sémaphores binaires : `lvgl_flush_cb` signale `sem_gui_ready` avant que le pilote du panneau puisse verrouiller la fenêtre d'écriture, et `disp_on_vsync_event` (ISR) signale `sem_vsync_end` pour libérer le flush une fois que la fenêtre sûre s'ouvre.

### Extenseur d'E/S CH422G pour SD_CS

Le chip-select de la carte SD n'est pas un GPIO libre sur cette carte — il est routé via `EXIO3` de l'extenseur I2C CH422G présent sur la carte. Le BSP comme l'application d'usine doivent initialiser l'extenseur et mettre `EXIO3` à l'état bas avant tout accès à la SD. La constante `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` est l'état fournisseur connu comme fonctionnel avec EXIO3 forcé à l'état bas. Cette valeur **doit rester identique** entre `board_init.c` et le `main.c` de l'application d'usine.

### Correctif de l'horloge de pixels pour l'accès au FS

Les DMA SD/flash et le DMA RGB simultanés se disputent le bus mémoire de l'ESP32-S3. Pour empêcher la corruption du framebuffer RGB, `bsp_accessFs()` réduit l'horloge de pixels à une fréquence plus basse et sûre avant tout appel au système de fichiers, et `bsp_releaseFs()` la rétablit ensuite. Le délai (`DISPLAY_PATCH_FS_DELAY_MS`) permet au panneau de se resynchroniser à la nouvelle horloge. Ce mécanisme est absent des cartes à écran SPI.

### Navigation usine tactile uniquement

Toutes les broches d'entrée physiques (boutons, encodeur, buzzer) sont en `GPIO_NUM_NC`. Les pilotes d'entrée de l'application d'usine (`buttons.c`, `encoder.c`, `buzzer.c`) protègent chaque opération GPIO par des vérifications `GPIO_IS_VALID_GPIO()` et ne font rien silencieusement sur les broches invalides. Le menu d'usine est navigué exclusivement en tapant les icônes de boutons virtuels à l'écran — leurs zones tactiles utilisent des limites au point milieu entre les centres des icônes plutôt que des tiers égaux de la largeur de l'écran, ce qui permet aux icônes groupées en mode paysage d'être correctement mappées.

### Aucun hook de bootloader personnalisé

Les cartes avec boutons physiques (par ex. `pibot_pendant_v1_0`) détectent un bouton maintenu enfoncé au boot dans un hook de bootloader personnalisé pour entrer en récupération. Cette carte n'a pas de bouton, donc la récupération n'est déclenchée que par la commande `[ESP444]FACTORY` du firmware principal. Le firmware principal écrit une sauvegarde d'`otadata` dans le secteur `0xB000` avant de redémarrer en mode usine ; l'application d'usine la restaure au démarrage afin qu'un arrêt depuis le menu de récupération revienne dans le slot OTA correct.

---

## Relation avec les autres modules de cartes

Cette carte partage son architecture BSP avec d'autres cartes ESP32-S3 à RGB parallèle du dépôt :

| Carte | Interface d'affichage | bsp_accessFs | CH422G | Bootloader personnalisé |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | RGB parallèle | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | RGB parallèle | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | RGB parallèle | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | RGB parallèle | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI (ILI9341) | ❌ | ❌ | ✅ |

La couche de pilotes matériels (`disp_st7262`, `touch_gt911`, `io_ch422g`, `bus_i2c`) est partagée entre les cartes via `hardware/common/drivers/` et `hardware/drivers_video_rgb/` — voir la documentation du module [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md).

Le système de compilation du firmware principal, la plateforme centrale et le framework d'interface utilisateur sont documentés dans [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md), [UI_Framework_&_Screens](UI_Framework_and_Screens.md) et [Build_&_Development_Tools](Build_and_Development_Tools.md).
