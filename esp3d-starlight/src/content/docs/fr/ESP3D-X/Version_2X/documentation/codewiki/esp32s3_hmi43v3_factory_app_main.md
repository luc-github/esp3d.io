---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## Aperçu

Le module `esp32s3_hmi43v3_factory_app_main` est le **cœur de la logique applicative** du firmware d'usine/de récupération de la carte **ESP32S3-HMI43V3**. Il s'exécute depuis la partition flash dédiée `factory` et fournit un menu de récupération navigable au tactile qui permet aux développeurs et aux opérateurs sur le terrain de :

- Démarrer une partition d'application OTA spécifique (`app0` ou `app1`)
- Flasher une nouvelle image firmware depuis une carte SD (`esp3dfw.bin` → `app0` ou `app1`)
- Flasher une image de ressources UI depuis une carte SD (`ui_resources.bin` → partition `ui_resources`)
- Restaurer la sauvegarde des métadonnées OTA écrite par le firmware principal avant l'entrée en récupération

**Caractéristiques propres à la carte :**

- **Aucun bouton physique, encodeur ni buzzer** — tous valent `GPIO_NUM_NC` sur cette carte. La navigation se fait exclusivement par le **écran tactile capacitif GT911**, au moyen de trois icônes de boutons virtuels affichées en bas de l'écran.
- **Écran RM68120** piloté via le **bus parallèle Intel 8080 (i80)**, contrairement à la plupart des autres cartes de la famille BSP qui utilisent SPI.
- **Extenseur d'E/S TCA9554** (I²C) qui commande le bit d'activation du rétroéclairage LCD et le bit de réinitialisation du tactile GT911 — il doit être initialisé **avant** le pilote d'affichage et le contrôleur tactile.
- **Entrée en mode usine logicielle uniquement** : la partition n'est atteinte que par la commande logicielle `[ESP444]FACTORY` émise depuis le firmware principal. Il n'y a aucun crochet de bootloader personnalisé (`ENABLE_CUSTOM_BOOT_LOADER = OFF`) car il n'existe aucun bouton BOOT physique à maintenir enfoncé lors de la réinitialisation.
- **Canevas logique** : la vitre mesure physiquement 480 × 272 (paysage), mais le boîtier de commande la monte tournée de 90°, de sorte que le canevas logique de `gfx` est **en 272 × 480 portrait** — la même topologie que `esp32_3248s035r` et `esp32s3_bzm_tft35_gt911`. Les constantes de mise en page sont mises à l'échelle ×0.85 par rapport à la référence 320 × 480 portrait.

> Voir [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md) pour le BSP au niveau de la carte utilisé par le firmware principal. Voir [`display_i80_drivers`](display_i80_drivers.md) pour le pilote du panneau RM68120.

---

## Structure du module

Ce module est un enfant de [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) et contient deux fichiers source :

| Fichier | Rôle |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | Point d'entrée de l'application, logique du menu, opérations OTA, rendu de l'interface |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | Verrou de journalisation de débogage à la compilation et silencieux de la pile SD |

### Modules frères (même parent)

| Module | Responsabilité |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | API GFX du framebuffer (`gfx.c`) + callback RM68120 flush-ready (`rm68120.c`) |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | Boutons (no-op), encodeur (no-op), tactile GT911, buzzer (no-op) |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | Montage/démontage de la carte SD |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | Scripts de flash côté hôte, générateur de polices, convertisseur de captures |

---

## Architecture

### Relations de haut niveau entre les composants

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main (ce module)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu / fonctions de rendu UI"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take / snapshot_check (facultatif)"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - no-op"]
        ENC["encoder_init / encoder_read - no-op"]
        BUZ["buzzer_init / buzzer_beep_short - no-op"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["Matériel de la carte (chaîne I2C)"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["API OTA ESP-IDF"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## Flux de démarrage et d'entrée

La partition factory est activée par la commande `ESP444` du firmware principal (`esp444.cpp`). Avant de changer la partition de démarrage, le firmware principal :

1. Lit les secteurs actuels des données OTA depuis l'offset flash `0x10000`
2. Les écrit dans un secteur de sauvegarde à l'adresse `0xB000`
3. Marque la sauvegarde avec la magie `0xAA55AA55` à l'offset `0x40` de la sauvegarde
4. Définit la partition de démarrage sur `factory` et redémarre

Dès le prochain appel de `app_main`, `restore_otadata_from_backup()` détecte et restaure cette sauvegarde **avant toute autre initialisation**, ce qui garantit qu'une coupure d'alimentation pendant la récupération revient à la partition OTA correcte au démarrage suivant.

```mermaid
sequenceDiagram
    participant Main as Firmware principal (esp444.cpp)
    participant Boot as Bootloader ESP-IDF
    participant Factory as Factory app_main

    Main->>Main: Sauvegarde de otadata vers 0xB000 + tampon magique
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Démarrage de la partition factory
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Détection de la magie à 0xB040
    Factory->>Factory: Effacement de 0x10000, réécriture des entrées OTA
    Factory->>Factory: Effacement du secteur de sauvegarde (0xB000)
    Factory->>Factory: bus_i2c_init() - bus I2C partagé
    Factory->>Factory: io_tca9554_configure() - rétroéclairage ON + réinitialisation tactile relâchée
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: init boutons / encodeur / tactile / buzzer
    Factory->>Factory: Détection des partitions, construction des éléments de menu
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Entrée dans la boucle d'événements principale
```

> **L'ordre d'initialisation I2C est critique sur cette carte** : l'extenseur d'E/S TCA9554 commande le bit d'activation du rétroéclairage LCD et le bit de réinitialisation du tactile GT911. L'initialiser avant `rm68120_init()` garantit que le rétroéclairage est allumé lorsque la première image est dessinée, et que le circuit tactile a été libéré de la réinitialisation avant `touch_init()`.

---

## Architecture de sauvegarde / restauration OTA

```mermaid
graph LR
    subgraph flash_map["Carte flash (régions pertinentes)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Secteur de sauvegarde (4 KB)"]
        PT["0xC000  Table des partitions"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 x 4 KB)"]
    end

    OTADATA -- "sauvegardé par le firmware principal\n(magie + entry1 + entry2)" --> BACKUP
    BACKUP -- "restauré par factory app_main\nau démarrage" --> OTADATA
```

### Contraintes

| Contrainte | Valeur | Raison |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Après la fin du bootloader, avant la table des partitions (`0xC000`), aligné sur 4 KB |
| `OTADATA_OFFSET` | `0x10000` | Emplacement otadata fixe d'ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 octets` | Un enregistrement d'état OTA ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` à `+0x40` | Vérification de présence avant restauration |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Doit valoir `y` | `esp_flash_erase_region` cible une adresse inférieure à la première partition |

> **Note de portage** : lorsque vous adaptez cette application factory à une carte dotée d'une disposition flash différente, recalculez `OTADATA_BACKUP_OFFSET` et mettez à jour **les deux** — ce fichier et le `esp444.cpp` du firmware principal — avec la même valeur.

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

Les éléments de menu sont construits dynamiquement au démarrage en fonction des partitions détectées :

| Libellé | Action | Affiché quand |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Toujours |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | Partition `app1` détectée |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Toujours |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | Partition `app1` détectée |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Toujours |

### Disposition de l'écran (canevas logique 272 x 480 portrait)

Les constantes de mise en page sont mises à l'échelle x0.85 par rapport à la référence 320 x 480 portrait (`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`). Les littéraux d'épaisseur de bordure et de contour (retraits de 1-2 px) ne sont pas mis à l'échelle.

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### Zones tactiles des boutons virtuels

Les boutons physiques ne sont pas peuplés (`GPIO_NUM_NC`). Trois boutons virtuels sont dessinés sous forme d'icônes à double cercle (rayon 30 px) avec une icône de flèche ou de coche centrée, en bas de l'écran.

Les zones de détection tactile utilisent les **points milieux entre les centres des icônes** comme limites de colonnes — et non des tiers de la largeur de l'écran. Cela est nécessaire car, sur un canevas large de 272 px, les trois icônes (à `W/2-100`, `W/2`, `W/2+100` = x=36, x=136, x=236) sont regroupées au centre. Utiliser des tiers de la largeur de l'écran attribuerait BTN_1 et BTN_3 aux mauvaises colonnes :

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` renvoie `BTN_NONE` pour tout `y < BTN_HINT_BASE_Y`, de sorte que les appuis sur les éléments du menu ne sont jamais interprétés à tort comme des appuis sur des boutons.

---

## Traitement des événements d'entrée

```mermaid
flowchart TD
    LOOP([Boucle principale]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- oui --> SC[snapshot_check GPIO0]
    SNAP -- non --> ENC_RD
    SC --> ENC_RD["encoder_read - no-op sur cette carte"]
    ENC_RD -->|clics > 0| MU[menu_move -1 UP]
    ENC_RD -->|clics < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - no-op"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|pressé ET non was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|sinon| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\nretard de 80 ms\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Périodicité de la boucle** : `button_wait_press(100)` bloque jusqu'à 100 ms. Sur cette carte, les boutons physiques renvoient `BTN_NONE` immédiatement, donc la boucle s'exécute à une cadence d'environ 100 ms — suffisamment réactive pour l'interrogation du tactile. Le gestionnaire tactile utilise une détection de front montant (`pressed && !touch_was_pressed`) pour se déclencher exactement une fois par appui.

## Flux d'actions

### Action de partition de démarrage

```mermaid
sequenceDiagram
    participant UI as Menu de l'interface
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: handle de partition ou NULL
    alt partition trouvée
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else non trouvée
        UI->>UI: show_status("label not found!", RED)
        UI->>UI: redessiner le menu
    end
```

### Action de flash du firmware depuis la SD (`action_sd_update`)

```mermaid
sequenceDiagram
    participant UI as Menu de l'interface
    participant SD as Carte SD
    participant OTA as API ESP-IDF OTA

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek pour obtenir la taille du fichier, valider <= taille de la partition
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Lire des blocs de 1 Ko jusqu'à EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt succès
        UI->>SD: renommer esp3dfw.bin en esp3dfw.ok
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else échec
        UI->>SD: renommer esp3dfw.bin en esp3dfw.bad
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Action de flash des ressources depuis la SD (`action_sd_update_res`)

Elle suit le même schéma montage SD → ouverture → validation → effacement → écriture → renommage, mais cible la partition DATA `ui_resources` en utilisant directement `esp_partition_erase_range()` + `esp_partition_write()` (aucun handle OTA nécessaire).

Une étape supplémentaire : un **en-tête de build de 16 octets** est lu au début de `ui_resources.bin` et journalisé avant le flashage. Le format de l'en-tête est `"ESP3"` (4 octets) + une chaîne de variante de 12 caractères. Cela permet de détecter précocement les incompatibilités de variante (mauvais type de firmware ou résolution d'affichage). Les anciens binaires sans en-tête émettent un avertissement et continuent.

---

## Fonctions de rendu de l'affichage

Tous les appels de dessin passent par l'API GFX définie dans [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md).

### Constantes de mise en page

| Constante | Valeur | Description |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | Largeur logique en mode portrait (pixels) |
| `SCREEN_HEIGHT` | 480 | Hauteur logique en mode portrait (pixels) |
| `FONT_WIDTH` | 12 | Pixels par colonne de caractère |
| `FONT_HEIGHT` | 24 | Pixels par ligne de caractère |
| `MENU_START_Y` | 94 | Coordonnée Y du premier élément du menu |
| `MENU_ITEM_H` | 34 | Hauteur de chaque ligne d'élément du menu |
| `MENU_PAD_X` | 20 | Marge horizontale des éléments du menu |
| `BTN_CIRCLE_R` | 30 | Rayon du cercle du bouton virtuel |
| `BTN_HINT_H` | 69 | Hauteur totale de la barre d'indices de boutons |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Bord supérieur de la barre d'indices de boutons |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | Positions X du centre des icônes de boutons |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Coordonnée Y du message de pied de page |

### Référence des fonctions de l'interface

| Fonction | Description |
|----------|-------------|
| `draw_header()` | Efface l'écran, double bordure, titre de version (CYAN), séparateur horizontal |
| `draw_menu()` | Redessin complet du menu : en-tête + partition active (YELLOW) + indicateurs SD + tous les éléments + pied de page + indices de boutons |
| `draw_menu_item(index)` | Redessine un élément du menu avec ou sans surlignage de sélection bleu foncé et texte bleu vif |
| `draw_sd_indicators()` | Affiche les badges `FW` (vert) et/ou `RES` (cyan) si des fichiers sont détectés sur la carte SD |
| `draw_footer_zone()` | Affiche le message d'état actif, ou `"Power off to cancel"` (gris foncé) s'il n'y en a aucun |
| `draw_flashing_screen()` | Superposition plein écran de flash en cours : titre (YELLOW) + `"Do NOT power off!"` (RED) |
| `draw_progress(percent)` | Barre de progression blanche contournée remplie en vert + texte du pourcentage en dessous |
| `draw_result(success, msg)` | Ligne de résultat en vert (succès) ou rouge `"FAILED! Power cycle."` |
| `draw_button_hints()` | Séparateur horizontal + trois icônes à double cercle avec des icônes haut/bas/coche |
| `draw_button_hint_pressed(btn)` | Redessine un bouton en violet pour le retour visuel d'appui tactile |
| `draw_circle(cx, cy, r, color)` | Algorithme du cercle par point milieu, contour uniquement |
| `draw_up_arrow(cx, cy, color)` | Flèche vers le haut centrée en (cx, cy), mise à l'échelle pour r=30 |
| `draw_down_arrow(cx, cy, color)` | Flèche vers le bas centrée en (cx, cy), mise à l'échelle pour r=30 |
| `draw_check_mark(cx, cy, color)` | Coche, traits de 4 px d'épaisseur, mise à l'échelle pour r=30 |

### Palette de couleurs

| Constante | RGB | Utilisée pour |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | Bleu foncé (0, 80, 160) | Arrière-plan de la boîte de surlignage de sélection |
| `MENU_HIGHLIGHT_TXT` | Bleu vif (80, 160, 255) | Texte de l'élément sélectionné |
| `BTN_NAV_COLOR` | Bleu (100, 160, 255) | Icônes des boutons Haut/Bas au repos |
| `BTN_OK_COLOR` | Vert (100, 220, 100) | Icône du bouton OK/Sélection au repos |
| `BTN_PRESSED_COLOR` | Violet (180, 80, 220) | N'importe quel bouton pendant le retour d'appui |

---

## Système de capture d'écran (facultatif)

Lors de la compilation avec `ENABLE_SNAPSHOT`, appuyer sur **GPIO0** (bouton BOOT sur les cartes d'évaluation) déclenche une capture d'écran complète enregistrée sur la carte SD sous forme de fichier de pixels bruts. Utilisé pendant le développement et le QA pour capturer les états de l'interface d'usine sans connexion USB.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW détecté dans snapshot_check"]
    DEBOUNCE["Re-vérification anti-rebond de 50 ms"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\nrecherche de snap000.raw à snap999.raw\nretourne le premier index manquant"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{Flash en\ncours ?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(s'il y en a)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["Attente du relâchement de GPIO0 + anti-rebond de 50 ms"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- oui --> FLASH --> END
    REDRAW -- non --> MENU --> END
    END --> INCR --> WAIT
```

Les fichiers bruts peuvent être convertis en PNG à l'aide de `snap2png.py` dans [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md).

---

## Contrôle de la journalisation (`factory_log.h`)

### Macro `FACTORY_LOGD`

Contrôlée par `FACTORY_LOG_LEVEL` (défini via `ENABLE_FACTORY_DEBUG_LOG` dans `CMakeLists.txt`), indépendamment de la limite de journalisation du sdkconfig :

| `FACTORY_LOG_LEVEL` | Comportement de `FACTORY_LOGD` |
|---------------------|------------------------|
| `0` (par défaut / production) | Se développe en aucune opération ; seuls `ESP_LOGW` / `ESP_LOGE` restent actifs |
| `1` (build de débogage) | Se développe en `ESP_LOGI` ; tous les niveaux de journalisation sont actifs |

Les journaux internes d'ESP-IDF (bandeau de démarrage, spi_flash, sdmmc, ...) sont supprimés en production par une surcouche `sdkconfig.prod_log` distincte appliquée au moment de la compilation — ils s'émettent avant `app_main()` et ne peuvent pas être contrôlés à l'exécution.

### `factory_log_silence_sd_stack()`

Appelé en premier dans `app_main()`. Désactive dynamiquement les balises de journalisation des pilotes SD/FAT à l'exécution à l'aide de `esp_log_level_set(..., ESP_LOG_NONE)` pour : `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`. Cela évite que la pile SD ne devienne trop verbeuse dans les builds de débogage où `FACTORY_LOG_LEVEL=1` élève la limite du sdkconfig à INFO pour tout.

---

## Différences clés par rapport à la carte de référence (`pibot_pendant_v1_0`)

| Aspect | `pibot_pendant_v1_0` | `esp32s3_hmi43v3` (ce module) |
|--------|---------------------|----------------------------------|
| Bus d'affichage | SPI (ILI9341) | Parallèle Intel 8080 (RM68120) |
| Expander E/S | Aucun | TCA9554 (rétroéclairage + réinitialisation du tactile) |
| Init I2C | Uniquement dans `touch_init()` | `bus_i2c_init()` explicite avant l'affichage |
| Boutons physiques | Oui (soudés) | Non (`GPIO_NUM_NC`) |
| Bootloader personnalisé | Oui | Non |
| Entrée en mode usine | Maintien du bouton BOOT ou ESP444 | Commande logicielle ESP444 uniquement |
| Taille du canvas | 240 x 320 portrait | 272 x 480 portrait (pivoté de 90 degrés) |
| Échelle de la mise en page | Référence (x1.0) | x0.85 en horizontal par rapport à la référence de 320 px |
| Zones de détection tactile | Tiers de colonne | Points milieux centrés sur les icônes |
| GPIO de capture | GPIO0 | GPIO0 (identique) |

Pour les cartes qui suivent le même schéma de logique d'usine, voir aussi [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) et [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).
