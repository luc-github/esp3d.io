---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## Aperçu

Le module `esp32s3_bzm_tft35_gt911_factory_app_main` est le **cœur de la logique applicative** du firmware d'usine/de récupération destiné à la carte **ESP32S3-BZM-TFT35-GT911**. Il s'exécute depuis la partition flash dédiée `factory` et fournit un menu de récupération navigable au tactile qui permet aux opérateurs de terrain et aux développeurs de :

- Démarrer une partition d'application OTA spécifique (`app0` ou `app1`)
- Flasher une nouvelle image firmware depuis une carte SD (`esp3dfw.bin` → `app0` ou `app1`)
- Flasher une image de ressources d'UI depuis une carte SD (`ui_resources.bin` → partition `ui_resources`)
- Restaurer la sauvegarde des métadonnées OTA écrite par le firmware principal avant d'entrer en récupération

Contrairement à la plupart des autres cartes de la famille BSP, la **ESP32S3-BZM-TFT35-GT911 n'a aucun bouton physique, aucun encodeur et aucun buzzer** (tous sont `GPIO_NUM_NC`). La navigation s'effectue exclusivement par l'**écran tactile capacitif GT911**, au moyen de boutons virtuels affichés en bas de l'écran. Toutes les voies matérielles sans effet (no-op) sont neutralisées au niveau du pilote, de sorte que le code reste identique à la conception de référence `pibot_pendant_v1_0` et fonctionnera automatiquement si des commandes physiques venaient à être soudées.

> **Chemin d'entrée** : la partition d'usine n'est atteinte que par la commande logicielle `[ESP444]FACTORY` provenant du firmware principal. Il n'y a pas de crochet de bootloader personnalisé, car cette carte n'a pas de bouton BOOT physique à maintenir enfoncé lors de la réinitialisation. Voir [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) pour le BSP au niveau de la carte utilisé par le firmware principal.

---

## Structure du module

Ce module est un enfant de [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) et contient deux fichiers sources :

| Fichier | Rôle |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | Point d'entrée de l'application, logique du menu, opérations OTA, rendu de l'UI |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | Verrou du journal de débogage à la compilation et silencieux de la pile SD |

### Modules frères (même parent)

| Module | Responsabilité |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | API GFX du framebuffer + pilote d'écran ST7796 SPI |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Boutons (no-op), encodeur (no-op), tactile GT911, buzzer (no-op) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montage/démontage de la carte SD |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Scripts de génération du flash et des polices côté hôte |

---

## Architecture

### Relations de haut niveau entre les composants

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main (this module)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / UI render functions]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - no-op]
        ENC[encoder_init / encoder_read - no-op]
        BUZ[buzzer_init / buzzer_beep_short - no-op]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

---

## Flux de démarrage et d'entrée

La partition d'usine est activée par la commande `ESP444` du firmware principal (`esp444.cpp`). Avant de changer la partition de démarrage, le firmware principal :

1. Lit les secteurs de données OTA actuels à l'offset flash `0x10000`
2. Les écrit dans un secteur de sauvegarde à `0xB000`
3. Tamponne la sauvegarde avec la magie `0xAA55AA55` à l'offset de sauvegarde `0x40`
4. Définit la partition de démarrage sur `factory` et redémarre

Dès le prochain appel de `app_main`, `restore_otadata_from_backup()` détecte et restaure cette sauvegarde **avant toute autre initialisation**, ce qui garantit qu'une coupure d'alimentation pendant la récupération revient tout de même à la partition OTA correcte au démarrage suivant.

```mermaid
sequenceDiagram
    participant Main as Main Firmware (esp444.cpp)
    participant Boot as ESP-IDF Bootloader
    participant Factory as Factory app_main

    Main->>Main: Backup otadata → 0xB000 + magic stamp
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Start factory partition
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Detect magic at 0xB000 + 0x40
    Factory->>Factory: Erase 0x10000, write back OTA entries
    Factory->>Factory: Erase backup sector (0xB000)
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: buttons / encoder / touch / buzzer init
    Factory->>Factory: Build menu items, probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Enter main event loop
```

---

## Architecture de sauvegarde / restauration OTA

```mermaid
graph LR
    subgraph flash_map["Flash Map (relevant regions)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Backup sector (4 KB)"]
        PT["0xC000  Partition table"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 × 4 KB)"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### Contraintes

| Contrainte | Valeur | Raison |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Après la fin du bootloader, avant la table de partitions (`0xC000`), aligné sur 4 Ko |
| `OTADATA_OFFSET` | `0x10000` | Emplacement otadata fixe d'ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | Un enregistrement d'état OTA ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` à `+0x40` | Vérification de présence avant la restauration |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Doit être `y` | `esp_flash_erase_region` cible une adresse située sous la première partition |

> ⚠️ **Note de portage** : lors de l'adaptation de cette application d'usine à une carte dotée d'une disposition de flash différente, recalculez `OTADATA_BACKUP_OFFSET` et mettez à jour **les deux** — ce fichier et le `esp444.cpp` du firmware principal — avec la même valeur.

---

## Système de menu

### Modèle de données

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

Les éléments du menu sont construits dynamiquement au démarrage en fonction des partitions détectées et du contenu de la carte SD :

| Libellé | Action | Affiché quand |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Toujours |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | Partition `app1` détectée |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Toujours |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | Partition `app1` détectée |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Toujours |

### Disposition de l'écran (320 × 480 en portrait)

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### Zones tactiles des boutons virtuels

Les boutons physiques ne sont pas peuplés (`GPIO_NUM_NC`). Trois boutons virtuels sont dessinés sous forme d'icônes en contour de cercle, en bas de l'écran. Les **zones de détection tactile correspondent aux tiers de la largeur totale de l'écran** — bien plus grandes que les cercles dessinés — pour faciliter les appuis.

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

`touch_hint_hit_test(x, y)` renvoie `BTN_NONE` pour tout `y < BTN_HINT_BASE_Y`, ce qui garantit que les appuis sur les éléments du menu ne sont jamais interprétés à tort comme des appuis sur des boutons.

---

## Traitement des événements d'entrée

```mermaid
flowchart TD
    LOOP([Main Loop]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- yes --> SC[snapshot_check GPIO0]
    SNAP -- no --> ENC_RD
    SC --> ENC_RD[encoder_read - no-op on this board]
    ENC_RD -->|clicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|clicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - no-op]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|pressed AND not was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|else| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms delay\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Période de boucle** : `button_wait_press(100)` bloque jusqu'à 100 ms à chaque itération. Sur cette carte, comme les boutons physiques renvoient immédiatement `BTN_NONE`, la boucle s'exécute à un rythme d'environ 100 ms, ce qui assure une interrogation tactile réactive.

---

## Flux des actions

### Action de démarrage de partition

```mermaid
sequenceDiagram
    participant UI as Menu UI
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: partition handle or NULL
    alt partition found
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else not found
        UI->>UI: show_status("<label> not found!", RED)
        UI->>UI: redraw menu
    end
```

### Action de flash du firmware depuis la SD (`action_sd_update`)

```mermaid
sequenceDiagram
    participant UI as Menu UI
    participant SD as SD Card
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek → get file size
    UI->>UI: validate size ≤ partition size
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Read 1 KB chunks until EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: rename esp3dfw.bin → esp3dfw.ok
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "Success! Rebooting...")
    alt success
        UI->>UI: esp_restart()
    else failure
        UI->>SD: rename esp3dfw.bin → esp3dfw.bad
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Action de flash des ressources SD (`action_sd_update_res`)

Suit le même schéma que le flash du firmware, mais cible la partition DATA `ui_resources` en utilisant directement `esp_partition_erase_range()` + `esp_partition_write()` (sans handle OTA). L'en-tête binaire (magic `ESP3` + chaîne de variante de 12 caractères) est lu et journalisé avant le flash afin de permettre une détection précoce des incompatibilités de variante (mauvais type de firmware ou mauvais transport).

---

## Fonctions de rendu de l'affichage

Tous les appels de dessin passent par l'API GFX définie dans [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md).

### Constantes de mise en page

| Constante | Valeur | Description |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | Largeur de l'écran en portrait (pixels) |
| `SCREEN_HEIGHT` | 480 | Hauteur de l'écran en portrait (pixels) |
| `FONT_WIDTH` | 11 | Pixels par colonne de caractère |
| `FONT_HEIGHT` | 21 | Pixels par ligne de caractère |
| `MENU_START_Y` | 111 | Coordonnée Y du premier élément de menu |
| `MENU_ITEM_H` | 40 | Hauteur de chaque ligne d'élément de menu |
| `MENU_PAD_X` | 20 | Marge horizontale des éléments de menu |
| `BTN_CIRCLE_R` | 27 | Rayon du cercle du bouton virtuel |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Coordonnée Y du message de pied de page |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Bord supérieur de la barre d'indices de boutons |

> Les constantes de mise en page sont mises à l'échelle ×4/3 par rapport à la référence 240×320 (`pibot_pendant_v1_0`) afin de correspondre à l'écran 320×480 et à la police 11×21 proportionnellement plus grande.

### Référence des fonctions de l'interface utilisateur

| Fonction | Description |
|----------|-------------|
| `draw_header()` | Efface l'écran, double bordure, titre, ligne de séparation |
| `draw_menu()` | Redessin complet du menu : en-tête + partition active + indicateurs SD + tous les éléments + pied de page + indices de boutons |
| `draw_menu_item(index)` | Redessine un seul élément de menu, avec ou sans surlignage de sélection |
| `draw_sd_indicators()` | Affiche les badges `FW` (vert) et/ou `RES` (cyan) si des fichiers sont détectés sur la carte SD |
| `draw_footer_zone()` | Message d'état, ou « Retirez l'alimentation pour annuler » si aucun message n'est en attente |
| `draw_flashing_screen()` | Superposition plein écran de flash en cours avec l'avertissement « Ne PAS retirer l'alimentation ! » |
| `draw_progress(percent)` | Barre de progression contourée + texte du pourcentage |
| `draw_result(success, msg)` | Message de résultat : succès en vert ou échec en rouge |
| `draw_button_hints()` | Ligne de séparation horizontale + trois icônes circulaires avec ↑ ↓ ✓ |
| `draw_button_hint_pressed(btn)` | Redessine un bouton en violet pour le retour visuel d'appui tactile |
| `draw_circle(cx,cy,r,color)` | Algorithme du cercle par points milieu, contour uniquement |
| `draw_up_arrow(cx,cy,color)` | Icône de flèche vers le haut centrée en (cx, cy), tient dans r=27 |
| `draw_down_arrow(cx,cy,color)` | Icône de flèche vers le bas centrée en (cx, cy), tient dans r=27 |
| `draw_check_mark(cx,cy,color)` | Icône de coche centrée en (cx, cy), traits de 4 px d'épaisseur |

### Palette de couleurs

| Constante | Valeur RGB565 | Utilisée pour |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | Bleu foncé | Cadre de surlignage de sélection |
| `MENU_HIGHLIGHT_TXT` | Bleu vif | Texte de l'élément sélectionné |
| `BTN_NAV_COLOR` | Bleu | Icônes des boutons Haut/Bas |
| `BTN_OK_COLOR` | Vert | Icône du bouton OK/Sélection |
| `BTN_PRESSED_COLOR` | Violet | Retour visuel de l'appui tactile |

---

## Système d'instantanés (facultatif)

Lorsqu'il est compilé avec `-DENABLE_SNAPSHOT`, appuyer sur **GPIO0** (bouton BOOT sur les cartes d'évaluation) déclenche une capture complète de l'écran, enregistrée sur la carte SD sous forme de fichier de pixels bruts.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW detected in snapshot_check"]
    DEBOUNCE["50ms debounce re-check"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ first free snap###.raw"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["Write width + height header\n(2 × uint32 LE = 8 bytes)"]
    PREFILL["Pre-fill pixel area with zeros"]
    REDRAW{Flash in\nprogress?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(if any)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["Wait GPIO0 HIGH + 50ms debounce"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- yes --> FLASH --> END
    REDRAW -- no --> MENU --> END
    END --> INCR --> RELEASE
```

Les fichiers d'instantané sont nommés `snap000.raw` à `snap999.raw`. `snap_find_next_number()` parcourt les fichiers existants sur la carte SD pour trouver le premier index inutilisé. Le format brut (en-tête `uint32` LE contenant la largeur + la hauteur, suivi des données de pixels RGB565 en ordre ligne par ligne) peut être converti en PNG avec l'outil hôte de [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md).

---

## Journalisation (`factory_log.h`)

Le module utilise un schéma de journalisation à deux niveaux, entièrement indépendant du système `esp3d_log` du firmware principal (voir [`factory_logging`](factory_logging.md)) :

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\nin CMakeLists.txt}
    FLAG -- OFF --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → no-op\nsdkconfig.prod_log applied\n(silences ESP-IDF boot chatter)"]
    FLAG -- ON  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\nbase sdkconfig only"]
    BOTH["factory_log_silence_sd_stack()\ncalled at start of app_main\n→ mutes sdmmc / fatfs / sdspi\ntags at runtime (both modes)"]
    PROD --> BOTH
    DEV  --> BOTH
```

| Macro / Fonction | Comportement |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → `ESP_LOGI` lorsque `FACTORY_LOG_LEVEL=1`, aucune action sinon |
| `ESP_LOGW` / `ESP_LOGE` | Toujours actif, quel que soit le niveau de journalisation |
| `factory_log_silence_sd_stack()` | Appelle `esp_log_level_set(ESP_LOG_NONE)` pour 8 balises de pilotes SD/FAT à l'exécution |

La fonction de silencement de la pile SD est appelée comme toute première instruction dans `app_main` afin d'empêcher le bruit interne des pilotes SD de polluer le moniteur série, même dans les builds de débogage.

---

## Récapitulatif de la configuration matérielle

| Périphérique | Interface | Remarques |
|------------|-----------|-------|
| Écran ST7796 | SPI (`TFT_HOST`) | 320×480 en portrait, RGB565, transferts DMA SPI par fragments |
| DC de l'écran | GPIO `TFT_DC` | Sélection Données/Commande |
| RST de l'écran | GPIO `TFT_RST` | Actif à l'état bas, impulsion de 10 ms, puis 120 ms de veille |
| CS de l'écran | GPIO `TFT_CS` | Sélection de circuit SPI |
| Rétroéclairage de l'écran | GPIO `TFT_LED` | Actif à l'état haut ; éteint pendant `st7796_init`, allumé après `gfx_init` |
| Tactile GT911 | I2C (`TOUCH_I2C_PORT_IDX`) | SDA = `TOUCH_I2C_SDA_PIN`, SCL = `TOUCH_I2C_SCL_PIN` |
| RST GT911 | GPIO `TOUCH_RST_PIN` | Réinitialisation du contrôleur tactile |
| INT GT911 | GPIO `TOUCH_IRQ_PIN` | Ligne d'interruption (interrogée en boucle dans l'application d'usine, pas d'ISR) |
| Boutons physiques | `GPIO_NUM_NC` | Non soudés — `buttons_init` ignore la configuration des GPIO, `button_wait_press` renvoie `BTN_NONE` |
| Encodeur rotatif | `GPIO_NUM_NC` | Non soudé — `encoder_init` sort immédiatement, `encoder_read` renvoie `0` |
| Buzzer | `GPIO_NUM_NC` | Non soudé — `buzzer_beep_short` est sans effet |
| Déclencheur d'instantané | GPIO0 | Uniquement lorsque `ENABLE_SNAPSHOT` est compilé |
| Carte SD | SPI ou SDIO | Via `sdcard_mount()` / `sdcard_unmount()` |

---

## Conventions de fichiers sur la carte SD

| Chemin | Objectif | Après succès | Après échec |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | Image firmware à flasher | Renommé → `esp3dfw.ok` | Renommé → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | Trace du dernier flash de firmware réussi | — | — |
| `/sdcard/esp3dfw.bad` | Trace du dernier flash de firmware en échec | — | — |
| `/sdcard/ui_resources.bin` | Image de ressources UI à flasher | Renommé → `ui_resources.ok` | Renommé → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | Trace du dernier flash de ressources réussi | — | — |
| `/sdcard/ui_resources.bad` | Trace du dernier flash de ressources en échec | — | — |
| `/sdcard/snap###.raw` | Instantanés d'écran (facultatif, `ENABLE_SNAPSHOT`) | — | — |

`probe_sd_files()` monte la carte SD, vérifie la présence de `esp3dfw.bin` et `ui_resources.bin`, puis la démonte. Il est appelé au démarrage, puis à nouveau après tout flash en échec, afin d'actualiser les badges indicateurs `FW`/`RES` dans l'en-tête du menu.

---

## Comparaison avec les applications d'usine des autres cartes

Ce module est architecturalement identique à la référence [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md). Les différences propres à la carte se limitent à :

| Aspect | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| Pilote d'écran | ST7796 SPI | ILI9341 SPI |
| Résolution d'écran | 320 × 480 | 240 × 320 |
| Contrôleur tactile | GT911 (I2C, capacitif) | XPT2046 (SPI, résistif) |
| Boutons physiques | Aucun (`GPIO_NUM_NC`) | 3× GPIO (soudés) |
| Encodeur rotatif | Aucun (`GPIO_NUM_NC`) | Encodeur à quadrature PCNT (soudé) |
| Buzzer | Aucun (`GPIO_NUM_NC`) | Buzzer PWM sur GPIO (soudé) |
| Point d'accroche du bootloader | Non utilisé (entrée logicielle uniquement) | `is_button_pressed` au démarrage |
| Dimensions de la police | 11 × 21 px (échelle ×4/3) | 8 × 16 px (référence) |
| Échelle de la mise en page de l'interface | ×4/3 par rapport à la référence | Référence |
| Bootloader personnalisé | Absent | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## Documentation associée

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — Module parent : application d'usine complète, tous les modules frères, scripts de build
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — API GFX et pilote SPI ST7796
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — Tactile GT911, boutons (sans effet), encodeur (sans effet), buzzer (sans effet)
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Montage/démontage de la carte SD
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — Outils de flash hôte et convertisseur raw→PNG
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — Board Support Package utilisé par le firmware principal
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Implémentation de référence dont ce module est dérivé
- [`factory_logging`](factory_logging.md) — Conventions de journalisation partagées par les applications d'usine
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — Conception de sauvegarde/restauration des données OTA partagée entre les cartes
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — Schémas de flash du firmware et des ressources depuis la carte SD
