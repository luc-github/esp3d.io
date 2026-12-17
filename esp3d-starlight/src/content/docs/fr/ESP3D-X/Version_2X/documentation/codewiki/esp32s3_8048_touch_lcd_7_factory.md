---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

Le module `esp32s3_8048_touch_lcd_7_factory` est l'**application de partition factory/recovery** de la carte ESP32-S3 8048 Touch LCD 7" — une carte de 7 pouces avec un écran RGB parallèle 800×480 et un écran tactile capacitif Goodix GT911. Elle s'exécute comme une application C ESP-IDF indépendante et autonome, sans dépendance à LVGL, occupant le slot OTA `factory` dans la flash et fournissant un menu de secours navigable au tactile.

L'application de secours est accessible exclusivement par un **déclenchement logiciel** depuis le firmware principal (commande `[ESP444]FACTORY`). Cette carte n'a pas de bouton physique, il n'y a donc aucun hook de bootloader personnalisé. Le firmware principal sauvegarde `otadata` avant de changer de partition, et l'application factory le restaure au démarrage.

Ses quatre responsabilités principales sont :

1. **Restaurer l'état de démarrage OTA** — restaurer la sauvegarde `otadata` écrite par le firmware principal avant qu'il ne bascule vers la partition factory.
2. **Sélection de la partition de démarrage** — permettre à l'opérateur de changer de slot OTA actif (`app0` / `app1`) et de redémarrer.
3. **Flashage du firmware** — transférer `esp3dfw.bin` depuis la carte SD vers `app0` ou `app1` à l'aide de l'API OTA d'ESP-IDF.
4. **Flashage des ressources d'interface** — effacer puis écrire `ui_resources.bin` depuis la carte SD vers la partition de données `ui_resources`.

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
   - 4.7 [Sous-système Snapshot (facultatif)](#47-sous-système-snapshot-facultatif)
5. [Couche graphique (`gfx.c`)](#5-couche-graphique-gfxc)
6. [Pilotes périphériques](#6-pilotes-périphériques)
   - 6.1 [Tactile — GT911 (I2C)](#61-tactile--gt911-i2c)
   - 6.2 [Carte SD (SPI)](#62-carte-sd-spi)
   - 6.3 [Boutons](#63-boutons)
   - 6.4 [Buzzer](#64-buzzer)
   - 6.5 [Encodeur rotatif](#65-encodeur-rotatif)
   - 6.6 [Porte de journalisation (`factory_log.h`)](#66-porte-de-journalisation-factory_logh)
7. [Intégration de l'extenseur d'E/S CH422G](#7-intégration-de-lextension-des-ch422g)
8. [Système de build (`build_scripts/`)](#8-système-de-build-build_scripts)
9. [Carte flash et agencement OTA](#9-carte-de-flash-et-agencement-ota)
10. [Diagrammes de flux de données](#10-diagrammes-de-flux-de-données)
11. [Modules associés](#11-modules-associés)

---

## 1. Position du module dans le système

Ce module est un **enfant** de la cible de carte `esp32s3_8048_touch_lcd_7` et l'un des trois sous-modules qui constituent le paquet complet de la carte :

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>(racine de la carte)"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>(ce module - Factory/main/)"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>(components/bsp/)"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>(build_scripts/)"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

L'application factory est **distincte du firmware principal**. Elle se trouve dans la partition OTA `factory` de l'ESP32-S3 et n'est accessible que par le déclenchement logiciel `[ESP444]FACTORY` émis par le firmware principal (voir `esp444.cpp`). Il n'y a pas de hook de bootloader personnalisé sur cette carte — la carte n'a aucun bouton physique à maintenir enfoncé pendant la mise sous tension, donc `ENABLE_CUSTOM_BOOT_LOADER` vaut `OFF` dans `CMakeLists.txt`.

À l'inverse des cartes qui **ont** un hook de bootloader personnalisé (par ex. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), où l'utilisateur peut maintenir un bouton physique enfoncé à la mise sous tension pour entrer en mode secours — voir [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contexte matériel

| Caractéristique | Valeur |
|---------|-------|
| SoC | ESP32-S3 (Xtensa LX7 double cœur, 240 MHz) |
| Dalle d'affichage | Compatible ST7262, 800×480, RGB565 parallèle 16 bits, 7 pouces |
| Zone de dessin logique | **800×480 en paysage** (native, aucune rotation dans l'application factory) |
| Circuit tactile | Goodix GT911 (capacitif, I2C à l'adresse 0x5D ou 0x14) |
| Extenseur d'E/S | CH422G (I2C, même bus que le GT911) — CS de la carte SD et rétroéclairage |
| Boutons physiques | **Aucun** — `BUTTON_1/2/3_PIN` tous à `GPIO_NUM_NC` |
| Encodeur rotatif | **Aucun** — `ENCODER_A/B_PIN` tous à `GPIO_NUM_NC` |
| Buzzer | **Aucun** — `BUZZER_PIN` à `GPIO_NUM_NC` |
| CS de la carte SD | **Pas un GPIO brut** — activé via CH422G EXIO3 |
| PSRAM | Oui (utilisée uniquement par les tampons LVGL du firmware principal, pas par l'application factory) |

L'application factory utilise la dalle dans son **orientation native 800×480 en paysage** — aucun drapeau `swap_xy` / `mirror` n'est défini, aucune séparation entre résolution physique et logique n'est nécessaire. Cela diffère de certaines cartes sœurs (par ex. `esp32s3_bzm_tft35_gt911`) montées en rotation dans le boîtier de commande.

> **Remarque sur la remontée des coordonnées du GT911 :** Le GT911 de cette carte renvoie lui-même des valeurs `x_max` / `y_max` qui ne correspondent **pas** à la résolution physique 800×480 de la dalle. Les coordonnées brutes doivent être remises à l'échelle à l'aide de `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` — une étape que les drapeaux internes du pilote partagé `touch_gt911` ne gèrent pas automatiquement. Voir §6.1 pour les détails.

---

## 3. Architecture du module

```mermaid
graph TB
    subgraph Factory["Application Factory - Factory/main/"]
        main["main.c<br/>(app_main, menu, actions)"]
        gfx["gfx.c<br/>(dessin de pixels, capture)"]
        touch["touch.c<br/>(enveloppe d'interrogation GT911)"]
        sdcard["sdcard.c<br/>(montage/démontage SPI)"]
        buttons["buttons.c<br/>(anti-rebond GPIO, aucune action si NC)"]
        buzzer["buzzer.c<br/>(bip bit-bang, aucune action si NC)"]
        encoder["encoder.c<br/>(quadrature PCNT, aucune action si NC)"]
        flog["factory_log.h<br/>(verrou de log à la compilation)"]
    end

    subgraph SharedHW["Pilotes matériels partagés"]
        gt911["touch_gt911<br/>(hardware/common/drivers/)"]
        bus_i2c["bus_i2c<br/>(hardware/common/drivers/)"]
        ch422g["io_ch422g<br/>(hardware/common/drivers/)"]
        st7262_drv["st7262<br/>(Factory/main/st7262.c)"]
        font["font12x24<br/>(Factory/main/)"]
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
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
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
    C --> D["st7262_init()"]
    D --> E{Init OK ?}
    E -- Non --> ABORT["abort()  (attente de 200 ms d'abord pour vider l'UART)"]
    E -- Oui --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()  (sans effet : toutes les broches NC)"]
    G --> H["encoder_init()  (sans effet : toutes les broches NC)"]
    H --> I["touch_init()  ← active le bus I2C"]
    I --> J["io_ch422g_configure()  ← utilise le même bus I2C"]
    J --> K["buzzer_init()  (sans effet : broche NC)"]
    K --> L["Détection des partitions (has_app1 ?)"]
    L --> M["Construction des éléments du menu"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT ?}
    P -- Oui --> Q["gpio_config GPIO0 (bouton BOOT)"]
    P -- Non --> R
    Q --> R["Boucle d'événements principale"]
```

**Contrainte critique d'ordonnancement :** `touch_init()` initialise le bus I2C partagé (`bus_i2c_init()`) comme effet de bord. `io_ch422g_configure()` **doit suivre** `touch_init()` — il utilise le même bus I2C et échouerait s'il était appelé avant que le bus ne soit actif. De même, `probe_sd_files()` doit suivre `io_ch422g_configure()`, qui maintient le CS de la carte SD à l'état bas de façon permanente via CH422G EXIO3.

### 4.2 Restauration de la sauvegarde OTA

Le firmware principal (voir `esp444.cpp`) écrit une sauvegarde des deux entrées de données OTA dans un secteur réservé de 4 Ko **avant** de basculer la partition de démarrage vers `factory`. Cette sauvegarde se trouve à `OTADATA_BACKUP_OFFSET = 0xB000`, en sécurité entre la fin du bootloader et la table de partitions à `0xC000`. Un mot magique de 32 bits (`0xAA55AA55`) situé à `+0x40` dans le secteur de sauvegarde marque une sauvegarde valide.

`restore_otadata_from_backup()` s'exécute tout au début de `app_main()`, avant toute initialisation de l'affichage ou des périphériques. L'algorithme est le suivant :

```mermaid
flowchart TD
    R1["Lire la valeur magique à 0xB000 + 0x40"] --> R2{magic == 0xAA55AA55?}
    R2 -- Non --> R_SKIP["Retourner faux (aucune sauvegarde)"]
    R2 -- Oui --> R3["Lire les 2 entrées OTA de 32 octets<br/>depuis 0xB000"]
    R3 --> R4{Les deux entrées valent-elles toutes 0xFF ?}
    R4 -- Oui --> CLEAR["aller à clear_backup"]
    R4 -- Non --> R5["Effacer les secteurs OTADATA<br/>(0x10000 + 0x11000, 4 Ko chacun)"]
    R5 --> R6["Réécrire les entrées non vides<br/>dans OTADATA"]
    R6 --> CLEAR
    CLEAR["Effacer le secteur de sauvegarde 0xB000<br/>(empêche une double restauration au prochain démarrage)"]
    CLEAR --> DONE["Retourner vrai"]
```

> **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` requis :** `esp_flash_erase_region(NULL, 0xB000, …)` cible une adresse située sous la première partition ESP-IDF. La configuration par défaut d'ESP-IDF (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`) rejette cela. Le `sdkconfig` de la factory doit définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. C'est intentionnel — l'application factory est un outil de secours privilégié avec un accès direct à la flash.

Voir [factory_update_actions_otadata.md](factory_update_actions_otadata.md) pour la conception inter-cartes de ce mécanisme.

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

| Action | Libellé | Description |
|--------|-------|-------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | Définit la partition de démarrage sur `app0` et redémarre |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | Définit la partition de démarrage sur `app1` et redémarre (uniquement si `app1` existe) |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | Flashe `esp3dfw.bin` depuis la carte SD vers `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | Flashe `esp3dfw.bin` depuis la carte SD vers `app1` (uniquement si `app1` existe) |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | Flashe `ui_resources.bin` depuis la carte SD vers la partition `ui_resources` |

La carte SD est sondée au démarrage (`probe_sd_files()`) et sondée à nouveau après toute opération de flashage échouée. Les indicateurs SD **FW** (vert) et **RES** (cyan) apparaissent dans la zone d'en-tête lorsque le fichier `.bin` correspondant est détecté sur la carte.

Fonctions de navigation dans le menu :

- `menu_select(index)` — déplace le surlignage de la sélection, redessine les anciens et nouveaux éléments, efface tout message d'état actif.
- `menu_move(direction)` — effectue une boucle (`+1` / `-1`), appelle `menu_select`.
- `execute_selected_action()` — exécute l'action actuellement surlignée.
- `show_status(msg, color)` — affiche un message d'état transitoire dans la zone de pied de page.
- `clear_status()` — efface l'état et rétablit "Power off to cancel".

Agencement de l'écran sur la zone de dessin 800×480 en paysage :

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

Constantes de mise en page (canvas paysage 800×480, font12x24) :

| Constante | Valeur | Rôle |
|----------|-------|------|
| `MENU_START_Y` | 94 | Y du premier élément de menu |
| `MENU_ITEM_H` | 34 | Hauteur d'une ligne d'élément |
| `MENU_PAD_X` | 20 | Marge horizontale par rapport à la bordure |
| `FONT_WIDTH` | 12 | Largeur d'une colonne de glyphe (font12x24) |
| `FONT_HEIGHT` | 24 | Hauteur d'une rangée de glyphe (font12x24) |
| `BTN_CIRCLE_R` | 30 | Rayon de l'icône de bouton virtuel |
| `BTN_HINT_H` | 69 | Hauteur de la barre de boutons virtuels (2×30+9) |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | Centre X du bouton ↑ |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | Centre X du bouton ↓ |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | Centre X du bouton ✓ |

### 4.4 Navigation tactile

Toutes les broches d'entrée physiques sont en `GPIO_NUM_NC` — la navigation est exclusivement pilotée par le tactile. Trois **zones de boutons virtuels** sont dessinées sous forme d'icônes en contour de cercle en bas de l'écran. Les zones tactiles effectives sont définies par les points milieux entre les centres des icônes :

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

L'utilisation de limites par points milieux, plutôt que de tiers égaux de la largeur de 800 px de l'écran, est essentielle : les icônes sont regroupées dans une bande de 200 px au centre de l'écran. Des colonnes en tiers égaux (0–267, 267–534, 534–800) affecteraient à la fois BTN_1 (x=300) et BTN_3 (x=500) à la même colonne centrale.

La saisie tactile dans la boucle principale utilise une détection de front (indicateur `touch_was_pressed`) pour ne se déclencher que sur le front montant d'un appui :

```mermaid
sequenceDiagram
    participant ML as Boucle principale
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: sondage (non bloquant)
    Touch-->>ML: pressed=true, x, y (nouveau front d'appui)
    ML->>HitTest: test de détection (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)  [violet]
    ML->>GFX: buzzer_beep_short()  [sans effet : broche NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [restauration des couleurs normales]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` est le gestionnaire unifié unique pour les entrées physiques et virtuelles :

| Bouton | Action |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — défiler vers le haut |
| `BTN_2` | `menu_move(+1)` — défiler vers le bas |
| `BTN_3` | `execute_selected_action()` — confirmer |

L'encodeur est également interrogé à chaque itération de la boucle : rotation horaire (CW) → `menu_move(-1)`, antihoraire (CCW) → `menu_move(+1)`. Sur cette carte, l'encodeur est en NC, donc `encoder_read()` renvoie toujours 0.

### 4.5 Action de flashage du firmware

`action_sd_update(target_label)` grave `esp3dfw.bin` depuis la carte SD vers la partition OTA nommée, en utilisant l'API OTA standard d'ESP-IDF :

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Trouvé ?}
    C -- Non --> ERR1["show_status: Partition introuvable !"]
    C -- Oui --> D["sdcard_mount()"]
    D --> E{OK ?}
    E -- Non --> ERR2["show_status: Aucune carte SD !"]
    E -- Oui --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{Fichier existant ?}
    G -- Non --> ERR3["show_status: esp3dfw.bin absent de la carte SD !"]
    G -- Oui --> H["fseek SEEK_END → fw_size, valider"]
    H --> I{0 < taille ≤ part.size ?}
    I -- Non --> ERR4["show_status: Taille du micrologiciel invalide !"]
    I -- Oui --> J["draw_flashing_screen()<br/>s_flash_title = 'Flashage du micrologiciel...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{OK ?}
    L -- Non --> ERR5["show_status: Échec de esp_ota_begin !"]
    L -- Oui --> M["Boucle lecture+écriture (buf[1024] sur la pile)<br/>draw_progress() à chaque % de progression"]
    M --> N{Tous les blocs OK ?}
    N -- Erreur --> FAIL["ok=false, break"]
    N -- Terminé --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["renommer esp3dfw.bin → esp3dfw.ok"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, 'Succès ! Redémarrage...')"]
    S --> T["vTaskDelay 2 s → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>renommer → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 s<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 Action de flashage des ressources

`action_sd_update_res()` écrit `ui_resources.bin` depuis la carte SD vers la partition de données `ui_resources`. Elle utilise `esp_partition_erase_range` + `esp_partition_write` (API directe des partitions) — et non l'API OTA — puisque `ui_resources` est une partition de données brute, et non un slot d'application OTA.

Un en-tête de build de 16 octets (`"ESP3"` + une chaîne de 12 caractères décrivant la variante), généré par `generate_resources.py`, est lu et journalisé avant le flashage. Cela permet de détecter précocement les incompatibilités de variante (mauvais type de firmware ou mauvais transport). Le flashage continue malgré tout — l'opérateur doit vérifier le binaire au préalable.

Après le flashage, le fichier est renommé en `ui_resources.ok` (succès) ou `ui_resources.bad` (échec), conformément à la convention du flashage du firmware.

### 4.7 Sous-système Snapshot (facultatif)

Lorsque `ENABLE_SNAPSHOT` est défini à la compilation, appuyer sur `GPIO0` (le bouton BOOT de l'ESP32-S3, toujours physiquement présent sur le module de développement) déclenche une capture complète de l'écran vers la carte SD.

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 à l'état bas ?}
    B -- Non --> SKIP["retour immédiat (non bloquant)"]
    B -- Oui --> C["vTaskDelay 50 ms anti-rebond"]
    C --> D{Toujours bas ?}
    D -- Non --> SKIP
    D -- Oui --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(recherche snap000..snap999.raw sur la SD)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash ?}
    I -- Oui --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- Non --> K["draw_menu() + show_status() si actif"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["Attente du relâchement de GPIO0 + 50 ms anti-rebond"]
```

`snapshot_check()` est appelée :
- Une fois par itération de la boucle principale (état menu)
- Une fois au début de chaque action de flashage (avant la boucle de progression)
- Une fois par changement de pourcentage de progression à l'intérieur de la boucle de flashage (`s_snap_in_flash = true`)
- Une fois après `draw_result()` (état final)

Le format du fichier brut est identique sur toutes les cartes qui prennent en charge cette fonctionnalité :

```
Offset    Size    Content
0x0000    4       SCREEN_WIDTH  (uint32_t, little-endian)
0x0004    4       SCREEN_HEIGHT (uint32_t, little-endian)
0x0008    W×H×2  RGB565 pixels, row-major, native endian
```

Pour cette carte : `8 + 800 × 480 × 2 = 768 008` octets par capture.

> Convertissez les fichiers `.raw` en PNG à l'aide de `tools/images_converter/raw2png.py`. L'outil compagnon `snap2png.py`, utilisé par les cartes sœurs (`esp32s3_8048s070c`, `pibot_pendant_v1_0`), n'est pas actuellement fourni dans le répertoire `Factory/tools/` de cette carte, mais accepte le même format de fichier.

---

## 5. Couche graphique (`gfx.c`)

La couche GFX est une API de dessin légère et sans état qui fonctionne sur un seul tampon statique `uint16_t line_buf[SCREEN_WIDTH]` (1600 octets à une largeur de 800 px). Tout le dessin est effectué ligne par ligne afin de minimiser l'utilisation de la pile et du tas sur l'ESP32-S3 limité en mémoire. Il n'existe aucun framebuffer en mémoire.

```mermaid
graph LR
    caller["main.c<br/>fonctions draw_*"]
    gfx_api["API gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  wrapper interne"]
    st7262_flush["st7262_flush()<br/>(RGB parallèle → panneau)"]
    snap_write["snap_write()<br/>(écriture des pixels sur la carte SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"ENABLE_SNAPSHOT uniquement<br/>(s_snap_file != NULL)"| snap_write
```

Toutes les données de pixels sont permutées octet par octet avant transmission (l'interface parallèle RGB attend du RGB565 big-endian). `snap_write()` rétablit l'ordre natif des octets en RGB565 lorsqu'il écrit dans le fichier de capture sur la carte SD, en se positionnant à l'offset de fichier correct pour chaque ligne.

**Résumé de l'API GFX :**

| Fonction | Description |
|----------|-------------|
| `gfx_init()` | Aucune opération (hook réservé — la capture est à la demande) |
| `gfx_clear(color)` | Remplit tout l'écran avec une seule couleur, ligne par ligne |
| `gfx_hline(x, y, w, color)` | Ligne horizontale, découpée aux limites de l'écran |
| `gfx_vline(x, y, h, color)` | Ligne verticale (envoi d'un pixel par ligne) |
| `gfx_rect(x, y, w, h, color)` | Rectangle en contour (quatre appels à h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rectangle rempli, une ligne par rangée |
| `gfx_draw_char(x, y, c, fg, bg)` | Glyphe bitmap 12×24 issu de `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Chaîne via des appels répétés à `gfx_draw_char` ; s'arrête au bord de l'écran |
| `gfx_snapshot_begin(filepath)` | Ouvre le fichier `.raw`, écrit l'en-tête de 8 octets, pré-remplit en noir |
| `gfx_snapshot_end()` | Vide et ferme le fichier de capture |
| `gfx_snapshot_is_capturing()` | Renvoie `true` tant qu'une capture est en cours |

Les icônes auxiliaires dessinées par le système de menu (contours de cercle, flèches haut/bas, coche) sont toutes composées d'appels à `gfx_hline`, mis à l'échelle pour le rayon de cercle de 30 px sur le canvas 800×480.

---

## 6. Pilotes périphériques

### 6.1 Tactile — GT911 (I2C)

`touch.c` est une fine couche d'abstraction au-dessus du composant partagé `hardware/common/drivers/touch_gt911` — le même pilote utilisé par le BSP du firmware principal. Aucune réimplémentation n'est effectuée ici ; le pilote partagé gère la communication I2C et applique en interne les drapeaux `swap_xy` / `invert_x` / `invert_y` provenant de `hw_config.h`.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**Le recalage des coordonnées est explicite et obligatoire sur cette carte.** Le GT911 déclare lui-même des valeurs `x_max` / `y_max` qui ne correspondent pas à la résolution physique du panneau 800×480 (~468×253 mesurées sur du matériel réel). `touch_read()` applique :

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Cela fait correspondre les coordonnées brutes du GT911 au canvas logique complet de 800×480. Le BSP (`board_init.c`) applique le même recalage dans son `touch_read_cb`. Sur les cartes sœurs qui utilisent le même pilote GT911 avec une configuration matérielle correcte (p. ex. `esp32s3_4827s043c`), cette étape n'est pas nécessaire.

`touch_init()` initialise le bus I2C en effet de bord (`bus_i2c_init()` avec `TOUCH_I2C_PORT_IDX`, `TOUCH_I2C_SDA_PIN=8`, `TOUCH_I2C_SCL_PIN=9`, `TOUCH_I2C_FREQ_HZ=400000`). L'extenseur d'E/S CH422G utilise ce même bus I2C, ce qui explique pourquoi `io_ch422g_configure()` doit être appelé **après** `touch_init()`.

### 6.2 Carte SD (SPI)

`sdcard.c` monte la carte SD via `esp_vfs_fat_sdspi_mount()` sur `/sdcard` en utilisant `SPI2_HOST`.

**SD_CS n'est pas un GPIO brut sur cette carte.** `hw_config.h` définit `SD_CS = GPIO_NUM_NC` — l'hôte SPI ne pilote aucune broche CS. Au lieu de cela, l'extension d'E/S CH422G maintient la CS de la carte SD à l'état bas en permanence via EXIO3 (initialisée une seule fois par `io_ch422g_configure()` dans `app_main`). Comme aucun autre dispositif n'est présent sur ce bus SPI, le basculement de la CS à chaque transaction est inutile.

Le bus SPI n'est **jamais libéré** après `sdcard_unmount()` afin d'éviter toute interférence avec le bus RGB parallèle de l'écran sur le même sous-système ESP32-S3. L'indicateur `spi_bus_inited` protège l'initialisation à la première occurrence.

Fichiers attendus à la racine de la carte SD :

| Nom du fichier | Rôle | Renommage après flashage |
|----------|------|-------------------|
| `esp3dfw.bin` | Binaire principal du firmware | → `esp3dfw.ok` (succès) / `esp3dfw.bad` (échec) |
| `ui_resources.bin` | Image de la partition des ressources de l'interface | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Boutons

`buttons.c` implémente une interrogation des GPIO avec un rebond de 50 ms. Sur cette carte, les trois broches de boutons (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`) valent toutes `GPIO_NUM_NC`. `buttons_init()` calcule un `pin_mask` nul via l'auxiliaire interne `pin_bit()` (qui renvoie 0 pour les broches invalides via `GPIO_IS_VALID_GPIO()`) et ignore complètement `gpio_config()`. `button_wait_press(timeout_ms)` renvoie toujours `BTN_NONE` à l'expiration du délai.

### 6.4 Buzzer

`buzzer.c` utilise une génération de signal carré par bit-bang à 2700 Hz sur une durée de 40 ms pour produire un bref clic via `buzzer_beep_short()`. Sur cette carte, `BUZZER_PIN == GPIO_NUM_NC` ; `buzzer_init()` et `buzzer_beep_short()` renvoient immédiatement après la garde `GPIO_IS_VALID_GPIO()`. Les points d'appel dans `main.c` (retour lors d'un appui tactile) ne sont **pas** conditionnés — ils restent corrects quelle que soit la capacité de la carte.

### 6.5 Encodeur rotatif

`encoder.c` utilise le périphérique PCNT de l'ESP32-S3 pour le décodage quadraturaire (4 impulsions/crantage, filtre anti-glitch de 1000 ns). `encoder_init()` vérifie `GPIO_IS_VALID_GPIO()` pour `ENCODER_A_PIN` et `ENCODER_B_PIN` — tous deux `GPIO_NUM_NC` — et renvoie `ESP_OK` immédiatement sans toucher au PCNT. `encoder_read()` renvoie `0` tant que `s_initialized == false`. La boucle principale interroge toutes les ~100 ms (régi par `button_wait_press(100)`) mais ne reçoit aucun événement sur cette carte.

### 6.6 Porte de journalisation (`factory_log.h`)

L'application d'usine utilise une porte de journalisation à la compilation, indépendante du niveau de journalisation principal du sdkconfig :

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` est défini par `ENABLE_FACTORY_DEBUG_LOG` dans `Factory/CMakeLists.txt`. Les avertissements (`ESP_LOGW`) et les erreurs (`ESP_LOGE`) sont toujours actifs.

`factory_log_silence_sd_stack()` — premier appel dans `app_main()` — supprime les journaux d'exécution provenant de `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` et des balises ESP-IDF associées via `esp_log_level_set()`. Les messages IDF du démarrage précoce (émis avant `app_main()`) sont supprimés séparément par la surcouche `sdkconfig` de production appliquée par `cmake/targets.cmake` lorsque `ENABLE_FACTORY_DEBUG_LOG` est à OFF.

---

## 7. Intégration de l'extension d'E/S CH422G

Le CH422G est une extension d'E/S I2C qui assure la sélection de la carte SD et la commande du rétroéclairage de l'écran sur cette carte. L'application d'usine l'initialise une seule fois dans `app_main()`, juste après que `touch_init()` a activé le bus I2C :

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

La valeur `initial_output` `0x2E & ~(1 << 3)` est la même que celle utilisée par le `board_init.c` du firmware principal. **Ces deux valeurs doivent rester identiques** — utiliser une valeur différente dans l'application d'usine pourrait laisser le CH422G dans un état que le firmware principal n'attend pas après un redémarrage de l'application d'usine, ce qui risquerait de casser l'accès à la SD.

Mappage des bits de `CH422G_INITIAL_OUTPUT` (EXIO3 = SD_CS) :

| Bit | EXIO | Rôle | Valeur |
|-----|------|------|-------|
| 3 | EXIO3 | CS de la carte SD (active-low) | **0** (activée = CS sélectionnée) |
| autres | — | Valeur par défaut du fabricant / autres périphériques | issue de `0x2E` |

La CS de la carte SD est maintenue activée en permanence pendant toute la durée de vie de l'application d'usine — il n'y a pas de basculement par transaction car aucun autre périphérique SPI n'est présent sur le même bus.

Voir [io_expanders.md](io_expanders.md) pour l'API du pilote CH422G (`io_ch422g_configure`, `io_ch422g_write_output_pins`).

---

## 8. Système de build (`build_scripts/`)

Les scripts de build orchestrent toutes les compilations ESP-IDF des variantes de firmware de cette carte. Ce sont des surcouches Python autour de `idf.py` qui injectent les arguments CMake propres à chaque variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analyse de argv<br/>(nom de variante, --clean, --check)"]
    parse --> lookup["Recherche du nom dans<br/>le dictionnaire VARIANTS | FACTORY_VARIANTS<br/>(variants.py)"]
    lookup --> dispatch{--check flag ?}
    dispatch -- Oui --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- Non --> build_variant["build_variant(config)<br/>(common.py)"]

    build_variant --> clean{--clean flag ?}
    clean -- Oui --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- Non --> gen_res["generate_resources()<br/>(binaire de la partition ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` dans `variants.py` construit la liste des drapeaux CMake `-D` à partir de `DEFAULT_OFF_CMAKE_ARGS` (toutes les fonctionnalités désactivées par défaut) ainsi que les drapeaux de fonctionnalités propres à chaque variante — tels que `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` ou les drapeaux de sélection du transport.

Drapeaux CMake principaux pour la variante d'usine :

| Drapeau | Valeur | Effet |
|------|-------|--------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Aucun hook de bootloader — la carte n'a pas de bouton physique |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF (par défaut) | Active `FACTORY_LOGD` lorsque le drapeau est à ON |
| `ENABLE_SNAPSHOT` | OFF (par défaut) | Active le déclenchement de snapshot sur GPIO0 lorsque le drapeau est à ON |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y (sdkconfig) | Requis pour la restauration de la sauvegarde OTA |

---

## 9. Carte de flash et agencement OTA

L'application d'usine et le firmware principal partagent une carte de flash commune. Adresses critiques :

| Région | Décalage | Remarques |
|--------|--------|-------|
| Bootloader | `0x0000` | Bootloader IDF standard — aucun hook personnalisé |
| Sauvegarde des données OTA | `0xB000` | Écrit par le firmware principal avant de passer à l'application d'usine |
| Table des partitions | `0xC000` | Table des partitions IDF standard |
| NVS | `0xD000` | Première partition |
| Données OTA (`otadata`) | `0x10000` | Deux secteurs de 4 Ko (entrées en `+0x0000` et `+0x1000`) |
| Partition `factory` | selon la table | Cette application de récupération |
| Partition `app0` | selon la table | Emplacement OTA principal du firmware principal |
| Partition `app1` | selon la table | Emplacement secondaire (s'il existe) |
| `ui_resources` | selon la table | Partition de données brutes pour les images, les polices et les thèmes de l'interface |

Le secteur de sauvegarde OTA en `0xB000` satisfait toutes les contraintes :
- Après la fin du bootloader
- Avant la table des partitions (`0xC000`)
- Ne chevauche aucune partition (la NVS commence en `0xD000`)
- Aligné sur 4 Ko

> **Note de portage :** si la taille du bootloader change (par exemple lors de l'activation d'un bootloader personnalisé sur une carte dérivée), `OTADATA_BACKUP_OFFSET` doit être recalculé et la nouvelle valeur appliquée **de manière identique** à la fois dans `Factory/main/main.c` (application d'usine) et dans `esp444.cpp` (firmware principal).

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
    Factory["L'application d'usine démarre (ce module)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Affichage du menu de récupération"]

    UserBoot["L'utilisateur choisit : Boot appX"]
    UserFlash["L'utilisateur choisit : SD → appX"]
    UserRes["L'utilisateur choisit : SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>(partition ui_resources)<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### Flux de données de mise à jour du firmware par SD

```mermaid
flowchart LR
    SD["Carte SD<br/>(SPI2_HOST, CS via CH422G)"] -->|"blocs de 1 Ko en fread<br/>buf[1024] sur la pile"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["Flash NOR<br/>partition app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata mis à jour"]
    OTA -->|"esp_restart()"| Boot["Prochain démarrage : firmware mis à jour"]
```

### Partage du bus I2C

```mermaid
flowchart LR
    I2C["I2C Bus 0<br/>SDA=GPIO8, SCL=GPIO9<br/>400 kHz"]
    GT911["GT911 Tactile<br/>0x5D ou 0x14"]
    CH422G_HW["Extenseur E/S CH422G<br/>(SD_CS + rétroéclairage)"]

    I2C --> GT911
    I2C --> CH422G_HW
```

Les deux périphériques partagent le bus I2C 0. L'application d'usine initialise le bus une seule fois (`touch_init()` → `bus_i2c_init()`) puis configure les deux périphériques séquentiellement. Le bus n'est jamais démonté pendant le fonctionnement de l'application d'usine.

---

## 11. Modules associés

| Module | Relation |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | BSP utilisé par le firmware principal sur cette carte — même matériel ST7262, GT911 et CH422G ; voir §8–9 pour le correctif de synchronisation VSYNC et d'horloge pixel FS du firmware principal, dont l'application d'usine n'a pas besoin |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | Vue d'ensemble du module de la carte parente |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Carte sœur la plus proche — même dalle RGB 800×480, même schéma CH422G pour SD_CS ; la structure de l'application d'usine est presque identique |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | Application d'usine sœur — même structure de menu/actions ; dalle RGB 480×272, pas de mise à l'échelle GT911, pas de CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implémentation de référence dont ce module est dérivé ; ajoute un écran SPI ILI9341 et des hooks de bootloader personnalisés |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook de bootloader personnalisé (entrée en mode usine par maintien d'un bouton) — non utilisé sur cette carte |
| [factory_app.md](factory_app.md) | Vue d'ensemble de l'application d'usine multi-cartes et schémas partagés |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Conception du mécanisme de sauvegarde/restauration OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Conception de l'action de flashage par SD partagée entre les cartes |
| [factory_graphics.md](factory_graphics.md) | Conception de la bibliothèque GFX et de la capture de snapshot |
| [factory_touch.md](factory_touch.md) | Schéma de surcouche du pilote tactile et spécificités du GT911 |
| [factory_logging.md](factory_logging.md) | Conception de la porte de journalisation `factory_log.h` |
| [io_expanders.md](io_expanders.md) | Référence des pilotes d'extensions d'E/S CH422G et TCA9554 |
| [touch_controllers.md](touch_controllers.md) | Pilotes matériels des contrôleurs tactiles GT911 et autres |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Architecture partagée du pilote d'écran RGB parallèle |
