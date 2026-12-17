---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

Le module `esp32s3_4827s043c_factory` est l'**application de la partition factory/récupération** de la carte ESP32-S3 4827S043C — un panneau d'affichage tactile capacitif 4,3″ basé sur le contrôleur RGB ILI9485 et le circuit tactile I2C GT911. Il fournit un menu de récupération de firmware autonome et navigable au tactile, capable de reflasher les partitions OTA de l'application principale ainsi que la partition de données `ui_resources` directement depuis une carte microSD. Comme cette variante de carte est livrée sans boutons physiques, sans buzzer et sans encodeur rotatif (toutes les broches sont en `GPIO_NUM_NC`), toute la navigation est pilotée exclusivement par trois régions de boutons virtuels à l'écran, affichées en bas de l'affichage.

---

## Table des matières

1. [Position du module dans le système](#1-position-du-module-dans-le-système)
2. [Contexte matériel](#2-contexte-matériel)
3. [Architecture du module](#3-architecture-du-module)
4. [Application factory (`Factory/main/`)](#4-application-factory-factorymain)
   - 4.1 [Séquence d'initialisation](#41-séquence-dinitialisation)
   - 4.2 [Restauration de la sauvegarde OTA](#42-restauration-de-la-sauvegarde-ota)
   - 4.3 [Système de menu](#43-système-de-menu)
   - 4.4 [Navigation tactile](#44-navigation-tactile)
   - 4.5 [Action de flashage du firmware](#45-action-de-flashage-du-firmware)
   - 4.6 [Action de flashage des ressources](#46-action-de-flashage-des-ressources)
   - 4.7 [Sous-système Snapshot (facultatif)](#47-sous-système-de-capture-décran-facultatif)
5. [Couche graphique (`gfx.c`)](#5-couche-graphique-gfxc)
6. [Pilotes périphériques](#6-pilotes-périphériques)
   - 6.1 [Tactile — GT911 (I2C)](#61-tactile--gt911-i2c)
   - 6.2 [Carte SD (SPI)](#62-carte-sd-spi)
   - 6.3 [Boutons](#63-boutons)
   - 6.4 [Buzzer](#64-buzzer)
   - 6.5 [Encodeur rotatif](#65-encodeur-rotatif)
   - 6.6 [Porte de journalisation (`factory_log.h`)](#66-porte-de-journalisation-factory_logh)
7. [Board Support Package (`components/bsp/`)](#7-board-support-package-componentsbsp)
   - 7.1 [Initialisation de l'affichage — ILI9485 RGB](#71-initialisation-de-laffichage--ili9485-rgb)
   - 7.2 [Flush synchronisé sur VSYNC](#72-flush-synchronisé-sur-vsync)
   - 7.3 [Initialisation de LVGL](#73-initialisation-de-lvgl)
   - 7.4 [Callback de lecture tactile](#74-callback-de-lecture-tactile)
   - 7.5 [Événements de contrôle personnalisés](#75-événements-de-contrôle-personnalisés)
8. [Système de build (`build_scripts/`)](#8-système-de-build-build_scripts)
9. [Carte de flash et agencement OTA](#9-flash-map-et-agencement-ota)
10. [Diagrammes de flux de données](#10-diagrammes-de-flux-de-données)
11. [Modules liés](#11-modules-liés)

---

## 1. Position du module dans le système

Ce module est un **enfant** de la cible de carte `esp32s3_4827s043c` et fait partie des trois sous-modules qui constituent le package complet de la carte :

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>(racine de la carte)"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>(ce module - Factory/main/)"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>(components/bsp/)"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>(build_scripts/)"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

L'application factory est **séparée du firmware principal**. Elle réside dans la partition OTA `factory` de l'ESP32-S3 et n'est atteinte que par le déclencheur logiciel `[ESP444]FACTORY` émis par le firmware principal (voir `esp444.cpp`). Il n'y a pas de hook de bootloader personnalisé sur cette carte — la carte n'a aucun bouton physique à maintenir lors de la mise sous tension, donc `ENABLE_CUSTOM_BOOT_LOADER` vaut `OFF` dans `CMakeLists.txt`. Le firmware principal lui-même enregistre l'état de la partition OTA avant de changer la cible de démarrage.

À comparer avec les cartes qui **ont** un hook de bootloader personnalisé (p. ex. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), où l'utilisateur peut maintenir un bouton physique au démarrage pour entrer en récupération — voir [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contexte matériel

| Caractéristique | Valeur |
|---|---|
| SoC | ESP32-S3 (Xtensa LX7 double cœur, 240 MHz) |
| Dalle d'affichage | ILI9485 — 480 × 272 en physique (RGB parallèle) |
| Orientation logique | tournée de 90° → canevas portrait 272 × 480 |
| Circuit tactile | Goodix GT911 (capacitif, I2C) |
| Boutons physiques | **Aucun** — tous en `GPIO_NUM_NC` |
| Encodeur rotatif | **Aucun** — tous en `GPIO_NUM_NC` |
| Buzzer | **Aucun** — `GPIO_NUM_NC` |
| Carte SD | SPI (hôte SPI dédié) |
| PSRAM | Oui — les tampons de dessin LVGL sont alloués en SPIRAM |

La dalle est montée physiquement à 90° dans le boîtier. Le système de coordonnées `gfx` considère l'écran comme **largeur 272 px × hauteur 480 px** (portrait). Toutes les constantes de mise en page dans `main.c` sont mises à l'échelle depuis une référence 320 × 480 (autres cartes comme `esp32_3248s035r`) avec un facteur `272/320 ≈ 0.85`. Les valeurs d'épaisseur en pixels des bordures et des contours (retraits de 1–2 px) ne sont pas mises à l'échelle.

---

## 3. Architecture du module

```mermaid
graph TB
    subgraph Factory["Application Factory - Factory/main/"]
        main["main.c<br/>(app_main, menu, actions)"]
        gfx["gfx.c<br/>(dessin de pixels, capture)"]
        touch["touch.c<br/>(interrogation GT911)"]
        sdcard["sdcard.c<br/>(montage/démontage SPI)"]
        buttons["buttons.c<br/>(entrée GPIO, anti-rebond)"]
        buzzer["buzzer.c<br/>(bip bit-bang)"]
        encoder["encoder.c<br/>(quadrature PCNT)"]
        flog["factory_log.h<br/>(validation des journaux)"]
    end

    subgraph BSP["Board Support Package - components/bsp/"]
        board_init["board_init.c<br/>(board_init, init_lvgl, etc.)"]
        ctrl_event["control_event.h<br/>(control_event_t)"]
        ctrl_types["control_types.c<br/>(control_events_init)"]
    end

    subgraph HW_Drivers["Pilotes matériels partagés - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>(RGB parallèle)"]
        backlight["disp_backlight"]
    end

    subgraph ESP_IDF["API ESP-IDF"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd (panneau RGB)"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    main --> ota
    main --> flash
```

---

## 4. Application factory (`Factory/main/`)

### 4.1 Séquence d'initialisation

`app_main()` exécute la séquence de démarrage suivante avant d'entrer dans la boucle d'événements principale :

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["ili9485_init()"]
    D --> E{Init OK ?}
    E -- Non --> ABORT["abort()"]
    E -- Oui --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["Détection des partitions<br/>(has_app1?)"]
    K --> L["Création des éléments du menu"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT ?}
    O -- Oui --> P["gpio_config GPIO0<br/>(bouton BOOT = déclencheur de capture)"]
    O -- Non --> Q
    P --> Q["Boucle d'événements principale"]
```

Sur cette carte, `buttons_init()`, `buzzer_init()` et `encoder_init()` détectent tous les broches `GPIO_NUM_NC` et retournent immédiatement sans configurer aucun GPIO. L'affichage et le tactile sont les seuls périphériques actifs.

### 4.2 Restauration de la sauvegarde OTA

Le firmware principal (voir `esp444.cpp`) écrit une sauvegarde des deux entrées de données OTA dans un secteur réservé de 4 Ko **avant** de basculer la partition de démarrage vers `factory`. Cette sauvegarde se trouve à `OTADATA_BACKUP_OFFSET = 0xB000`, en toute sécurité entre la fin du bootloader et la table de partitions à `0xC000`. Un mot magique 32 bits (`0xAA55AA55`) à `+0x40` marque une sauvegarde valide.

`restore_otadata_from_backup()` s'exécute tout au début de `app_main()`, avant toute initialisation de l'affichage ou d'un périphérique. L'algorithme est le suivant :

```mermaid
flowchart TD
    R1["Lire la valeur magique à BACKUP+0x40"] --> R2{magic == 0xAA55AA55?}
    R2 -- Non --> R_SKIP["Retourner faux"]
    R2 -- Oui --> R3["Lire 2 entrées de 32 octets<br/>depuis OTADATA_BACKUP_OFFSET"]
    R3 --> R4{Les deux entrées valent 0xFF ?}
    R4 -- Oui --> CLEAR["Effacer le secteur de sauvegarde → retour"]
    R4 -- Non --> R5["Effacer les secteurs OTADATA<br/>(0x10000 + 0x11000)"]
    R5 --> R6["Réécrire les entrées non vides<br/>dans OTADATA"]
    R6 --> CLEAR
    CLEAR["Effacer OTADATA_BACKUP_OFFSET<br/>(empêcher une double restauration)"]
```

> **Contrainte critique :** `esp_flash_erase_region(NULL, 0xB000, …)` cible une adresse située sous la première partition VFS. Le `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` par défaut d'ESP-IDF rejette cela. Le `sdkconfig` de la factory doit définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. C'est volontaire — l'application factory est un outil de récupération privilégié avec un accès direct à la flash.

Lors du portage de cette carte vers un nouvel agencement de flash, `OTADATA_BACKUP_OFFSET` doit être recalculé et maintenu synchronisé avec `esp444.cpp` dans le firmware principal.

### 4.3 Système de menu

Le menu est un tableau alloué statiquement de structures `menu_item_t`, construit au démarrage :

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Actions disponibles (`menu_action_t`) :

| Action | Description |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Définit la partition de démarrage sur `app0` et redémarre |
| `MENU_ACTION_BOOT_APP1` | Définit la partition de démarrage sur `app1` et redémarre (affiché uniquement si `app1` existe) |
| `MENU_ACTION_SD_UPDATE_APP0` | Flashe `esp3dfw.bin` depuis la SD → `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flashe `esp3dfw.bin` depuis la SD → `app1` (si `app1` existe) |
| `MENU_ACTION_SD_UPDATE_RES` | Flashe `ui_resources.bin` depuis la SD → partition `ui_resources` |

La carte SD est sondée au démarrage, puis sondée à nouveau après toute opération de flashage échouée (`probe_sd_files()`). Les libellés indicateurs SD `FW` (vert) et `RES` (cyan) apparaissent dans la zone d'en-tête lorsque le fichier `.bin` correspondant est détecté sur la carte.

Fonctions de navigation dans le menu :

- `menu_select(index)` — déplace la sélection, redessine les éléments surlignés ancien et nouveau, efface tout message d'état actif.
- `menu_move(direction)` — navigation circulaire (`+1` / `-1`), appelle `menu_select`.
- `execute_selected_action()` — déclenche l'action actuellement surlignée.

Les constantes de mise en page sont mises à l'échelle au canevas logique 272 × 480 (× 0.85 par rapport aux cartes de référence 320 × 480) :

| Constante | Valeur | Rôle |
|---|---|---|
| `MENU_START_Y` | 94 | Y du premier élément du menu |
| `MENU_ITEM_H` | 34 | Hauteur par élément |
| `MENU_PAD_X` | 20 | Marge horizontale |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | Y du texte d'état |
| `BTN_HINT_H` | `2×22 + 9 = 53` | Hauteur de la barre de boutons virtuels |

Mise en page de l'écran, de haut en bas :

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 Navigation tactile

Comme aucun bouton physique n'existe, trois **régions de boutons virtuels** sont dessinées en bas de l'écran. Chacune occupe toute la hauteur de la barre et un tiers de la largeur de l'écran, ce qui rend la zone de toucher effective bien plus grande que l'icône de cercle dessinée.

```mermaid
flowchart LR
    subgraph Bar["Barre de boutons virtuels - BTN_HINT_BASE_Y à SCREEN_HEIGHT"]
        B1["Colonne 0 .. col_w-1<br/>▲ HAUT  (BTN_1)"]
        B2["Colonne col_w .. 2×col_w-1<br/>▼ BAS (BTN_2)"]
        B3["Colonne 2×col_w .. SCREEN_WIDTH<br/>✓ OK   (BTN_3)"]
    end
```

`touch_hint_hit_test(x, y)` convertit une coordonnée de toucher en `BTN_1 / BTN_2 / BTN_3 / BTN_NONE`. Les touches situées au-dessus de `BTN_HINT_BASE_Y` renvoient toujours `BTN_NONE`.

La saisie tactile dans la boucle principale utilise une détection de front (indicateur `touch_was_pressed`) pour ne réagir que sur le front montant d'un appui :

```mermaid
sequenceDiagram
    participant ML as Boucle principale
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: sondage
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: test de détection (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short() - aucune action sur cette carte
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints() - restauration des couleurs
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` est le gestionnaire unifié unique pour les boutons physiques (lorsqu'ils sont présents sur d'autres cartes) comme pour les boutons tactiles virtuels :

| Bouton | Action |
|---|---|
| `BTN_1` | `menu_move(-1)` — défilement vers le haut |
| `BTN_2` | `menu_move(+1)` — défilement vers le bas |
| `BTN_3` | `execute_selected_action()` — confirmation |

### 4.5 Action de flashage du firmware

`action_sd_update(target_label)` flash `esp3dfw.bin` depuis la carte SD vers la partition OTA nommée, à l'aide de l'API OTA standard d'ESP-IDF :

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Trouvé ?}
    C -- Non --> ERR1["show_status: Partition introuvable"]
    C -- Oui --> D["sdcard_mount()"]
    D --> E{OK ?}
    E -- Non --> ERR2["show_status: Aucune carte SD !"]
    E -- Oui --> F["fopen(FW_FILENAME)"]
    F --> G{Fichier existant ?}
    G -- Non --> ERR3["show_status: Pas d'esp3dfw.bin"]
    G -- Oui --> H["fseek → taille du fichier, validation"]
    H --> I{Taille valide ?}
    I -- Non --> ERR4["show_status: Taille invalide"]
    I -- Oui --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["Boucle lecture+écriture (blocs de 1 KB)<br/>draw_progress() par pourcentage modifié"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["rename esp3dfw.bin → esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 s → esp_restart()"]
    L -- erreur lecture/écriture --> FAIL["esp_ota_abort()<br/>rename → esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

Après un flashage réussi, le fichier source est renommé en `esp3dfw.ok` sur la carte SD. En cas d'échec, il devient `esp3dfw.bad`. Cela permet à l'opérateur de distinguer un flashage réussi d'un flashage en échec sans retirer la carte.

### 4.6 Action de flashage des ressources

`action_sd_update_res()` écrit `ui_resources.bin` depuis la carte SD vers la partition de données `ui_resources`. Contrairement au flashage du firmware, il utilise directement `esp_partition_erase_range` + `esp_partition_write` (sans handle OTA), car `ui_resources` est une partition de données brute et non un slot d'application OTA.

Le binaire commence par un en-tête de build de 16 octets (`"ESP3"` + une chaîne de variante de 12 caractères) généré par `generate_resources.py`. L'application d'usine lit et journalise cet en-tête pour aider à diagnostiquer les incompatibilités de variante, mais ne bloque pas le flashage en cas d'incompatibilité — l'opérateur doit vérifier au préalable que le binaire est le bon.

Après le flashage, le fichier est renommé en `ui_resources.ok` ou `ui_resources.bad`, selon la même convention que pour le flashage du firmware.

### 4.7 Sous-système de capture d'écran (facultatif)

Lorsque `ENABLE_SNAPSHOT` est défini à la compilation, appuyer sur `GPIO0` (le bouton `BOOT` de l'ESP32-S3, toujours physiquement présent sur le module) déclenche une capture complète de l'écran vers la carte SD :

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 bas ?}
    B -- Non --> SKIP["retour immédiat"]
    B -- Oui --> C["vTaskDelay 50 ms anti-rebond"]
    C --> D{Toujours bas ?}
    D -- Non --> SKIP
    D -- Oui --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(recherche snap000.raw .. snap999.raw)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{Opération de flash en cours ?}
    I -- Oui --> J["draw_flashing_screen() + draw_progress()"]
    I -- Non --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["Attente du relâchement de GPIO0 + anti-rebond"]
```

Le format du fichier brut est le suivant : `uint32_t width` + `uint32_t height` (petit-boutiste), suivis des pixels RGB565 natifs en ordre ligne par ligne. Un outil Python compagnon, `snap2png.py` (présent dans `Factory/tools/raw2png/` des autres cartes), convertit ces fichiers en PNG. L'application d'usine de cette carte n'inclut pas actuellement cet outil, mais le format de fichier est identique.

Les vérifications de capture sont placées en des points stratégiques de la boucle de flashage (une fois par pourcentage de progression) ainsi que sur l'écran de résultat, afin que toute l'opération de flashage puisse être capturée visuellement.

---

## 5. Couche graphique (`gfx.c`)

La couche GFX est une API de dessin légère et sans état qui travaille sur un unique tampon de ligne statique `uint16_t line_buf[SCREEN_WIDTH]`. Tout le dessin est effectué ligne par ligne afin de minimiser l'usage de la pile et du tas sur l'ESP32-S3 limité en mémoire.

```mermaid
graph LR
    caller["main.c<br/>fonctions draw_*"]
    gfx_api["API gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush() - enveloppe interne"]
    ili9485_flush["ili9485_flush()<br/>(SPI → panneau)"]
    snap_write["snap_write()<br/>(écriture des pixels sur carte SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"ENABLE_SNAPSHOT uniquement"| snap_write
```

Toutes les données de pixels sont permutées octet par octet avant transmission (l'ILI9485 attend du RGB565 big-endian sur SPI). `snap_write()` rétablit les octets en RGB565 natif lorsqu'il écrit dans le fichier de capture sur la carte SD, en se positionnant à l'offset correct pour chaque ligne.

**Résumé de l'API GFX :**

| Fonction | Description |
|---|---|
| `gfx_init()` | No-op sur cette carte (hook réservé) |
| `gfx_clear(color)` | Remplit tout l'écran avec une seule couleur, ligne par ligne |
| `gfx_hline(x, y, w, color)` | Ligne horizontale, découpée aux limites de l'écran |
| `gfx_vline(x, y, h, color)` | Ligne verticale (flush d'un pixel par ligne) |
| `gfx_rect(x, y, w, h, color)` | Rectangle en contour (quatre appels à h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rectangle rempli, ligne par ligne |
| `gfx_draw_char(x, y, c, fg, bg)` | Glyphe bitmap 8 × 16 issu de `font8x16` |
| `gfx_draw_string(x, y, str, fg, bg)` | Rendu de chaîne par appels répétés à `gfx_draw_char` |
| `gfx_snapshot_begin(filepath)` | Ouvre le fichier `.raw`, écrit un en-tête de 8 octets, pré-remplit en noir |
| `gfx_snapshot_end()` | Vide et ferme le fichier de capture |
| `gfx_snapshot_is_capturing()` | Renvoie `true` tant qu'une capture est en cours |

---

## 6. Pilotes périphériques

### 6.1 Tactile — GT911 (I2C)

`touch.c` est un simple wrapper au-dessus du composant partagé `hardware/common/drivers/touch_gt911` — le même pilote utilisé par le BSP du firmware principal. Aucune réimplémentation n'est faite ici ; le pilote partagé gère la communication I2C, les drapeaux d'échange/inversion des coordonnées provenant de `hw_config.h`, ainsi que la détection automatique des coordonnées maximales natives du panneau à partir des registres du GT911.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` appelle `touch_gt911_read()` et copie le résultat directement. Aucun recalage supplémentaire des coordonnées n'est nécessaire, car le pilote GT911 applique les drapeaux d'échange/inversion en interne.

### 6.2 Carte SD (SPI)

`sdcard.c` monte la carte SD via `esp_vfs_fat_sdspi_mount()` sur `/sdcard`. Il maintient le bus SPI initialisé à travers les cycles de démontage/remontage afin d'éviter les conflits avec le périphérique SPI du TFT — `spi_bus_free()` n'est volontairement pas appelé dans `sdcard_unmount()`. Le bus n'est initialisé qu'une seule fois (protégé par un drapeau `spi_bus_inited`).

Fichiers attendus à la racine de la carte SD :

| Nom de fichier | Rôle | Renommage après flashage |
|---|---|---|
| `esp3dfw.bin` | Binaire du firmware principal | → `esp3dfw.ok` (succès) / `esp3dfw.bad` (échec) |
| `ui_resources.bin` | Image de la partition de ressources de l'interface | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Boutons

`buttons.c` implémente un sondage des GPIO avec un rebond de 50 ms. Sur cette carte, les trois broches de boutons valent `GPIO_NUM_NC`, donc `buttons_init()` détecte un `pin_mask` entièrement nul et saute complètement `gpio_config()`. `button_wait_press(timeout_ms)` sonde toutes les 20 ms et renvoie `BTN_NONE` en cas de timeout. Le code est structurellement identique à celui de `pibot_pendant_v1_0`, il fonctionne donc à l'identique si cette variante de carte comportait un jour des boutons physiques soudés.

### 6.4 Buzzer

`buzzer.c` utilise une génération de signal carré en bit-bang à 2700 Hz pendant 40 ms (`buzzer_beep_short()`). Sur cette carte, `BUZZER_PIN == GPIO_NUM_NC` ; `buzzer_init()` comme `buzzer_beep_short()` renvoient immédiatement après la garde `GPIO_IS_VALID_GPIO()`. Les points d'appel dans `main.c` ne sont pas conditionnels — ils restent inchangels quelle que soit la capacité de la carte.

### 6.5 Encodeur rotatif

`encoder.c` utilise le périphérique PCNT de l'ESP32-S3 pour le décodage quadraturaire (4 impulsions par cran, filtre anti-glitch de 1000 ns). `encoder_init()` vérifie `GPIO_IS_VALID_GPIO()` pour `ENCODER_A_PIN` et `ENCODER_B_PIN` et saute complètement la configuration du PCNT lorsqu'ils valent `GPIO_NUM_NC`. `encoder_read()` renvoie `0` tant que `s_initialized` est faux. La boucle principale sonde l'encodeur toutes les ~100 ms (régi par `button_wait_press(100)`).

### 6.6 Porte de journalisation (`factory_log.h`)

L'application d'usine utilise une porte de journalisation à la compilation, indépendante du niveau de log principal du sdkconfig :

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` est défini par l'option `ENABLE_FACTORY_DEBUG_LOG` dans `Factory/CMakeLists.txt`. Les avertissements (`ESP_LOGW`) et les erreurs (`ESP_LOGE`) sont toujours actifs, indépendamment de cette porte.

`factory_log_silence_sd_stack()` — appelée au tout début de `app_main()` — supprime les logs bavards à l'exécution provenant des tags `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` et associés, via `esp_log_level_set()`. Cela est distinct de la suppression au niveau du sdkconfig appliquée aux messages IDF du démarrage précoce (émis avant l'exécution de `app_main()` et donc non supprimables à l'exécution).

---

## 7. Board Support Package (`components/bsp/`)

Le BSP est utilisé par le **firmware principal**, et non par l'application d'usine (qui utilise ses propres pilotes périphériques minimaux décrits au §6). Il est documenté ici parce qu'il définit la configuration matérielle de référence pour cette carte.

### 7.1 Initialisation de l'affichage — ILI9485 RGB

`board_init()` initialise le système dans l'ordre suivant :

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

L'ILI9485 est piloté via l'API ESP-IDF `esp_lcd_rgb_panel`, à travers le pilote partagé `disp_ili9485` de `hardware/drivers_video_rgb/`. Voir [display_rgb_drivers.md](display_rgb_drivers.md) pour les détails au niveau du pilote.

### 7.2 Flush synchronisé sur VSYNC

Le panneau RGB partage un seul frame buffer entre le CPU et le contrôleur d'affichage. Pour éliminer le tearing, le callback de flush LVGL se synchronise avec l'interruption VSYNC du panneau à l'aide d'une paire de sémaphores binaires FreeRTOS :

```mermaid
sequenceDiagram
    participant LVGL as Tâche de rendu LVGL (cœur 1)
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: Callback de flush appelé
    Flush->>Flush: Écriture facultative d'un instantané (ENABLE_SNAPSHOT)
    Flush->>Flush: Inversion des octets RGB565 (DISPLAY_SWAP_COLOR_FLAG)
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end) - déclenché sur VSYNC
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` signale à l'ISR que le rendu CPU est terminé ; `sem_vsync_end` signale au callback de flush que la VSYNC s'est déclenchée et qu'il est sûr de pousser le buffer vers le panneau.

### 7.3 Initialisation de LVGL

`init_lvgl()` effectue la configuration suivante :

1. Appelle `lv_init()`
2. Crée les sémaphores `sem_vsync_end` et `sem_gui_ready`
3. Enregistre `disp_on_vsync_event` comme callback VSYNC du panneau RGB
4. Crée l'objet d'affichage LVGL à `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX`
5. Alloue un ou deux buffers de dessin depuis la **SPIRAM** (`MALLOC_CAP_SPIRAM`)
6. Configure `LV_COLOR_FORMAT_RGB565`, le mode de rendu partiel et `lvgl_flush_cb`
7. Démarre le tick LVGL `esp_timer` (période : `LVGL_TICK_PERIOD_MS`)
8. Crée et enregistre le périphérique d'entrée tactile GT911 avec une période d'interrogation de 10 ms

### 7.4 Callback de lecture tactile

`touch_read_cb()` convertit les coordonnées natives du GT911 en coordonnées de pixels de l'affichage à l'aide d'un rapport avec `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()`, puis transmet le résultat à LVGL sous la forme `LV_INDEV_STATE_PRESSED` ou `LV_INDEV_STATE_RELEASED`.

Il s'intègre également au **gestionnaire d'activité** : le premier toucher qui réveille l'affichage depuis une mise en veille par timeout d'écran est consommé pour l'événement de réveil et n'est pas transmis à LVGL, ce qui évite une activation accidentelle de l'interface.

### 7.5 Événements de contrôle personnalisés

`control_events_init()` enregistre trois codes d'événement LVGL spécifiques à la carte à l'aide de `lv_event_register_id()` :

| Symbole | Rôle |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Appui sur l'interrupteur physique (non renseigné sur cette carte) |
| `LV_EVENT_SWITCH_RELEASED` | Relâchement de l'interrupteur physique |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Changement du potentiomètre analogique (non renseigné) |

Ils sont transportés dans des charges utiles `control_event_t` à travers le système d'événements LVGL. Sur cette carte, seuls les événements tactiles sont actifs ; les événements d'interrupteur et de potentiomètre sont réservés à de futures variantes matérielles qui pourraient intégrer ces composants.

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. Système de build (`build_scripts/`)

Les scripts de build orchestrent tous les builds ESP-IDF des variantes de firmware de cette carte. Ce sont des wrappers Python autour de `idf.py` qui injectent les arguments CMake propres à chaque variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analyser argv<br/>(nom de variante, --clean, --check)"]
    parse --> lookup["Rechercher le nom dans<br/>le dict VARIANTS | FACTORY_VARIANTS"]
    lookup --> dispatch{Option --check ?}
    dispatch -- Oui --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- Non --> build_variant["build_variant(config)"]

    build_variant --> clean{Option --clean ?}
    clean -- Oui --> clean_dirs["clean_build_dir()<br/>nettoyer installer_dir"]
    clean -- Non --> gen_res["generate_resources()<br/>(partition ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` dans `variants.py` construit la liste des drapeaux CMake `-D` à partir de `DEFAULT_OFF_CMAKE_ARGS` (toutes les fonctionnalités désactivées par défaut) ainsi que des drapeaux de fonctionnalités explicitement activées pour la variante — par exemple `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG`, ou les drapeaux de sélection du transport.

---

## 9. Flash map et agencement OTA

L'application d'usine et le firmware principal partagent une flash map commune. Adresses critiques :

| Région | Offset | Notes |
|---|---|---|
| Bootloader | `0x0000` | Bootloader IDF standard — aucun hook personnalisé sur cette carte |
| Sauvegarde des données OTA | `0xB000` | Écrit par le firmware principal avant de passer à l'application d'usine |
| Table de partitions | `0xC000` | Table de partitions IDF standard |
| NVS | `0xD000` | Première partition, début de la zone gérée par le VFS |
| Données OTA (`otadata`) | `0x10000` | Deux secteurs de 4 KB (entrées à `+0x0000` et `+0x1000`) |
| Partition `factory` | selon la table | Cette application de récupération réside ici |
| Partition `app0` | selon la table | Emplacement OTA principal du firmware principal |
| Partition `app1` | selon la table | Emplacement secondaire (s'il est présent dans la table de partitions) |
| `ui_resources` | selon la table | Partition de données brutes pour les images, les polices et les thèmes de l'interface |

Le secteur de sauvegarde OTA à `0xB000` satisfait toutes les contraintes :
- Après la fin du bootloader
- Avant la table de partitions (`0xC000`)
- Ne chevauche aucune partition (la NVS commence à `0xD000`)
- Aligné sur 4 KB

> **Note de portage :** Si la taille du bootloader change (par exemple lors de l'activation d'un bootloader personnalisé sur une carte dérivée), `OTADATA_BACKUP_OFFSET` doit être recalculé et la nouvelle valeur appliquée de manière identique dans `Factory/main/main.c` (application d'usine) et `esp444.cpp` (firmware principal).

---

## 10. Diagrammes de flux de données

### Flux global d'entrée et de sortie de la récupération

```mermaid
flowchart TD
    MFW["Firmware principal<br/>(exécuté depuis app0 ou app1)"]
    ESP444["L'utilisateur envoie la commande ESP444 FACTORY"]
    Backup["Firmware principal : sauvegarde otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["L'application usine démarre<br/>(ce module)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Affiche le menu de récupération"]

    UserBoot["L'utilisateur choisit : Démarrer appX"]
    UserFlash["L'utilisateur choisit : SD → appX"]
    UserRes["L'utilisateur choisit : SD → ressources"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + write<br/>(partition ui_resources)"]

    Reboot2["esp_restart() → firmware principal"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### Flux de données de mise à jour par SD (firmware)

```mermaid
flowchart LR
    SD["Carte SD<br/>esp3dfw.bin"] -->|"fread - blocs de 1 Ko"| Buf["uint8_t buf[1024]<br/>(tampon de pile)"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>partition app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata mis à jour"]
    OTA -->|"esp_restart()"| Boot["Prochain démarrage : firmware mis à jour"]
```

---

## 11. Modules liés

| Module | Relation |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | BSP utilisé par le firmware principal sur cette carte — définit l'intégration ILI9485 / GT911 / LVGL |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | Orchestration du système de build pour toutes les variantes de firmware de cette carte |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implémentation de référence du même motif d'application d'usine avec boutons physiques, buzzer, encodeur et affichage SPI ILI9341 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hooks de bootloader personnalisé fournissant une entrée en récupération par maintien d'un bouton — non utilisé sur cette carte |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Pilote RGB `disp_ili9485` partagé utilisé par le BSP |
| [touch_drivers.md](touch_drivers.md) | Pilote `touch_gt911` partagé utilisé à la fois par l'application d'usine (`touch.c`) et par le BSP (`board_init.c`) |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | Carte parallèle avec panneau RGB 800 × 480 (ST7262) — même motif d'application d'usine, affichage différent |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Variante avec panneau RGB 7″ — même motif d'application d'usine |
